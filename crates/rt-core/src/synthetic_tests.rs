use super::*;
use crate::constants::HI_REST_HZ;
use crate::spectrum::{RunningMean, SourceKind, SpectrumSource, Unit};

fn stats(values: &[f64]) -> (f64, f64) {
    let n = values.len() as f64;
    let mean = values.iter().sum::<f64>() / n;
    let variance = values.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / (n - 1.0);
    (mean, variance.sqrt())
}

fn fields(errors: &[FieldError]) -> Vec<&str> {
    errors.iter().map(|e| e.field.as_str()).collect()
}

fn single_line(center_frequency_hz: f64) -> SyntheticSource {
    SyntheticSource::new(SyntheticParams {
        center_frequency_hz,
        components: vec![HiComponent { amplitude_k: 30.0, offset_hz: 20_000.0, fwhm_hz: 110_000.0 }],
        ..SyntheticParams::default()
    })
    .unwrap()
}

fn peak_channel(source: &SyntheticSource) -> u32 {
    let format = source.format();
    (0..format.channels)
        .max_by(|a, b| {
            let ta = source.sky_temperature_k(format.channel_frequency_hz(*a));
            let tb = source.sky_temperature_k(format.channel_frequency_hz(*b));
            ta.partial_cmp(&tb).unwrap()
        })
        .unwrap()
}

#[test]
fn defaults_match_the_plan() {
    let p = SyntheticParams::default();
    assert_eq!(p.center_frequency_hz, 1_420_405_000.0);
    assert_eq!(p.sample_rate_hz, 2_400_000.0);
    assert_eq!(p.channels, 2048);
    assert_eq!(p.integration_s, 1.0);
    assert_eq!(p.system_temperature_k, 150.0);
    assert_eq!(
        p.components,
        vec![
            HiComponent { amplitude_k: 30.0, offset_hz: 20_000.0, fwhm_hz: 110_000.0 },
            HiComponent { amplitude_k: 12.0, offset_hz: -230_000.0, fwhm_hz: 70_000.0 },
        ]
    );
    assert!(p.validate().is_empty());
}

#[test]
fn source_reports_kind_and_format() {
    let source = SyntheticSource::new(SyntheticParams::default()).unwrap();
    assert_eq!(source.kind(), SourceKind::Synthetic);
    let format = source.format();
    assert_eq!(format.unit, Unit::Raw);
    assert_eq!(format.channels, 2048);
    assert_eq!(format.sample_rate_hz, 2_400_000.0);
    assert_eq!(format.center_frequency_hz, 1_420_405_000.0);
    assert_eq!(format.integration_s, 1.0);
    assert_eq!(source.expected().len(), 2048);
}

#[test]
fn noise_matches_radiometer_equation() {
    let mut source = SyntheticSource::new(SyntheticParams::default()).unwrap();
    let expected = source.expected().to_vec();
    let mut residuals = Vec::with_capacity(200 * expected.len());
    for _ in 0..200 {
        let spectrum = source.next_spectrum().unwrap().mean;
        assert_eq!(spectrum.len(), expected.len());
        for (value, model) in spectrum.iter().zip(&expected) {
            residuals.push(f64::from(*value) / model - 1.0);
        }
    }
    let (mean, deviation) = stats(&residuals);
    let predicted = 1.0 / (2_400_000.0_f64 / 2048.0 * 1.0).sqrt();
    assert!((deviation / predicted - 1.0).abs() < 0.02, "deviation {deviation}, expected {predicted}");
    assert!(mean.abs() < 0.0005, "mean {mean}");
}

#[test]
fn averaging_reduces_noise() {
    let mut source = SyntheticSource::new(SyntheticParams::default()).unwrap();
    let expected = source.expected().to_vec();
    let mut mean = RunningMean::new(expected.len());
    for _ in 0..100 {
        mean.add(&source.next_spectrum().unwrap().mean);
    }
    let residuals: Vec<f64> =
        mean.mean().iter().zip(&expected).map(|(value, model)| f64::from(*value) / model - 1.0).collect();
    let (_, deviation) = stats(&residuals);
    let predicted = source.format().relative_noise(100);
    assert!((deviation / predicted - 1.0).abs() < 0.10, "deviation {deviation}, expected {predicted}");
}

