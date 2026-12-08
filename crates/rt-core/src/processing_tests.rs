// Selections are `Vec<Range>` by design; one range per recording is the common case.
#![allow(clippy::single_range_in_vec_init)]

use std::f64::consts::{LN_2, PI};

use super::*;
use crate::constants::{C, HI_REST_HZ};
use crate::spectrum::pack_flags;
use crate::synthetic::{Rng, bandpass};

const C_KMS: f64 = C / 1000.0;
const WINDOW: Option<(f64, f64)> = Some((-10.0, 90.0));

fn gauss(v: f64, peak: f64, center: f64, fwhm: f64) -> f64 {
    let d = (v - center) / fwhm;
    peak * (-4.0 * LN_2 * d * d).exp()
}

/// Expected ON line η·T_B (K): 30 K at +40 km/s, FWHM 20 km/s.
fn on_line(v: f64) -> f64 {
    gauss(v, 30.0, 40.0, 20.0)
}

/// Line in the reference direction η·T_B (K): 5 K at −40 km/s, FWHM 15 km/s.
fn ref_line(v: f64) -> f64 {
    gauss(v, 5.0, -40.0, 15.0)
}

fn no_line(_: f64) -> f64 {
    0.0
}

/// The line sampled every 0.05 km/s over ±300 km/s, as a pack profile would be.
fn profile(line: fn(f64) -> f64) -> Profile {
    let (v0, dv) = (-300.0, 0.05);
    Profile { v0_kms: v0, dv_kms: dv, values: (0..=12_000).map(|j| line(v0 + j as f64 * dv)).collect() }
}

fn ramp(n: usize, from: f64, to: f64) -> Vec<f64> {
    (0..n).map(|i| from + (to - from) * i as f64 / (n - 1).max(1) as f64).collect()
}

fn params(window: Option<(f64, f64)>) -> Params {
    Params {
        mask_k: 5.0,
        mask_window: 61,
        baseline_degree: 1,
        line_window_kms: window,
        eta: 0.7,
        galactic_l_deg: 30.0,
        r0_kpc: 8.5,
        v0_kms: 220.0,
        integration_s: 1.0,
        tangent_smoothing_kms: 2.5,
    }
}

/// Receiver band with a random smooth gain: the model bandpass times a random low-order ripple.
struct Band {
    channels: usize,
    center_hz: f64,
    rate_hz: f64,
    gain: Vec<f64>,
}

impl Band {
    fn new(channels: usize, rate_hz: f64, seed: u32) -> Self {
        let mut rng = Rng::new(seed);
        let ripple: Vec<(f64, f64)> = (0..4).map(|_| (0.03 * rng.normal(), 2.0 * PI * rng.uniform())).collect();
        let half = channels as f64 / 2.0;
        let gain = (0..channels)
            .map(|k| {
                let x = (k as f64 - (channels / 2) as f64) / half;
                let wobble: f64 = ripple
                    .iter()
                    .enumerate()
                    .map(|(m, (amp, phase))| amp * ((m + 1) as f64 * PI * x + phase).cos())
                    .sum();
                bandpass(x) * (1.0 + wobble)
            })
            .collect();
        Self { channels, center_hz: 1_420_405_000.0, rate_hz, gain }
    }

    /// Topocentric radio velocity of channel k (km/s), from the recorder's channel frequency.
    fn velocity(&self, k: usize) -> f64 {
        let nu = self.center_hz + (k as f64 - (self.channels / 2) as f64) * self.rate_hz / self.channels as f64;
        C_KMS * (HI_REST_HZ - nu) / HI_REST_HZ
    }

    /// Spectra G(ν)·(T_sys + line(v_topo + Δv_i))·(1 + n/√(Δν·1 s)), n ~ N(0, 1) when `noise` is given.
    fn spectra(&self, lsr: &[f64], t_sys: f64, line: fn(f64) -> f64, mut noise: Option<&mut Rng>) -> Vec<f32> {
        let sigma = 1.0 / (self.rate_hz / self.channels as f64).sqrt();
        let mut out = Vec::with_capacity(lsr.len() * self.channels);
        for dv in lsr {
            for k in 0..self.channels {
                let n = noise.as_deref_mut().map_or(0.0, |rng| sigma * rng.normal());
                out.push((self.gain[k] * (t_sys + line(self.velocity(k) + dv)) * (1.0 + n)) as f32);
            }
        }
        out
    }

    fn recording<'a>(&self, spectra: &'a [f32], lsr: &'a [f64]) -> Recording<'a> {
        Recording {
            spectra,
            channels: self.channels,
            center_hz: self.center_hz,
            sample_rate_hz: self.rate_hz,
            rest_hz: HI_REST_HZ,
            flags: None,
            lsr_kms: lsr,
        }
    }
}

/// Noise-free observation in a 1 MHz, 4096-channel band: 40 ON spectra with the ON line and Δv_LSR
/// drifting from −12 to −11 km/s, 40 sky reference spectra with the reference line and Δv_LSR from
/// −11.6 to −10.9 km/s, T_sys = 120 K.
struct Analytic {
    band: Band,
    on_lsr: Vec<f64>,
    ref_lsr: Vec<f64>,
    on: Vec<f32>,
    reference: Vec<f32>,
}

fn analytic(t_sys: f64) -> Analytic {
    let band = Band::new(4096, 1e6, 7);
    let (on_lsr, ref_lsr) = (ramp(40, -12.0, -11.0), ramp(40, -11.6, -10.9));
    let on = band.spectra(&on_lsr, t_sys, on_line, None);
    let reference = band.spectra(&ref_lsr, t_sys, ref_line, None);
    Analytic { band, on_lsr, ref_lsr, on, reference }
}

impl Analytic {
    fn sky(&self) -> Reference<'_> {
        Reference::Sky {
            rec: self.band.recording(&self.reference, &self.ref_lsr),
            ranges: vec![0..40],
            line_k: Some(profile(ref_line)),
        }
    }

    fn run(
        &self,
        reference: &Reference,
        calibration: &Calibration,
        params: &Params,
    ) -> Result<Processed, ProcessError> {
        process(&self.band.recording(&self.on, &self.on_lsr), &[0..40], reference, calibration, params)
    }
}