#[test]
fn spectra_are_finite_and_positive() {
    let mut source = SyntheticSource::new(SyntheticParams::default()).unwrap();
    for _ in 0..20 {
        assert!(source.next_spectrum().unwrap().mean.iter().all(|v| v.is_finite() && *v > 0.0));
    }
}

#[test]
fn same_seed_repeats() {
    let mut a = SyntheticSource::new(SyntheticParams { seed: 42, ..SyntheticParams::default() }).unwrap();
    let mut b = SyntheticSource::new(SyntheticParams { seed: 42, ..SyntheticParams::default() }).unwrap();
    for _ in 0..3 {
        assert_eq!(a.next_spectrum().unwrap().mean, b.next_spectrum().unwrap().mean);
    }
}

#[test]
fn different_seed_differs() {
    let mut a = SyntheticSource::new(SyntheticParams { seed: 1, ..SyntheticParams::default() }).unwrap();
    let mut b = SyntheticSource::new(SyntheticParams { seed: 2, ..SyntheticParams::default() }).unwrap();
    assert_ne!(a.next_spectrum().unwrap().mean, b.next_spectrum().unwrap().mean);
}

#[test]
fn line_sits_at_rest_frequency_plus_offset() {
    let source = single_line(1_420_405_000.0);
    let format = source.format();
    let line = HI_REST_HZ + 20_000.0;
    let nearest = ((line - format.channel_frequency_hz(0)) / format.channel_width_hz()).round() as u32;
    assert_eq!(peak_channel(&source), nearest);
    assert!((source.sky_temperature_k(line) - 30.0).abs() < 1e-9);
    // Half maximum at ±FWHM/2 = ±55 kHz from the line center.
    assert!((source.sky_temperature_k(line + 55_000.0) - 15.0).abs() < 1e-9);
    assert!((source.sky_temperature_k(line - 55_000.0) - 15.0).abs() < 1e-9);
}

#[test]
fn line_moves_when_tuned_away() {
    let source = single_line(1_420_000_000.0);
    let format = source.format();
    let offset_from_center = format.channel_frequency_hz(peak_channel(&source)) - 1_420_000_000.0;
    // ν_HI − ν_c = 405.752 kHz, plus the 20 kHz component offset.
    assert!((offset_from_center - 425_751.768).abs() <= format.channel_width_hz());
}

#[test]
fn expected_is_bandpass_times_system_plus_sky() {
    let source = SyntheticSource::new(SyntheticParams::default()).unwrap();
    let format = source.format();
    for k in [0u32, 500, 1024, 2047] {
        let x = (f64::from(k) - 1024.0) / 1024.0;
        let model = bandpass(x) * (150.0 + source.sky_temperature_k(format.channel_frequency_hz(k)));
        assert!((source.expected()[k as usize] - model).abs() < 1e-9);
    }
}

#[test]
fn bandpass_shape() {
    assert!((0.9..=1.1).contains(&bandpass(0.0)));
    assert!(bandpass(1.0) < 0.3);
    assert!(bandpass(-1.0) < 0.3);
    for i in -100..=100 {
        let x = f64::from(i) / 100.0;
        assert!(bandpass(x) > 0.0);
    }
}

#[test]
fn invalid_params_are_reported() {
    let params = SyntheticParams {
        channels: 0,
        integration_s: 0.01,
        system_temperature_k: -1.0,
        components: vec![HiComponent { amplitude_k: 1.0, offset_hz: 0.0, fwhm_hz: 0.0 }],
        ..SyntheticParams::default()
    };
    let errors = params.validate();
    assert_eq!(
        fields(&errors),
        ["synthetic.channels", "synthetic.integrationS", "synthetic.systemTemperatureK", "synthetic.components"]
    );
    assert!(SyntheticSource::new(params).is_err());
}

#[test]
fn non_finite_and_out_of_range_values_are_rejected() {
    let params = SyntheticParams {
        center_frequency_hz: f64::NAN,
        sample_rate_hz: 1.0,
        channels: 100_000,
        components: (0..9).map(|_| HiComponent { amplitude_k: 1.0, offset_hz: 0.0, fwhm_hz: 1e4 }).collect(),
        ..SyntheticParams::default()
    };
    assert_eq!(
        fields(&params.validate()),
        ["synthetic.centerFrequencyHz", "synthetic.sampleRateHz", "synthetic.channels", "synthetic.components"]
    );
}

#[test]
fn too_short_integration_is_rejected() {
    // 2.4 MHz / 16384 = 146.5 Hz; with 0.1 s, Δν·t = 14.6.
    let params = SyntheticParams { channels: 16384, integration_s: 0.1, ..SyntheticParams::default() };
    let errors = params.validate();
    assert_eq!(fields(&errors), ["synthetic.integrationS"]);
    // Same channel count with t = 1 s: Δν·t = 146.5, valid.
    assert!(SyntheticParams { channels: 16384, ..SyntheticParams::default() }.validate().is_empty());
}

#[test]
fn json_keys_match_the_typescript_types() {
    let value = serde_json::to_value(SyntheticParams::default()).unwrap();
    for key in
        ["centerFrequencyHz", "sampleRateHz", "channels", "integrationS", "systemTemperatureK", "components", "seed"]
    {
        assert!(value.get(key).is_some(), "missing key: {key}");
    }
    for key in ["amplitudeK", "offsetHz", "fwhmHz"] {
        assert!(value["components"][0].get(key).is_some(), "missing key: {key}");
    }
    let back: SyntheticParams = serde_json::from_value(value).unwrap();
    assert_eq!(back, SyntheticParams::default());
}

fn rfi(carrier_offset_hz: Option<f64>) -> RfiInjection {
    RfiInjection {
        carrier_offset_hz,
        carrier_k: 5.0,
        bursts_per_minute: 30.0,
        burst_duration_s: 0.3,
        burst_width_hz: 100_000.0,
        burst_k: 10.0,
    }
}

fn rfi_params(rfi: Option<RfiInjection>) -> SyntheticParams {
    SyntheticParams { channels: 1024, seed: 5, rfi, ..SyntheticParams::default() }
}

#[test]
fn clean_sk_matches_distribution() {
    let mut source = SyntheticSource::new(rfi_params(None)).unwrap();
    let m = (1.0 * 2_400_000.0 / 1024.0_f64).round();
    let mut sk = Vec::new();
    for _ in 0..50 {
        source.next_spectrum().unwrap();
        sk.extend_from_slice(source.last_sk());
    }
    let n = sk.len() as f64;
    let mean = sk.iter().sum::<f64>() / n;
    let variance = sk.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / n;
    assert!((mean - 1.0).abs() < 0.01, "mean {mean}");
    assert!((variance * m / 4.0 - 1.0).abs() < 0.15, "variance {variance}, 4/M {}", 4.0 / m);
}

#[test]
fn detector_recall_and_false_positives() {
    let mut source = SyntheticSource::new(rfi_params(Some(rfi(None)))).unwrap();
    let (mut burst_cells, mut caught, mut clean_cells, mut false_flags) = (0u32, 0u32, 0u32, 0u32);
    for _ in 0..100 {
        let integration = source.next_spectrum().unwrap();
        for (k, &covered) in source.last_injection().iter().enumerate() {
            let flagged = crate::spectrum::flag_at(&integration.flags, k);
            // The SK recall metric covers 10% to 50% of the blocks; longer bursts make SK drift back
            // toward 1 (the band-power detector handles those), so they are excluded.
            if (0.1..=0.5).contains(&covered) {
                burst_cells += 1;
                caught += u32::from(flagged);
            } else if covered == 0.0 {
                clean_cells += 1;
                false_flags += u32::from(flagged);
            }
        }
    }
    let recall = f64::from(caught) / f64::from(burst_cells);
    let false_rate = f64::from(false_flags) / f64::from(clean_cells);
    eprintln!("recall {recall:.4} over {burst_cells} cells, clean flag rate {false_rate:.5} over {clean_cells} cells");
    assert!(burst_cells >= 500, "{burst_cells}");
    assert!(recall >= 0.95, "recall {recall}");
    assert!(false_rate <= 0.01, "false rate {false_rate}");
}