fn grid(out: &Processed) -> Vec<f64> {
    (0..out.t_a.len()).map(|j| out.velocity.v0_kms + j as f64 * out.velocity.dv_kms).collect()
}

/// Largest |T_A − model| over the covered grid points inside the line window.
fn worst_in_window(out: &Processed) -> f64 {
    let (lo, hi) = out.line_window_kms;
    let errors: Vec<f64> = grid(out)
        .iter()
        .zip(&out.t_a)
        .zip(&out.velocity.values)
        .filter(|((v, _), w)| (lo..=hi).contains(*v) && **w > 0.0)
        .map(|((v, t), _)| (t - on_line(*v)).abs())
        .collect();
    assert!(errors.len() > 500, "only {} points in the window", errors.len());
    errors.into_iter().fold(0.0, f64::max)
}

fn all_finite(out: &Processed) -> bool {
    [&out.raw_mean, &out.flagged_mean, &out.ref_mean, &out.velocity.values, &out.a, &out.b]
        .into_iter()
        .chain([&out.baseline, &out.t_a, &out.t_b])
        .all(|v| v.iter().all(|x| x.is_finite()))
        && [out.flagged_fraction, out.t_sys_k, out.rms_k, out.expected_rms_k].iter().all(|x| x.is_finite())
}

#[test]
fn polyfit_recovers_an_exact_polynomial() {
    let x: Vec<f64> = (0..41).map(|i| -1.0 + i as f64 / 20.0).collect();
    let w: Vec<f64> = (0..41).map(|i| 1.0 + (i % 3) as f64).collect();
    let truth = [1.5, -2.0, 0.3, 0.7];
    for degree in 0..=3 {
        let y: Vec<f64> = x.iter().map(|x| truth[..=degree].iter().rev().fold(0.0, |acc, c| acc * x + c)).collect();
        let c = polyfit(&x, &y, &w, degree);
        assert_eq!(c.len(), degree + 1);
        for (got, want) in c.iter().zip(truth) {
            assert!((got - want).abs() < 1e-9, "degree {degree}: {c:?}");
        }
    }
    let y: Vec<f64> = x.iter().map(|x| x.sin() + 3.0).collect();
    let mean = y.iter().zip(&w).map(|(y, w)| y * w).sum::<f64>() / w.iter().sum::<f64>();
    assert!((polyfit(&x, &y, &w, 0)[0] - mean).abs() < 1e-12);
    // Zero-weight points are ignored; one point cannot fix a line.
    assert!(polyfit(&[0.5, 0.7], &[1.0, f64::NAN], &[1.0, 0.0], 1).is_empty());
}

#[test]
fn profile_interpolates_linearly_and_is_zero_outside() {
    let p = Profile { v0_kms: -1.0, dv_kms: 0.5, values: vec![0.0, 2.0, 4.0, 3.0] };
    assert_eq!(p.at(-0.75), 1.0);
    assert_eq!(p.at(0.25), 3.5);
    assert_eq!(p.at(0.5), 3.0);
    assert_eq!(p.at(-1.0), 0.0);
    assert_eq!(p.at(0.6), 0.0);
    assert_eq!(p.at(-1.1), 0.0);
    assert_eq!(Profile { v0_kms: 0.0, dv_kms: 1.0, values: vec![] }.at(0.0), 0.0);
}

#[test]
fn running_mad_mask_flags_an_outlier_in_a_series() {
    let mut rng = Rng::new(2);
    let mut series: Vec<f64> = (0..300).map(|_| 10.0 + rng.normal()).collect();
    series[150] += 20.0;
    let mask = running_mad_mask(&series, 61, 5.0);
    assert!(mask[150]);
    assert!(mask.iter().filter(|m| **m).count() <= 2);
    assert_eq!(running_mad_mask(&[1.0, 2.0, 3.0], 61, 5.0), vec![false; 3]);
    assert_eq!(running_mad_mask(&[1.0, 1.0, f64::NAN], 61, 5.0), vec![false, false, true]);
}

fn gaussian_noise(n: usize, channels: usize, seed: u32) -> Vec<f32> {
    let mut rng = Rng::new(seed);
    (0..n * channels).map(|_| (100.0 + rng.normal()) as f32).collect()
}

fn plain<'a>(spectra: &'a [f32], channels: usize, lsr: &'a [f64]) -> Recording<'a> {
    Recording {
        spectra,
        channels,
        center_hz: 1_420_405_000.0,
        sample_rate_hz: 1e6,
        rest_hz: HI_REST_HZ,
        flags: None,
        lsr_kms: lsr,
    }
}

#[test]
fn mask_flags_pulses_and_recorded_flags_with_few_false_flags() {
    let (n, ch) = (200, 512);
    let mut data = gaussian_noise(n, ch, 3);
    let pulses = [(30, 7), (100, 250), (170, 511)];
    for (i, k) in pulses {
        data[i * ch + k] += 20.0;
    }
    let mut recorded = vec![false; n * ch];
    recorded[5 * ch + 9] = true;
    let flags: Vec<u8> = recorded.chunks(ch).flat_map(pack_flags).collect();
    let lsr = vec![0.0; n];
    let rec = Recording { flags: Some(&flags), ..plain(&data, ch, &lsr) };
    let sel = select(&rec, &[0..n], &params(None), "ON").unwrap();
    for (i, k) in pulses {
        assert!(sel.flagged[i * ch + k], "pulse at spectrum {i}, channel {k}");
    }
    assert!(sel.flagged[5 * ch + 9]);
    let false_flags = sel.flagged.iter().filter(|f| **f).count() - 4;
    assert!((false_flags as f64) < 1e-3 * (n * ch) as f64, "{false_flags} false flags");
}