#[test]
fn carrier_raises_max_hold_and_mean() {
    let carrier = RfiInjection { bursts_per_minute: 0.0, ..rfi(Some(100_000.0)) };
    let mut with = SyntheticSource::new(rfi_params(Some(carrier))).unwrap();
    let k = (512.0_f64 + 100_000.0 / (2_400_000.0 / 1024.0)).round() as usize;
    let integration = with.next_spectrum().unwrap();
    let model = with.expected()[k];
    let ratio = f64::from(integration.mean[k]) / model;
    assert!((ratio - 6.0).abs() < 0.3, "mean ratio {ratio}");
    assert!(f64::from(integration.max_hold[k]) > 6.0 * model);
    assert!(crate::spectrum::flag_at(&integration.flags, k));
    assert!(with.last_injection().iter().all(|&c| c == 0.0));
}

#[test]
fn rfi_none_keeps_old_spectra() {
    let params = SyntheticParams { seed: 9, ..SyntheticParams::default() };
    let mut source = SyntheticSource::new(params.clone()).unwrap();
    let mut rng = Rng::new(9);
    let sigma = source.relative_sigma;
    for _ in 0..3 {
        let old: Vec<f32> = source.expected().iter().map(|m| (m * (1.0 + sigma * rng.normal())) as f32).collect();
        assert_eq!(source.next_spectrum().unwrap().mean, old);
    }
}

#[test]
fn rfi_defaults_and_validation() {
    let old = serde_json::to_value(SyntheticParams::default()).unwrap();
    let mut without = old.clone();
    without.as_object_mut().unwrap().remove("rfi");
    let parsed: SyntheticParams = serde_json::from_value(without).unwrap();
    assert!(parsed.rfi.is_none());

    for bad in [
        RfiInjection { burst_width_hz: 0.0, ..rfi(None) },
        RfiInjection { carrier_k: -1.0, ..rfi(None) },
        RfiInjection { bursts_per_minute: f64::NAN, ..rfi(None) },
        RfiInjection { carrier_offset_hz: Some(f64::INFINITY), ..rfi(None) },
        RfiInjection { carrier_offset_hz: Some(1_300_000.0), ..rfi(None) },
        RfiInjection { bursts_per_minute: 601.0, ..rfi(None) },
    ] {
        let errors = SyntheticParams { rfi: Some(bad), ..SyntheticParams::default() }.validate();
        assert_eq!(fields(&errors), ["synthetic.rfi"]);
    }
    assert!(SyntheticParams { rfi: Some(rfi(Some(1e5))), ..SyntheticParams::default() }.validate().is_empty());
}

// ---- Pack sky ----

use std::sync::Arc;

use crate::astro::{Galactic, galactic_to_equatorial, julian_date, lsr_correction_kms, next_transit, to_horizontal};
use crate::constants::C;
use crate::observation::{MountMode, Pointing, Site, TargetCoordinate, TargetFrame};
use crate::pack::HiCube;
use crate::sky::{beam_fwhm_deg, beam_profile};

const PACK_SHA: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
/// 2026-12-08 00:00 UTC.
const DEC_8_2026: f64 = 1_796_688_000.0;

fn test_cube() -> Arc<HiCube> {
    Arc::new(HiCube::parse(include_bytes!("../tests/fixtures/hi4pi-test.rtpack")).unwrap())
}

fn pack_sky(eta: f64) -> PackSky {
    PackSky { name: "hi4pi-sky-test".into(), version: 1, sha256: PACK_SHA.into(), eta }
}

fn sky_params(eta: f64) -> SyntheticParams {
    SyntheticParams { sky: Some(pack_sky(eta)), ..SyntheticParams::default() }
}

fn tracking(l_deg: f64, b_deg: f64) -> Pointing {
    Pointing {
        mode: MountMode::Tracking,
        azimuth_deg: 0.0,
        elevation_deg: 0.0,
        target: Some(TargetCoordinate { frame: TargetFrame::Galactic, lon_deg: l_deg, lat_deg: b_deg }),
    }
}

/// Denizli (the default site), a 4 m dish at the HI rest frequency.
fn context(cube: Arc<HiCube>, pointing: Pointing, start_unix_s: f64) -> SkyContext {
    SkyContext { cube, site: Site::default(), pointing, start_unix_s, dish_diameter_m: 4.0, rest_hz: HI_REST_HZ }
}

/// Unix time of the first transit of (l, b) over Denizli after 2026-12-08 00:00 UTC.
fn transit_unix(l_deg: f64, b_deg: f64) -> f64 {
    let e = galactic_to_equatorial(Galactic { l_deg, b_deg });
    (next_transit(e, &Site::default(), julian_date(DEC_8_2026)).jd - 2_440_587.5) * 86400.0
}

fn gain(channels: u32, k: usize) -> f64 {
    let half = f64::from(channels) / 2.0;
    bandpass((k as f64 - half) / half)
}

fn argmax(values: &[f64]) -> usize {
    values.iter().enumerate().max_by(|a, b| a.1.total_cmp(b.1)).unwrap().0
}

/// Tracking (l, b) = (30, 0) deg from Denizli around transit, 400 spectra of 1 s: in every channel
/// the mean spectrum over the bandpass, minus T_sys, is η·T_B(v_topo + Δv_LSR) from the beam profile
/// within 5σ of the radiometer noise of the mean.
#[test]
fn tracking_spectrum_is_the_lsr_shifted_beam_profile() {
    let (eta, n) = (0.7, 400usize);
    let start = transit_unix(30.0, 0.0) - 200.0;
    let cube = test_cube();
    let params = SyntheticParams { seed: 3, ..sky_params(eta) };
    let mut source = SyntheticSource::with_sky(params, context(cube.clone(), tracking(30.0, 0.0), start)).unwrap();
    let format = source.format();
    let channels = format.channels as usize;
    let sky = beam_profile(&cube, 30.0, 0.0, beam_fwhm_deg(4.0, HI_REST_HZ));
    let target = galactic_to_equatorial(Galactic { l_deg: 30.0, b_deg: 0.0 });
    let c_kms = C / 1000.0;

    let mut mean = RunningMean::new(channels);
    let mut want = vec![0.0; channels];
    for i in 0..n {
        let jd = julian_date(start + (i as f64 + 0.5) * format.integration_s);
        assert!(to_horizontal(target, &Site::default(), jd).el_deg > 40.0);
        let dv = lsr_correction_kms(target, &Site::default(), jd);
        for (k, w) in want.iter_mut().enumerate() {
            let nu = format.channel_frequency_hz(k as u32);
            *w += eta * sky.profile.at(c_kms * (HI_REST_HZ - nu) / HI_REST_HZ + dv) / n as f64;
        }
        mean.add(&source.next_spectrum().unwrap().mean);
    }
    assert!(want.iter().cloned().fold(0.0, f64::max) > 10.0, "no line in the band");
    let sigma = format.relative_noise(n as u64);
    let mean = mean.mean();
    for k in 0..channels {
        let got = f64::from(mean[k]) / gain(format.channels, k) - 150.0;
        let noise = (150.0 + want[k]) * sigma;
        assert!((got - want[k]).abs() < 5.0 * noise, "channel {k}: {got} K, expected {} ± {noise}", want[k]);
    }
}