#[test]
fn band_power_jump_flags_the_whole_spectrum() {
    let (n, ch) = (200, 512);
    let mut data = gaussian_noise(n, ch, 4);
    for v in &mut data[77 * ch..78 * ch] {
        *v *= 1.015;
    }
    let lsr = vec![0.0; n];
    let sel = select(&plain(&data, ch, &lsr), &[0..n], &params(None), "ON").unwrap();
    assert!(sel.flagged[77 * ch..78 * ch].iter().all(|f| *f));
    let others = sel.flagged.iter().filter(|f| **f).count() - ch;
    assert!(others * 1000 < n * ch, "{others} other flags");
}

#[test]
fn recordings_shorter_than_the_window_are_masked_without_panic() {
    for n in [1, 2, 5] {
        let data = gaussian_noise(n, 64, 9);
        let lsr = vec![0.0; n];
        let sel = select(&plain(&data, 64, &lsr), &[0..n], &params(None), "ON").unwrap();
        assert_eq!(sel.flagged.len(), n * 64);
        // One or two spectra can never be outliers (MAD floor; |x − m| = MAD); five can.
        assert!(n == 5 || !sel.flagged.iter().any(|f| *f));
    }
}

#[test]
fn regrid_shifts_by_the_lsr_correction_and_honours_flags() {
    let band = Band::new(256, 1e6, 1);
    let (data, lsr) = (vec![0.0f32; 256], [-7.3]);
    let rec = band.recording(&data, &lsr);
    let line = |v: f64| 2.0 + 0.01 * v;
    let mut values: Vec<Option<f64>> = (0..256).map(|k| Some(line(band.velocity(k) + lsr[0]))).collect();
    values[100] = None;
    let (v0, dv, n) = (-80.0, 0.3, 1000);
    let out = regrid(&rec, &values, lsr[0], v0, dv, n);
    let channel_kms = C_KMS * (1e6 / 256.0) / HI_REST_HZ;
    let flagged_v = band.velocity(100) + lsr[0];
    let mut some = 0;
    for (j, value) in out.iter().enumerate() {
        let v = v0 + j as f64 * dv;
        if (v - flagged_v).abs() < 0.8 * channel_kms {
            assert_eq!(*value, None, "point at {v} km/s uses the flagged channel");
        }
        if let Some(x) = value {
            assert!((x - line(v)).abs() < 1e-9, "{x} at {v} km/s");
            some += 1;
        }
    }
    assert!(some > 550, "{some} points covered");
    assert_eq!(out[n - 1], None, "beyond the band");
}

#[test]
fn tangent_velocity_interpolates_the_threshold_crossing() {
    let v: Vec<f64> = (0..200).map(|j| -20.0 + 0.5 * j as f64).collect();
    // 5 K up to 20 km/s, then falling by 0.13 K per km/s: 1 K at 20 + 4/0.13 km/s; a 3 K bump at
    // 75 km/s lies outside the window.
    let t: Vec<f64> = v
        .iter()
        .map(|&v| if v < 20.0 { 5.0 } else { (5.0 - 0.13 * (v - 20.0)).max(0.0) } + gauss(v, 3.0, 75.0, 2.0))
        .collect();
    let v_max = tangent_velocity(&v, &t, (-10.0, 70.0), 1.0).unwrap();
    assert!((v_max - (20.0 + 4.0 / 0.13)).abs() < 0.01, "{v_max}");
    assert_eq!(tangent_velocity(&v, &t, (-10.0, 70.0), 6.0), Err(NoCrossing::BelowThreshold));
    // Still above the threshold at the window edge: no crossing inside the window.
    assert_eq!(tangent_velocity(&v, &t, (-10.0, 30.0), 1.0), Err(NoCrossing::WindowEdge));
}

#[test]
fn manual_calibration_recovers_the_line() {
    let a = analytic(120.0);
    let out = a.run(&a.sky(), &Calibration::Manual { t_sys_k: 120.0 }, &params(WINDOW)).unwrap();
    assert_eq!(out.t_sys_k, 120.0);
    assert_eq!(out.t_rx_k, None);
    assert_eq!(out.line_window_kms, (-10.0, 90.0));
    // Noise-free, a channel whose value peaks inside the series has a tiny MAD, so its first or last
    // samples can exceed 5σ; with noise this does not happen (see the noisy test).
    assert!(out.flagged_fraction < 1e-4, "{}", out.flagged_fraction);
    assert_eq!(out.raw_mean.len(), 4096);
    assert!((out.velocity.dv_kms - C_KMS * (1e6 / 4096.0) / HI_REST_HZ).abs() < 1e-12);
    let worst = worst_in_window(&out);
    assert!(worst < 1e-3, "worst T_A error {worst} K");
    assert!(out.t_a.iter().zip(&out.t_b).all(|(a, b)| (a / 0.7 - b).abs() < 1e-12));
    assert!(all_finite(&out));

    // The display series: the profile the tangent search ran on, and the baselines. a·T_sys + b is flat
    // outside the line window (the reference line at −40 km/s divides out), so the shape is 0.
    assert_eq!(out.t_b_smoothed, boxcar(&out.t_b, &out.velocity.values, out.velocity.dv_kms, 2.5));
    assert_ne!(out.t_b_smoothed, out.t_b);
    assert_eq!((out.a_baseline.len(), out.t_b_baseline.len()), (out.a.len(), out.a.len()));
    assert!(out.t_b_baseline.iter().all(|x| x.abs() < 1e-6), "the baseline shape is not 0");
}