/// The model line peaks at the frequency where v_topo + Δv_LSR is the profile's peak velocity, and a
/// Δv_LSR larger by 10 km/s moves it up by 10 km/s / (c/ν0).
#[test]
fn line_peak_sits_at_the_lsr_shifted_frequency() {
    let start = transit_unix(30.0, 0.0);
    let cube = test_cube();
    // The first spectrum is centred on `start`.
    let mut source =
        SyntheticSource::with_sky(sky_params(1.0), context(cube.clone(), tracking(30.0, 0.0), start - 0.5)).unwrap();
    source.next_spectrum().unwrap();
    let format = source.format();
    let t_a: Vec<f64> =
        source.expected().iter().enumerate().map(|(k, p)| p / gain(format.channels, k) - 150.0).collect();

    let sky = beam_profile(&cube, 30.0, 0.0, beam_fwhm_deg(4.0, HI_REST_HZ));
    let v_peak = sky.profile.v0_kms + argmax(&sky.profile.values) as f64 * sky.profile.dv_kms;
    let target = galactic_to_equatorial(Galactic { l_deg: 30.0, b_deg: 0.0 });
    let dv = lsr_correction_kms(target, &Site::default(), julian_date(start));
    let c_kms = C / 1000.0;
    let nu_peak = HI_REST_HZ * (1.0 - (v_peak - dv) / c_kms);
    let got = format.channel_frequency_hz(argmax(&t_a) as u32);
    assert!((got - nu_peak).abs() <= format.channel_width_hz() / 2.0, "peak at {got} Hz, expected {nu_peak} Hz");

    // Peak of η·T_B on a 10 Hz grid across the band.
    let peak_hz = |dv: f64| {
        let grid: Vec<f64> = (0..240_000).map(|i| format.channel_frequency_hz(0) + 10.0 * i as f64).collect();
        let t: Vec<f64> =
            grid.iter().map(|&f| pack_antenna_temperature(&sky.profile, 1.0, HI_REST_HZ, dv, f)).collect();
        grid[argmax(&t)]
    };
    let shift = peak_hz(dv + 10.0) - peak_hz(dv);
    let want = 10.0 / (c_kms / HI_REST_HZ);
    assert!((shift - want).abs() <= 20.0, "shift {shift} Hz, expected {want} Hz");
}

/// A fixed pointing over 30 simulated minutes: the sky drifts through the beam and the profile is
/// recomputed as it moves, but not for every spectrum.
#[test]
fn fixed_pointing_drifts_and_recomputes_the_profile() {
    let params = SyntheticParams { channels: 256, integration_s: 10.0, ..sky_params(0.7) };
    let mut source = SyntheticSource::with_sky(params, context(test_cube(), Pointing::default(), DEC_8_2026)).unwrap();
    source.next_spectrum().unwrap();
    let first = source.profile_direction().unwrap();
    for _ in 1..180 {
        source.next_spectrum().unwrap();
    }
    let last = source.profile_direction().unwrap();
    let moved = crate::astro::separation_deg(first, last);
    let computations = source.profile_computations();
    eprintln!("moved {moved:.2} deg, {computations} profile computations over 180 spectra");
    let (l0, l1) = (crate::astro::to_galactic(first).l_deg, crate::astro::to_galactic(last).l_deg);
    assert!((l1 - l0).abs() > 1.0, "l {l0} -> {l1}");
    assert!(computations > 1 && computations < 180, "{computations}");
}

/// Twelve hours from transit, (30, 0) deg is below the horizon: no line, only T_sys.
#[test]
fn target_below_the_horizon_adds_nothing() {
    let start = transit_unix(30.0, 0.0) + 12.0 * 3600.0;
    let target = galactic_to_equatorial(Galactic { l_deg: 30.0, b_deg: 0.0 });
    assert!(to_horizontal(target, &Site::default(), julian_date(start + 0.5)).el_deg < 0.0);
    let mut source =
        SyntheticSource::with_sky(sky_params(1.0), context(test_cube(), tracking(30.0, 0.0), start)).unwrap();
    source.next_spectrum().unwrap();
    for (k, p) in source.expected().iter().enumerate() {
        assert_eq!(*p, gain(2048, k) * 150.0, "channel {k}");
    }
}

#[test]
fn pack_sky_round_trips_and_is_validated() {
    let params = sky_params(0.7);
    let value = serde_json::to_value(&params).unwrap();
    for key in ["name", "version", "sha256", "eta"] {
        assert!(value["sky"].get(key).is_some(), "missing key: {key}");
    }
    assert_eq!(serde_json::from_value::<SyntheticParams>(value).unwrap(), params);

    let mut old = serde_json::to_value(SyntheticParams::default()).unwrap();
    old.as_object_mut().unwrap().remove("sky");
    assert!(serde_json::from_value::<SyntheticParams>(old).unwrap().sky.is_none());

    assert!(SyntheticParams { sky: Some(pack_sky(1.0)), ..SyntheticParams::default() }.validate().is_empty());
    for eta in [0.0, -0.5, 1.01, f64::NAN, f64::INFINITY] {
        assert_eq!(fields(&sky_params(eta).validate()), ["synthetic.sky.eta"], "eta {eta}");
    }
    let sha = |s: &str| SyntheticParams {
        sky: Some(PackSky { sha256: s.into(), ..pack_sky(0.7) }),
        ..SyntheticParams::default()
    };
    for bad in ["", &PACK_SHA[1..], &format!("{PACK_SHA}0"), &PACK_SHA.replace('a', "g")] {
        assert_eq!(fields(&sha(bad).validate()), ["synthetic.sky.sha256"], "sha {bad}");
    }
}

#[test]
fn pack_sky_needs_its_context_and_the_matching_pack() {
    let errors = SyntheticSource::new(sky_params(0.7)).unwrap_err();
    assert_eq!(fields(&errors), ["synthetic.sky"]);

    let ctx = || context(test_cube(), tracking(30.0, 0.0), DEC_8_2026);
    for sky in [PackSky { name: "hi4pi-sky".into(), ..pack_sky(0.7) }, PackSky { version: 2, ..pack_sky(0.7) }] {
        let params = SyntheticParams { sky: Some(sky), ..SyntheticParams::default() };
        assert_eq!(fields(&SyntheticSource::with_sky(params, ctx()).unwrap_err()), ["synthetic.sky"]);
    }
    assert_eq!(fields(&SyntheticSource::with_sky(SyntheticParams::default(), ctx()).unwrap_err()), ["synthetic.sky"]);

    let no_target = Pointing { target: None, ..tracking(30.0, 0.0) };
    let errors = SyntheticSource::with_sky(sky_params(0.7), context(test_cube(), no_target, DEC_8_2026)).unwrap_err();
    assert_eq!(fields(&errors), ["pointing.target"]);
    assert!(SyntheticSource::with_sky(sky_params(0.7), ctx()).is_ok());
}

/// Recording speed with a pack sky in fixed mode at 0.1 s and 2048 channels; 100× real time needs
/// 1000 spectra/s. Run with
/// `cargo test --release -p rt-core pack_sky_throughput -- --ignored --nocapture`.
#[test]
#[ignore = "benchmark"]
fn pack_sky_throughput() {
    use std::time::Instant;
    let n = 20_000;
    let params = SyntheticParams { integration_s: 0.1, ..sky_params(0.7) };
    let rate = |source: &mut SyntheticSource| {
        let t = Instant::now();
        for _ in 0..n {
            source.next_spectrum().unwrap();
        }
        n as f64 / t.elapsed().as_secs_f64()
    };
    let plain = rate(&mut SyntheticSource::new(SyntheticParams { sky: None, ..params.clone() }).unwrap());
    let fixed = |cube: Arc<HiCube>| context(cube, Pointing::default(), DEC_8_2026);
    let test_pack = rate(&mut SyntheticSource::with_sky(params.clone(), fixed(test_cube())).unwrap());
    // A pack fine enough for the smoothing branch: 1 deg grid at 1.5 deg resolution, 171 channels.
    let fine = Arc::new(crate::sky::tests::cube(1.0, 1.5, 171, |l, b, k| {
        50.0 * (-(b / 5.0).powi(2)).exp() * (1.0 + (l + k as f64).to_radians().sin())
    }));
    let fine_params = SyntheticParams { sky: Some(PackSky { name: "test-sky".into(), ..pack_sky(0.7) }), ..params };
    let mut fine_source = SyntheticSource::with_sky(fine_params, fixed(fine.clone())).unwrap();
    let fine_rate = rate(&mut fine_source);
    let t = Instant::now();
    let profiles = 200;
    for i in 0..profiles {
        std::hint::black_box(beam_profile(&fine, 30.0 + 0.2 * i as f64, 0.0, beam_fwhm_deg(4.0, HI_REST_HZ)));
    }
    let per_profile_ms = t.elapsed().as_secs_f64() * 1e3 / profiles as f64;
    eprintln!(
        "spectra/s: no sky {plain:.0}, test pack (interpolation) {test_pack:.0}, 1 deg pack (smoothing) {fine_rate:.0} \
         with {} profile computations over {n} spectra; one smoothed profile {per_profile_ms:.3} ms",
        fine_source.profile_computations()
    );
    assert!(test_pack >= 1000.0 && fine_rate >= 1000.0);
}