#[test]
fn the_baseline_shape_is_the_fit_about_its_mean_outside_the_window() {
    // A gain tilt of 2 % across the band in the ON scan only, and a reference without a line: outside
    // the line window a = 1 + tilt, which degree 1 fits exactly, and b = 0.
    let a = analytic(120.0);
    let tilt = |k: usize| 1.0 + 0.02 * (k as f32 / 4096.0 - 0.5);
    let on: Vec<f32> = a.on.iter().enumerate().map(|(i, p)| p * tilt(i % 4096)).collect();
    let reference = a.band.spectra(&a.ref_lsr, 120.0, no_line, None);
    let sky = Reference::Sky { rec: a.band.recording(&reference, &a.ref_lsr), ranges: vec![0..40], line_k: None };
    let manual = Calibration::Manual { t_sys_k: 120.0 };
    let out = process(&a.band.recording(&on, &a.on_lsr), &[0..40], &sky, &manual, &params(WINDOW)).unwrap();
    let (lo, hi) = out.line_window_kms;
    let outside: Vec<usize> = grid(&out)
        .iter()
        .enumerate()
        .filter(|(j, v)| !(lo..=hi).contains(*v) && out.velocity.values[*j] > 0.0)
        .map(|(j, _)| j)
        .collect();
    assert!(outside.iter().all(|&j| (out.a_baseline[j] - out.a[j]).abs() < 1e-6), "fit(a) misses the tilt");
    let weight: f64 = outside.iter().map(|&j| out.velocity.values[j]).sum();
    let mean = outside.iter().map(|&j| out.velocity.values[j] * out.t_b_baseline[j]).sum::<f64>() / weight;
    assert!(mean.abs() < 1e-6, "weighted mean outside the window {mean}");
    let (min, max) =
        out.t_b_baseline.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), x| (lo.min(*x), hi.max(*x)));
    // 2 % of 120 K across the band on the T_B scale; the grid spans slightly less than the band.
    assert!((max - min - 0.02 * 120.0 / 0.7).abs() < 0.1, "baseline span {} K", max - min);
    let scaled = out.a_baseline.iter().map(|f| out.t_sys_k * f);
    assert!(out.baseline.iter().zip(scaled).all(|(b, f)| (b - f).abs() < 1e-6), "fit(b) is not 0");
}

#[test]
fn fit_to_reference_finds_t_sys_the_window_and_the_tangent() {
    let a = analytic(120.0);
    let fit = Calibration::FitReference { model_k: profile(on_line) };
    let exact = Params { tangent_smoothing_kms: 0.0, ..params(None) };
    let out = a.run(&a.sky(), &fit, &exact).unwrap();
    assert!((out.t_sys_k - 120.0).abs() < 0.01, "T_sys {}", out.t_sys_k);

    let sigma = 20.0 / (8.0 * LN_2).sqrt();
    let half = sigma * (2.0 * (30.0 / 0.7 / 0.5f64).ln()).sqrt();
    let (lo, hi) = out.line_window_kms;
    assert!((lo - (40.0 - half - 10.0)).abs() < 0.06 && (hi - (40.0 + half + 10.0)).abs() < 0.06, "{lo} {hi}");

    let tangent = out.tangent.unwrap();
    assert_eq!((tangent.threshold_k, tangent.smoothing_kms), (1.0, 0.0));
    let crossing = 40.0 + sigma * (2.0 * (30.0 / 0.7f64).ln()).sqrt();
    assert!((tangent.threshold_v_kms - crossing).abs() < 0.01, "{} vs {crossing}", tangent.threshold_v_kms);
    // v_t: the edge fit on the unsmoothed T_B from 40 km/s below to 30 km/s above the crossing, as the
    // same fit on the exact line at the covered grid points gives it.
    let window = (tangent.threshold_v_kms - 40.0, tangent.threshold_v_kms + 30.0);
    assert_eq!(tangent.fit_window_kms, window);
    let (v, t): (Vec<f64>, Vec<f64>) = grid(&out)
        .into_iter()
        .zip(&out.velocity.values)
        .filter(|(_, c)| **c > 0.0)
        .map(|(v, _)| (v, on_line(v) / 0.7))
        .unzip();
    let exact = edge_fit(&v, &t, window).unwrap();
    assert!((tangent.v_max_kms - exact.v_t_kms).abs() <= 0.05, "v_t {} vs {}", tangent.v_max_kms, exact.v_t_kms);
    assert!((tangent.fit_rms_k - exact.rms_k).abs() < 1e-3, "fit rms {} vs {}", tangent.fit_rms_k, exact.rms_k);
    assert!(tangent.v_max_kms < crossing, "v_t {} lies inside the crossing {crossing}", tangent.v_max_kms);
    assert!((tangent.r_kpc - 4.25).abs() < 1e-12);
    assert!((tangent.v_kms - (tangent.v_max_kms + 110.0)).abs() < 1e-9);

    // The default 2.5 km/s boxcar moves a noise-free crossing by f''·w²/24 / |f'|, under 0.1 km/s here;
    // the fit runs on the unsmoothed T_B, so only its window moves with the crossing.
    let smoothed = a.run(&a.sky(), &fit, &params(None)).unwrap().tangent.unwrap();
    assert_eq!((smoothed.threshold_k, smoothed.smoothing_kms), (1.0, 2.5));
    assert!((smoothed.threshold_v_kms - crossing).abs() < 0.1, "{} vs {crossing}", smoothed.threshold_v_kms);
    assert!(
        (smoothed.v_max_kms - tangent.v_max_kms).abs() <= 0.1,
        "v_t {} vs {}",
        smoothed.v_max_kms,
        tangent.v_max_kms
    );

    let out = a.run(&a.sky(), &fit, &Params { galactic_l_deg: 120.0, ..params(None) }).unwrap();
    assert_eq!(out.tangent, None);
}

#[test]
fn same_recording_reference_matches_a_separate_one() {
    let a = analytic(120.0);
    let data = [a.on.clone(), a.reference.clone()].concat();
    let lsr = [a.on_lsr.clone(), a.ref_lsr.clone()].concat();
    let reference = Reference::SameRecording { ranges: vec![40..80], line_k: Some(profile(ref_line)) };
    let manual = Calibration::Manual { t_sys_k: 120.0 };
    let out = process(&a.band.recording(&data, &lsr), &[0..40], &reference, &manual, &params(WINDOW)).unwrap();
    let worst = worst_in_window(&out);
    assert!(worst < 1e-3, "worst T_A error {worst} K");
}

#[test]
fn load_reference_scales_by_the_load_system_temperature() {
    let a = analytic(120.0);
    let load = a.band.spectra(&a.ref_lsr, 370.0, no_line, None);
    for t_sys_load_k in [Some(370.0), None] {
        let reference = Reference::Load { rec: a.band.recording(&load, &a.ref_lsr), ranges: vec![0..40], t_sys_load_k };
        let out = a.run(&reference, &Calibration::Manual { t_sys_k: 120.0 }, &params(WINDOW)).unwrap();
        assert!((out.t_sys_k - 370.0).abs() < 1e-3, "{t_sys_load_k:?}: {}", out.t_sys_k);
        let worst = worst_in_window(&out);
        assert!(worst < 1e-3, "{t_sys_load_k:?}: worst T_A error {worst} K");
    }
}

#[test]
fn y_factor_gives_receiver_and_system_temperature() {
    let (t_rx, t_sys) = y_factor(290.0 + 80.0, 10.0 + 80.0, 290.0, 10.0).unwrap();
    assert!((t_rx - 80.0).abs() < 1e-9, "{t_rx}");
    assert!((t_sys - 90.0).abs() < 1e-9, "{t_sys}");
    assert!(y_factor(90.0, 370.0, 290.0, 10.0).is_err());
    assert!(y_factor(100.0, 100.0, 290.0, 10.0).is_err());
}

#[test]
fn y_factor_calibration_runs_through_the_pipeline() {
    let a = analytic(90.0);
    let lsr = ramp(20, -11.0, -10.9);
    let hot = a.band.spectra(&lsr, 370.0, no_line, None);
    let cold = a.band.spectra(&lsr, 90.0, no_line, None);
    let calibration = Calibration::YFactor {
        hot: (a.band.recording(&hot, &lsr), vec![0..20]),
        cold: (a.band.recording(&cold, &lsr), vec![0..20]),
        t_hot_k: 290.0,
        t_cold_k: 10.0,
    };
    let out = a.run(&a.sky(), &calibration, &params(WINDOW)).unwrap();
    assert!((out.t_rx_k.unwrap() - 80.0).abs() < 1e-3, "T_rx {:?}", out.t_rx_k);
    assert!((out.t_sys_k - 90.0).abs() < 1e-3, "T_sys {}", out.t_sys_k);
    let worst = worst_in_window(&out);
    assert!(worst < 1e-3, "worst T_A error {worst} K");
}

#[test]
fn noise_matches_the_radiometer_equation() {
    let band = Band::new(2048, 2.4e6, 11);
    let mut rng = Rng::new(5);
    // A realistic Δv_LSR drift over 10 minutes (0.02 km/s, a tenth of a channel).
    let (on_lsr, ref_lsr) = (ramp(600, -12.0, -11.98), ramp(600, -11.7, -11.68));
    let on = band.spectra(&on_lsr, 120.0, on_line, Some(&mut rng));
    let reference = band.spectra(&ref_lsr, 120.0, ref_line, Some(&mut rng));
    let sky = Reference::Sky {
        rec: band.recording(&reference, &ref_lsr),
        ranges: vec![0..600],
        line_k: Some(profile(ref_line)),
    };
    let manual = Calibration::Manual { t_sys_k: 120.0 };
    let out = process(&band.recording(&on, &on_lsr), &[0..600], &sky, &manual, &params(WINDOW)).unwrap();
    // The 2.5 km/s boxcar averages 2·5 + 1 grid points of 0.247 km/s, so the threshold's rms is about
    // rms/√11 (nearly independent points: the LSR drift is a tenth of a channel).
    let tangent = out.tangent.unwrap();
    let ratio = tangent.rms_k * 11f64.sqrt() / out.rms_k;
    assert!((0.85..=1.15).contains(&ratio), "smoothed rms {} K, rms {} K", tangent.rms_k, out.rms_k);
    assert_eq!(tangent.threshold_k, (3.0 * tangent.rms_k).max(1.0));
    let expected = 120.0 * (2.0f64 / (2.4e6 / 2048.0 * 600.0)).sqrt() / 0.7;
    assert!((out.expected_rms_k / expected - 1.0).abs() < 0.01, "{} vs {expected}", out.expected_rms_k);
    let ratio = out.rms_k / out.expected_rms_k;
    assert!((0.8..=1.2).contains(&ratio), "rms {} K, expected {} K", out.rms_k, out.expected_rms_k);
    assert!(out.flagged_fraction < 1e-3);
    assert!(all_finite(&out));
}

#[test]
fn mismatched_or_empty_input_is_an_error() {
    let a = analytic(120.0);
    let manual = Calibration::Manual { t_sys_k: 120.0 };
    let p = params(WINDOW);
    let message = |r: Result<Processed, ProcessError>| r.unwrap_err().0;

    let narrow = Band::new(2048, 1e6, 7);
    let narrow_data = narrow.spectra(&a.ref_lsr, 120.0, ref_line, None);
    let other = Reference::Sky { rec: narrow.recording(&narrow_data, &a.ref_lsr), ranges: vec![0..40], line_k: None };
    let m = message(a.run(&other, &manual, &p));
    assert!(m.contains("channels"), "{m}");

    let moved = Recording { center_hz: a.band.center_hz + 1e5, ..a.band.recording(&a.reference, &a.ref_lsr) };
    let other = Reference::Sky { rec: moved, ranges: vec![0..40], line_k: None };
    let m = message(a.run(&other, &manual, &p));
    assert!(m.contains("center frequency"), "{m}");

    let on = a.band.recording(&a.on, &a.on_lsr);
    for ranges in [vec![], vec![3..3]] {
        let m = message(process(&on, &ranges, &a.sky(), &manual, &p));
        assert!(m.contains("empty"), "{m}");
    }
    let m = message(process(&on, &[0..41], &a.sky(), &manual, &p));
    assert!(m.contains("outside"), "{m}");
    let empty_ref = Reference::Sky { rec: a.band.recording(&a.reference, &a.ref_lsr), ranges: vec![], line_k: None };
    let m = message(a.run(&empty_ref, &manual, &p));
    assert!(m.contains("empty"), "{m}");

    let no_profile =
        Reference::Sky { rec: a.band.recording(&a.reference, &a.ref_lsr), ranges: vec![0..40], line_k: None };
    let m = message(a.run(&no_profile, &manual, &params(None)));
    assert!(m.contains("line window"), "{m}");
}

#[test]
fn flagged_data_never_yields_nan() {
    let a = analytic(120.0);
    let manual = Calibration::Manual { t_sys_k: 120.0 };
    let all = vec![0xFF; 40 * 4096 / 8];
    let on = Recording { flags: Some(&all), ..a.band.recording(&a.on, &a.on_lsr) };
    let m = process(&on, &[0..40], &a.sky(), &manual, &params(WINDOW)).unwrap_err().0;
    assert!(m.contains("Insufficient data"), "{m}");
    let flagged_ref = Reference::Sky {
        rec: Recording { flags: Some(&all), ..a.band.recording(&a.reference, &a.ref_lsr) },
        ranges: vec![0..40],
        line_k: None,
    };
    let m = a.run(&flagged_ref, &manual, &params(WINDOW)).unwrap_err().0;
    assert!(m.contains("Insufficient data"), "{m}");

    // Channels 1000..1010 flagged in every ON spectrum (a persistent carrier inside the line).
    let mut persistent = vec![false; 4096];
    persistent[1000..1010].fill(true);
    let flags: Vec<u8> = (0..40).flat_map(|_| pack_flags(&persistent)).collect();
    let on = Recording { flags: Some(&flags), ..a.band.recording(&a.on, &a.on_lsr) };
    let out = process(&on, &[0..40], &a.sky(), &manual, &params(WINDOW)).unwrap();
    assert!(all_finite(&out));
    assert!((10.0 / 4096.0..10.0 / 4096.0 + 1e-4).contains(&out.flagged_fraction));
    assert!(out.flagged_mean[1000..1010].iter().all(|v| *v == 0.0));
    let worst = worst_in_window(&out);
    assert!(worst < 1e-3, "worst T_A error {worst} K");
}

#[test]
fn params_default_to_the_ui_values() {
    let p = Params::default();
    assert_eq!((p.mask_k, p.mask_window, p.baseline_degree, p.line_window_kms), (5.0, 61, 1, None));
    assert_eq!((p.eta, p.r0_kpc, p.v0_kms, p.tangent_smoothing_kms), (0.7, 8.5, 220.0, 2.5));
}

#[test]
fn eta_and_the_tangent_smoothing_are_checked() {
    let a = analytic(120.0);
    let manual = Calibration::Manual { t_sys_k: 120.0 };
    for width in [-0.1, f64::NAN, f64::INFINITY] {
        let m = a.run(&a.sky(), &manual, &Params { tangent_smoothing_kms: width, ..params(WINDOW) }).unwrap_err().0;
        assert_eq!(m, "The tangent smoothing width must be zero or more km/s.", "{width}");
    }
    for eta in [0.0, -0.5, 1.01, f64::NAN] {
        assert_eq!(check_eta(eta).unwrap_err().0, "The beam efficiency η must be greater than 0 and at most 1.");
    }
    assert_eq!(check_eta(1.0), Ok(()));
}

#[test]
fn boxcar_averages_the_covered_points_within_half_the_width() {
    // Grid of 0.5 km/s; width 2 km/s takes the points within ±1 km/s, i.e. ±2 points.
    let values = [1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 100.0, 8.0];
    let coverage = [1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 0.0, 3.0];
    let out = boxcar(&values, &coverage, 0.5, 2.0);
    // A line keeps its values where the window is whole and covered; ends and gaps shorten it.
    assert_eq!((out[0], out[2], out[3]), (2.0, 3.0, 4.0));
    assert_eq!(out[5], (4.0 + 5.0 + 6.0 + 8.0) / 4.0);
    assert_eq!(out[6], 0.0, "a gap stays a gap");
    assert_eq!(out[7], (6.0 + 8.0) / 2.0, "the gap is left out of the mean");
    assert_eq!(boxcar(&values, &coverage, 0.5, 0.0), [1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 0.0, 8.0]);
    // The span averaged: 5 points of 0.5 km/s for 2 km/s; one point below a step.
    assert_eq!((boxcar_span_kms(0.5, 2.0), boxcar_span_kms(-0.5, 2.4), boxcar_span_kms(0.5, 0.0)), (2.5, 2.5, 0.5));
}

#[test]
fn the_residual_against_the_model_is_taken_inside_the_line_window() {
    let a = analytic(120.0);
    let fit = Calibration::FitReference { model_k: profile(on_line) };
    let out = a.run(&a.sky(), &fit, &params(None)).unwrap();
    assert_eq!(out.smoothing_span_kms, boxcar_span_kms(out.velocity.dv_kms, 2.5));
    assert!((out.smoothing_span_kms - 2.5).abs() < out.velocity.dv_kms, "{}", out.smoothing_span_kms);

    // Noise-free and fitted to the same profile: the residual vanishes.
    let (model, rms) = model_residual(&out, &profile(on_line), 0.7);
    assert_eq!(model.len(), out.t_b.len());
    assert!(rms.unwrap() < 1e-3, "{rms:?}");
    let v = grid(&out);
    let j = v.iter().position(|v| (v - 40.0).abs() < 0.05).unwrap();
    assert!((model[j].unwrap() - on_line(v[j]) / 0.7).abs() < 1e-3, "{:?} at {}", model[j], v[j]);

    // Against no line, the residual is T_B itself inside the window; gaps have no model value.
    let zero = Profile { v0_kms: -300.0, dv_kms: 1.0, values: vec![0.0; 601] };
    let mut gappy = out.clone();
    gappy.velocity.values[j] = 0.0;
    let (model, rms) = model_residual(&gappy, &zero, 0.7);
    assert_eq!(model[j], None);
    let (lo, hi) = out.line_window_kms;
    let inside: Vec<f64> = (0..v.len())
        .filter(|&k| k != j && (lo..=hi).contains(&v[k]) && out.velocity.values[k] > 0.0)
        .map(|k| out.t_b[k])
        .collect();
    let direct = (inside.iter().map(|t| t * t).sum::<f64>() / inside.len() as f64).sqrt();
    assert!((rms.unwrap() - direct).abs() < 1e-12);

    // A manual window past the pack's grid (0 to 50 km/s): points off it have no model and no residual.
    let short = Profile { v0_kms: 0.0, dv_kms: 1.0, values: vec![0.7; 51] };
    let wide = Processed { line_window_kms: (-150.0, 250.0), ..out.clone() };
    let (model, rms) = model_residual(&wide, &short, 0.7);
    let covered = |k: usize| wide.velocity.values[k] > 0.0;
    assert!((0..v.len()).any(|k| covered(k) && v[k] < 0.0), "the grid has data off the pack's grid");
    assert!((0..v.len()).all(|k| model[k].is_some() == (covered(k) && (0.0..=50.0).contains(&v[k]))));
    let on_pack: Vec<f64> = (0..v.len()).filter(|&k| model[k].is_some()).map(|k| wide.t_b[k] - 1.0).collect();
    let direct = (on_pack.iter().map(|t| t * t).sum::<f64>() / on_pack.len() as f64).sqrt();
    assert!((rms.unwrap() - direct).abs() < 1e-12);

    let narrow = Processed { line_window_kms: (1000.0, 1001.0), ..out };
    assert_eq!(model_residual(&narrow, &zero, 0.7).1, None);
}

#[test]
fn an_even_mask_window_is_an_error() {
    let a = analytic(120.0);
    let manual = Calibration::Manual { t_sys_k: 120.0 };
    let m = a.run(&a.sky(), &manual, &Params { mask_window: 60, ..params(WINDOW) }).unwrap_err().0;
    assert_eq!(m, "The mask window must be an odd number of spectra.");
}

#[test]
fn the_running_median_ignores_non_finite_values() {
    // Sorted with the NaN and infinity, the middle of five values would be 3.
    let out = running_median_scale(&[1.0, 2.0, 3.0, f64::NAN, f64::INFINITY], 61);
    assert!(out.iter().all(|(m, _)| *m == 2.0), "{out:?}");
    let mask = running_mad_mask(&[10.0, 10.1, 9.9, 10.05, f64::NAN, f64::NAN, f64::NAN, f64::NAN], 61, 5.0);
    assert_eq!(mask, [false, false, false, false, true, true, true, true]);
    // A window with no finite value does not panic.
    assert_eq!(running_mad_mask(&[f64::NAN, f64::NEG_INFINITY], 3, 5.0), [true, true]);
}

#[test]
fn overlapping_repeated_and_empty_ranges_are_errors() {
    let a = analytic(120.0);
    let manual = Calibration::Manual { t_sys_k: 120.0 };
    let p = params(WINDOW);
    let on = a.band.recording(&a.on, &a.on_lsr);
    let message = |r: Result<Processed, ProcessError>| r.unwrap_err().0;

    for (ranges, word) in [
        (vec![0..20, 10..30], "overlap"),
        (vec![0..20, 0..20], "overlap"),
        (vec![20..40, 0..21], "overlap"),
        (vec![0..20, 25..25], "empty"),
        (vec![0..20, Range { start: 30, end: 25 }], "empty"),
        (vec![0..20, 30..41], "outside"),
    ] {
        let m = message(process(&on, &ranges, &a.sky(), &manual, &p));
        assert!(m.starts_with("The ON selection") && m.contains(word), "{ranges:?}: {m}");
    }
    // Adjacent ranges do not overlap.
    process(&on, &[0..20, 20..40], &a.sky(), &manual, &p).unwrap();

    let repeated = Reference::Sky {
        rec: a.band.recording(&a.reference, &a.ref_lsr),
        ranges: vec![0..10, 5..15],
        line_k: Some(profile(ref_line)),
    };
    let m = message(a.run(&repeated, &manual, &p));
    assert!(m.starts_with("The reference selection") && m.contains("overlap"), "{m}");

    let lsr = ramp(20, -11.0, -10.9);
    let hot = a.band.spectra(&lsr, 370.0, no_line, None);
    let cold = a.band.spectra(&lsr, 90.0, no_line, None);
    let y = |hot_ranges: Vec<Range<usize>>| Calibration::YFactor {
        hot: (a.band.recording(&hot, &lsr), hot_ranges),
        cold: (a.band.recording(&cold, &lsr), vec![0..20]),
        t_hot_k: 290.0,
        t_cold_k: 10.0,
    };
    let m = message(a.run(&a.sky(), &y(vec![0..10, 9..20]), &p));
    assert!(m.starts_with("The hot load selection") && m.contains("overlap"), "{m}");
}

/// ON line reaching past the top of the band: 30 K at +90 km/s, FWHM 40 km/s.
fn edge_line(v: f64) -> f64 {
    gauss(v, 30.0, 90.0, 40.0)
}

#[test]
fn a_missing_tangent_says_why() {
    let a = analytic(120.0);
    let manual = Calibration::Manual { t_sys_k: 120.0 };
    let note = |out: Processed| {
        assert_eq!(out.tangent, None);
        out.tangent_note.unwrap()
    };

    let found = a.run(&a.sky(), &manual, &params(WINDOW)).unwrap();
    assert!(found.tangent.is_some() && found.tangent_note.is_none());

    let m = note(a.run(&a.sky(), &manual, &Params { galactic_l_deg: 120.0, ..params(WINDOW) }).unwrap());
    assert!(m.contains("0° < l < 90°") && m.contains("120.00°"), "{m}");
    let m = note(a.run(&a.sky(), &manual, &Params { galactic_l_deg: 0.0, ..params(WINDOW) }).unwrap());
    assert!(m.contains("0° < l < 90°"), "{m}");

    // No line in the window (a constant baseline cannot tilt it up; the line outside raises the threshold).
    let flat = Params { baseline_degree: 0, ..params(Some((-110.0, -60.0))) };
    let m = note(a.run(&a.sky(), &manual, &flat).unwrap());
    assert!(m.contains("stays below the threshold of") && m.contains("inside the line window"), "{m}");

    // The window ends on the line's upper flank.
    let m = note(a.run(&a.sky(), &manual, &params(Some((-10.0, 60.0)))).unwrap());
    assert!(m.contains("upper edge of the line window") && m.contains("widen the line window"), "{m}");

    // The line runs past the top of the band (about +93 km/s LSR).
    let on = a.band.spectra(&a.on_lsr, 120.0, edge_line, None);
    let out = process(&a.band.recording(&on, &a.on_lsr), &[0..40], &a.sky(), &manual, &params(Some((40.0, 300.0))));
    let m = note(out.unwrap());
    assert!(m.contains("highest velocity with data"), "{m}");
}

#[test]
fn tangent_velocity_tells_why_there_is_no_crossing() {
    let v: Vec<f64> = (0..11).map(f64::from).collect();
    let t: Vec<f64> = v.iter().map(|v| 10.0 - v).collect();
    assert!((tangent_velocity(&v, &t, (0.0, 10.0), 2.5).unwrap() - 7.5).abs() < 1e-12);
    assert_eq!(tangent_velocity(&v, &t, (0.0, 10.0), 20.0), Err(NoCrossing::BelowThreshold));
    assert_eq!(tangent_velocity(&v, &t, (0.0, 5.0), 2.5), Err(NoCrossing::WindowEdge));
    let rising: Vec<f64> = v.clone();
    assert_eq!(tangent_velocity(&v, &rising, (0.0, 50.0), 2.5), Err(NoCrossing::DataEdge));
}

#[test]
fn erfc_matches_the_tabulated_values() {
    for (x, want) in [(0.0, 1.0), (0.5, 0.4795001222), (1.0, 0.1572992071), (2.0, 0.004677734981), (-1.0, 1.8427007929)]
    {
        assert!((erfc(x) - want).abs() <= 2e-7, "erfc({x}) = {} against {want}", erfc(x));
    }
}

/// The edge model itself: a = [5, 30, 3] K, v_t = 100 km/s, on a 0.25 km/s grid from 0 to 200 km/s.
fn edge_profile() -> (Vec<f64>, Vec<f64>) {
    let v: Vec<f64> = (0..=800).map(|j| 0.25 * f64::from(j)).collect();
    let model = |v: f64| [5.0, 30.0, 3.0].iter().zip(EDGE_WIDTHS_KMS).map(|(a, w)| a * erfc((v - 100.0) / w)).sum();
    let t = v.iter().map(|&v| model(v)).collect();
    (v, t)
}

#[test]
fn the_edge_fit_recovers_the_terminal_velocity_of_its_model() {
    let (v, t) = edge_profile();
    let fit = edge_fit(&v, &t, (80.0, 150.0)).unwrap();
    assert!((fit.v_t_kms - 100.0).abs() <= 0.05, "v_t {}", fit.v_t_kms);
    assert!(
        fit.amplitudes_k.iter().zip([5.0, 30.0, 3.0]).all(|(a, want)| (a - want).abs() < 1e-3),
        "{:?}",
        fit.amplitudes_k
    );
    assert!(fit.rms_k < 1e-3, "rms {}", fit.rms_k);
    assert_eq!(fit.window_kms, (80.0, 150.0));
}

#[test]
fn the_edge_fit_finds_the_terminal_velocity_in_noise() {
    let (v, clean) = edge_profile();
    for seed in 1..=12 {
        let mut rng = Rng::new(seed);
        let t: Vec<f64> = clean.iter().map(|t| t + 0.3 * rng.normal()).collect();
        let fit = edge_fit(&v, &t, (80.0, 150.0)).unwrap();
        assert!((fit.v_t_kms - 100.0).abs() <= 1.0, "seed {seed}: v_t {}", fit.v_t_kms);
    }
}

#[test]
fn the_edge_fit_tells_why_there_is_no_edge() {
    let (v, t) = edge_profile();
    // The window ends on the edge, so the best v_t sits at its upper end.
    assert_eq!(edge_fit(&v, &t, (40.0, 90.0)), Err(NoEdge::WindowEdge));
    assert_eq!(edge_fit(&v, &vec![0.0; v.len()], (80.0, 150.0)), Err(NoEdge::NoAmplitude));
    // 100 to 102 km/s holds 9 points.
    assert_eq!(edge_fit(&v, &t, (100.0, 102.0)), Err(NoEdge::TooFewPoints));
    let notes = [NoEdge::TooFewPoints, NoEdge::NoAmplitude, NoEdge::WindowEdge].map(|e| e.note((88.9, 158.9)));
    assert!(
        notes.iter().all(|m| m.starts_with("No tangent velocity: ") && m.contains("88.9 to 158.9 km/s")),
        "{notes:?}"
    );
    assert!(notes[2].contains("the edge fit ended at the edge of its window"), "{}", notes[2]);
}

#[test]
fn a_tangent_from_an_older_file_reads_with_the_fit_fields_zero() {
    let old = r#"{"vMaxKms": 128.9, "smoothingKms": 2.5, "rmsK": 0.1, "thresholdK": 1.0, "rKpc": 4.25, "vKms": 238.9}"#;
    let t: Tangent = serde_json::from_str(old).unwrap();
    assert_eq!(t.v_max_kms, 128.9);
    assert_eq!(
        (t.threshold_v_kms, t.fit_window_kms, t.fit_amplitudes_k, t.fit_rms_k),
        (0.0, (0.0, 0.0), [0.0; 3], 0.0)
    );
}
