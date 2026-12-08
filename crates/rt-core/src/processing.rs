//! HI processing: from raw ON and reference spectra to a calibrated, baseline-subtracted brightness
//! temperature profile on an LSR velocity grid, and the tangent-point velocity.
//!
//! | Step | Formula | Source |
//! |---|---|---|
//! | Velocity | v = c·(ν0 − ν)/ν0, v_LSR = v_topo + Δv_LSR | radio convention; Δv_LSR from `astro::lsr_correction_kms` |
//! | Flags | \|x − m\| > k·1.4826·MAD, running median m over W spectra per channel; band power the same way | Rousseeuw and Croux 1993 |
//! | Ratio | r(ν) = P_on(ν)/P̄_ref(ν) per ON spectrum, on the frequency axis, before the LSR shift | position switching (NRAO GBT calibration notes, Morgan 2019) |
//! | Temperature | T = r·(T_sys + T_ref) − T_sys, so after the baseline projection P: T = P(r)·T_sys + P(r·T_ref) | derived; T_ref = 0 gives T = (P_on − P_ref)/P_ref·T_sys |
//! | Y factor | Y = P̄_hot/P̄_cold, T_rx = (T_hot − Y·T_cold)/(Y − 1), T_sys = T_rx + T_cold | arXiv:0903.0562; Pozar, Microwave Engineering |
//! | Fit | T_sys = Σ P(a)·(T_model − P(b)) / Σ P(a)² over the line window | least squares |
//! | Smoothing | T_B averaged over a boxcar of `tangent_smoothing_kms` (default 2.5 km/s, about two HI4PI channels); it feeds only the threshold crossing that anchors the edge fit's window | the last crossing on 0.25 km/s channels is biased outward by noise on a shallow wing |
//! | Tangent | threshold crossing v_thr: the largest velocity in the line window where the smoothed T_B exceeds max(3σ, 1 K), σ its rms outside the line window (kept for comparison); terminal velocity v_t: least-squares fit of T(v) = Σ a_i·erfc((v − v_t)/Δv_i), a_i ≥ 0, Δv_i = 6.3, 12.3, 25.9 km/s fixed, to the unsmoothed T_B in [v_thr − 40, v_thr + 30] km/s, v_t searched in 0.05 km/s steps; R = R0·sin l, V = v_t + V0·sin l, for 0° < l < 90° | McClure-Griffiths and Dickey 2007, ApJ 671, 427 (arXiv:0708.0870): Eq. 4 (written for the fourth quadrant, mirrored here), the widths of their abstract, and their Conclusions (threshold methods over-estimate the terminal velocity); the window is our choice; Binney and Merrifield 1998 |
//! | Noise | σ = (T_sys + T̄)·√(1/(Δν·t_on) + 1/(Δν·t_ref)) | radiometer equation |
//!
//! T_ref is the expected line η·T_B in the reference direction (0 for a load). a and b are the
//! weighted means of r and r·T_ref over the ON spectra on the LSR grid; P subtracts a polynomial fitted
//! outside the line window, and is linear, so a and b are projected separately and combined once T_sys
//! is known.

use std::ops::Range;

use serde::{Deserialize, Serialize};

use crate::constants::C;
use crate::spectrum::flag_at;

/// Speed of light (km/s).
const C_KMS: f64 = C / 1000.0;
/// MAD to standard deviation for Gaussian data (Rousseeuw and Croux 1993).
const MAD_SCALE: f64 = 1.4826;
/// Floor on the robust scale relative to the median: a constant series (noise-free data, f32
/// rounding) has MAD = 0 and would flag rounding differences.
const SCALE_FLOOR: f64 = 1e-6;
/// T_B above which a model profile counts as line (K), and the margin added on each side (km/s).
const LINE_LEVEL_K: f64 = 0.5;
const LINE_MARGIN_KMS: f64 = 10.0;
/// Lower limit of the tangent threshold (K).
const MIN_THRESHOLD_K: f64 = 1.0;
/// The widths McClure-Griffiths and Dickey 2007 fitted (cold, warm and fast components, in their
/// abstract; Δv = √2·σ_v, their §3.3), fixed here so the fit is linear in the amplitudes (km/s).
const EDGE_WIDTHS_KMS: [f64; 3] = [6.3, 12.3, 25.9];
/// The edge fit's window reaches this far below and above the threshold crossing (km/s): our choice,
/// the paper states no velocity window.
const EDGE_FIT_BELOW_KMS: f64 = 40.0;
const EDGE_FIT_ABOVE_KMS: f64 = 30.0;
/// Step of the v_t search (km/s), the fewest points a fit needs, and how close to a window end a v_t
/// counts as stuck there (km/s).
const EDGE_STEP_KMS: f64 = 0.05;
const EDGE_MIN_POINTS: usize = 10;
const EDGE_END_KMS: f64 = 1.0;
/// A fractional channel position this close to a channel is taken as that channel.
const SNAP: f64 = 1e-6;

/// One recording: `lsr_kms.len()` spectra of `channels` channels, row-major `[spectrum][channel]`.
#[derive(Debug, Clone, Copy)]
pub struct Recording<'a> {
    pub spectra: &'a [f32],
    pub channels: usize,
    /// Band center ν_c (Hz); channel k lies at ν_c + (k − N/2)·f_s/N (integer N/2), as in
    /// `SpectrumFormat::channel_frequency_hz`.
    pub center_hz: f64,
    pub sample_rate_hz: f64,
    /// Rest frequency ν0 of the line (Hz).
    pub rest_hz: f64,
    /// Recorded flags (spectral kurtosis), `channels.div_ceil(8)` bytes per spectrum, see `spectrum::flag_at`.
    pub flags: Option<&'a [u8]>,
    /// Δv_LSR of each spectrum (km/s): v_LSR = v_topo + Δv_LSR.
    pub lsr_kms: &'a [f64],
}

/// Bandpass reference: P̄_ref is the flagged mean of the reference spectra in `ranges`.
#[derive(Debug, Clone)]
pub enum Reference<'a> {
    /// Sky position with its expected line `line_k` (η·T_B on the v_LSR axis), moved to frequency
    /// with each reference spectrum's own Δv_LSR and averaged like P̄_ref.
    Sky { rec: Recording<'a>, ranges: Vec<Range<usize>>, line_k: Option<Profile> },
    /// Load: T_ref = 0 and the scale is the system temperature on the load. With a manual or Y-factor
    /// calibration it is `t_sys_load_k`, or T_sys/ā when `None` (ā: mean of a outside the line window,
    /// i.e. P_on/P_load); a fit to the reference finds it directly.
    Load { rec: Recording<'a>, ranges: Vec<Range<usize>>, t_sys_load_k: Option<f64> },
    /// Other spectra of the ON recording (drift or position switching within one file); their Δv_LSR
    /// are the ON recording's `lsr_kms` at those indices.
    SameRecording { ranges: Vec<Range<usize>>, line_k: Option<Profile> },
}

/// Values on a uniform velocity grid v_j = v0 + j·dv.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub v0_kms: f64,
    pub dv_kms: f64,
    pub values: Vec<f64>,
}

impl Profile {
    /// Value at v by linear interpolation; 0 outside the grid.
    pub fn at(&self, v_kms: f64) -> f64 {
        self.get(v_kms).unwrap_or(0.0)
    }

    /// Value at v by linear interpolation; `None` outside the grid.
    pub fn get(&self, v_kms: f64) -> Option<f64> {
        let x = (v_kms - self.v0_kms) / self.dv_kms;
        if !(0.0..=self.values.len() as f64 - 1.0).contains(&x) {
            return None;
        }
        let k = x.floor() as usize;
        let f = x - k as f64;
        Some(if f == 0.0 { self.values[k] } else { (1.0 - f) * self.values[k] + f * self.values[k + 1] })
    }

    fn velocity(&self, j: usize) -> f64 {
        self.v0_kms + j as f64 * self.dv_kms
    }
}

/// How the scale T_sys is found.
#[derive(Debug, Clone)]
pub enum Calibration<'a> {
    /// System temperature (K). With a sky or same-recording reference it is the one at the reference
    /// position, T_A = T_sys·(P_on − P_ref)/P_ref (NRAO GBT calibration notes); with a load, the one at
    /// the ON position, scaled to the load unless `t_sys_load_k` is given (see [`Reference::Load`]).
    Manual { t_sys_k: f64 },
    /// Hot load and cold sky recordings with their selections; T_sys = T_rx + T_cold.
    YFactor {
        hot: (Recording<'a>, Vec<Range<usize>>),
        cold: (Recording<'a>, Vec<Range<usize>>),
        t_hot_k: f64,
        t_cold_k: f64,
    },
    /// Least-squares fit of the ON profile to the expected η·T_B profile inside the line window.
    FitReference { model_k: Profile },
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Params {
    /// Flagging threshold k in robust standard deviations (default 5).
    pub mask_k: f64,
    /// Running median window W in spectra (default 61), shortened at the ends of each range.
    pub mask_window: usize,
    /// Baseline polynomial degree, 0 to 3 (default 1).
    pub baseline_degree: u8,
    /// Line window (km/s, LSR). `None`: where the model (or else the reference line) profile has
    /// T_B > 0.5 K, ± 10 km/s.
    pub line_window_kms: Option<(f64, f64)>,
    /// Main-beam efficiency η, T_B = T_A/η (team default 0.7, not measured).
    pub eta: f64,
    pub galactic_l_deg: f64,
    /// Galactocentric distance and circular speed of the Sun: IAU 8.5 kpc, 220 km/s (Kerr and
    /// Lynden-Bell 1986) or 8.15 kpc, 236 km/s (Reid et al. 2019).
    pub r0_kpc: f64,
    pub v0_kms: f64,
    /// Integration time of one spectrum (s), the same for the ON and reference recordings.
    pub integration_s: f64,
    /// Width of the boxcar applied to T_B for the threshold crossing that anchors the edge fit (km/s,
    /// default 2.5); 0 for none.
    pub tangent_smoothing_kms: f64,
}

impl Default for Params {
    /// The defaults the UI sends. `galactic_l_deg` and `integration_s` belong to the observation; the
    /// caller sets them.
    fn default() -> Self {
        Self {
            mask_k: 5.0,
            mask_window: 61,
            baseline_degree: 1,
            line_window_kms: None,
            eta: crate::observation::DEFAULT_MAIN_BEAM_EFFICIENCY,
            galactic_l_deg: 0.0,
            r0_kpc: 8.5,
            v0_kms: 220.0,
            integration_s: 1.0,
            tangent_smoothing_kms: 2.5,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Processed {
    /// Mean P_on of the selected ON spectra per channel (frequency order), before flagging.
    pub raw_mean: Vec<f64>,
    /// The same over unflagged samples; 0 where a channel is flagged in every spectrum.
    pub flagged_mean: Vec<f64>,
    /// P̄_ref per channel; 0 where a channel is flagged in every reference spectrum.
    pub ref_mean: Vec<f64>,
    /// Flagged samples over all samples of the ON selection.
    pub flagged_fraction: f64,
    /// The LSR grid (step c·Δν/ν0, ascending); `values` holds the number of ON spectra averaged at
    /// each point. Points with 0 have no data and are 0 in `a`, `b`, `t_a` and `t_b`.
    pub velocity: Profile,
    /// Grid mean of r = P_on/P̄_ref.
    pub a: Vec<f64>,
    /// Grid mean of r·T_ref (K).
    pub b: Vec<f64>,
    /// fit(a): the polynomial fitted to `a` outside the line window, the bandpass baseline in ratio units.
    /// Empty in `processing.json` files written before it existed.
    #[serde(default)]
    pub a_baseline: Vec<f64>,
    /// Baseline in kelvin, T_sys·fit(a) + fit(b); t_a = a·T_sys + b − baseline.
    pub baseline: Vec<f64>,
    /// The subtracted baseline on the T_B scale less its weighted mean outside the line window (the ON
    /// system temperature T_sys + T̄ of `expected_rms_k`): (baseline − (T_sys + T̄))/η, the slope and
    /// curvature the polynomial removed. Identically 0 for degree 0. Empty in older files.
    #[serde(default)]
    pub t_b_baseline: Vec<f64>,
    pub t_a: Vec<f64>,
    /// T_B = T_A/η.
    pub t_b: Vec<f64>,
    /// T_B smoothed with the boxcar of `tangent_smoothing_kms` ([`boxcar`]), the profile the threshold
    /// crossing is found on; 0 at uncovered points. Empty in older files.
    #[serde(default)]
    pub t_b_smoothed: Vec<f64>,
    /// Velocity span the boxcar actually averaged ([`boxcar_span_kms`]); 0 in older files.
    #[serde(default)]
    pub smoothing_span_kms: f64,
    /// The scale multiplying a: T_sys for a sky reference, the system temperature on the load for a load.
    pub t_sys_k: f64,
    /// Receiver temperature from the Y factor.
    pub t_rx_k: Option<f64>,
    pub line_window_kms: (f64, f64),
    /// Rms of T_B outside the line window (K, T_B scale).
    pub rms_k: f64,
    /// Radiometer-equation rms on the T_B scale, σ/η: T_sys + T̄ is the mean of a·T_sys + b outside the
    /// line window (the ON system temperature, T̄ = 0 there); t_on and t_ref are the numbers of ON and
    /// reference spectra with at least one unflagged channel times `integration_s`.
    pub expected_rms_k: f64,
    /// Only for 0° < l < 90°, a threshold crossing inside the line window and covered data, and an edge
    /// fit around it.
    pub tangent: Option<Tangent>,
    /// Why `tangent` is `None`, one sentence; `None` when there is a tangent.
    pub tangent_note: Option<String>,
}

/// The terminal velocity from the edge fit, and the threshold crossing that anchored its window.
/// Fields added with the edge fit are 0 in older files, whose `v_max_kms` is the threshold crossing.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tangent {
    /// Terminal velocity v_t from the edge fit ([`edge_fit`], km/s).
    pub v_max_kms: f64,
    /// Largest velocity where the smoothed T_B exceeds the threshold, interpolated at the crossing (km/s);
    /// kept for comparison.
    #[serde(default)]
    pub threshold_v_kms: f64,
    /// Boxcar width applied to T_B for the threshold crossing (km/s).
    pub smoothing_kms: f64,
    /// Rms of the smoothed T_B outside the line window (K).
    pub rms_k: f64,
    /// max(3·rms_k, 1 K) on the T_B scale.
    pub threshold_k: f64,
    /// Velocities the edge fit used (km/s).
    #[serde(default)]
    pub fit_window_kms: (f64, f64),
    /// a_i of the widths 6.3, 12.3 and 25.9 km/s (K).
    #[serde(default)]
    pub fit_amplitudes_k: [f64; 3],
    /// Rms of T_B less the fitted edge inside the fit window (K).
    #[serde(default)]
    pub fit_rms_k: f64,
    /// R = R0·sin l (kpc).
    pub r_kpc: f64,
    /// V = v_t + V0·sin l (km/s).
    pub v_kms: f64,
}

/// Processing failure with a message for display.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessError(pub String);

impl std::fmt::Display for ProcessError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for ProcessError {}

fn fail<T>(message: impl Into<String>) -> Result<T, ProcessError> {
    Err(ProcessError(message.into()))
}

impl Recording<'_> {
    fn len(&self) -> usize {
        self.lsr_kms.len()
    }

    fn spectrum(&self, i: usize) -> &[f32] {
        &self.spectra[i * self.channels..(i + 1) * self.channels]
    }

    fn channel_width_hz(&self) -> f64 {
        self.sample_rate_hz / self.channels as f64
    }

    /// Topocentric radio velocity of the (fractional) channel k (km/s).
    fn velocity(&self, k: f64) -> f64 {
        let nu = self.center_hz + (k - (self.channels / 2) as f64) * self.channel_width_hz();
        C_KMS * (self.rest_hz - nu) / self.rest_hz
    }

    /// Fractional channel at topocentric velocity v; inverse of `velocity`.
    fn channel(&self, v_kms: f64) -> f64 {
        let nu = self.rest_hz * (1.0 - v_kms / C_KMS);
        (nu - self.center_hz) / self.channel_width_hz() + (self.channels / 2) as f64
    }

    fn recorded_flag(&self, i: usize, k: usize) -> bool {
        let bytes = self.channels.div_ceil(8);
        self.flags.is_some_and(|f| flag_at(&f[i * bytes..(i + 1) * bytes], k))
    }

    fn check(&self, what: &str) -> Result<(), ProcessError> {
        let (n, ch) = (self.len(), self.channels);
        if ch < 2 {
            return fail(format!("The {what} recording needs at least two channels."));
        }
        if self.spectra.len() != n * ch {
            return fail(format!(
                "The {what} recording holds {} values; {n} spectra of {ch} channels need {}.",
                self.spectra.len(),
                n * ch
            ));
        }
        if let Some(f) = self.flags
            && f.len() != n * ch.div_ceil(8)
        {
            return fail(format!("The {what} recording has {} flag bytes; it needs {}.", f.len(), n * ch.div_ceil(8)));
        }
        let positive = [self.center_hz, self.sample_rate_hz, self.rest_hz].iter().all(|v| v.is_finite() && *v > 0.0);
        if !positive || !self.lsr_kms.iter().all(|v| v.is_finite()) {
            return fail(format!(
                "The {what} recording needs positive frequencies and a finite LSR correction for every spectrum."
            ));
        }
        Ok(())
    }

    /// The reference, hot and cold recordings must share the ON frequency axis.
    fn check_matches(&self, on: &Recording, what: &str) -> Result<(), ProcessError> {
        if self.channels != on.channels {
            return fail(format!(
                "The {what} recording has {} channels and the ON recording {}; record both with the same channel count.",
                self.channels, on.channels
            ));
        }
        let same = |a: f64, b: f64| (a - b).abs() <= 1e-3;
        if !same(self.center_hz, on.center_hz) {
            return fail(format!(
                "The {what} recording has center frequency {:.6} MHz and the ON recording {:.6} MHz; record both at the same center frequency.",
                self.center_hz / 1e6,
                on.center_hz / 1e6
            ));
        }
        if !same(self.sample_rate_hz, on.sample_rate_hz) || !same(self.rest_hz, on.rest_hz) {
            return fail(format!(
                "The {what} recording has a different sample rate or rest frequency from the ON recording."
            ));
        }
        Ok(())
    }
}

impl Params {
    fn check(&self) -> Result<(), ProcessError> {
        let positive = |v: f64| v.is_finite() && v > 0.0;
        if !positive(self.mask_k) || self.mask_window == 0 {
            return fail("The flagging threshold and window must be greater than zero.");
        }
        if self.mask_window.is_multiple_of(2) {
            return fail("The mask window must be an odd number of spectra.");
        }
        if self.baseline_degree > 3 {
            return fail("The baseline degree must be 0 to 3.");
        }
        check_eta(self.eta)?;
        if !(self.tangent_smoothing_kms.is_finite() && self.tangent_smoothing_kms >= 0.0) {
            return fail("The tangent smoothing width must be zero or more km/s.");
        }
        if !positive(self.integration_s) {
            return fail("The integration time must be greater than zero.");
        }
        if ![self.galactic_l_deg, self.r0_kpc, self.v0_kms].iter().all(|v| v.is_finite()) {
            return fail("Galactic longitude, R0 and V0 must be finite.");
        }
        if let Some((lo, hi)) = self.line_window_kms
            && !(lo.is_finite() && hi.is_finite() && lo < hi)
        {
            return fail("The line window must have its lower edge below its upper edge.");
        }
        Ok(())
    }
}

/// The main-beam efficiency must lie in (0, 1].
pub fn check_eta(eta: f64) -> Result<(), ProcessError> {
    if eta.is_finite() && eta > 0.0 && eta <= 1.0 {
        Ok(())
    } else {
        fail("The beam efficiency η must be greater than 0 and at most 1.")
    }
}

fn check_profile(profile: &Profile, what: &str) -> Result<(), ProcessError> {
    let ok = profile.v0_kms.is_finite()
        && profile.dv_kms.is_finite()
        && profile.dv_kms != 0.0
        && profile.values.iter().all(|v| v.is_finite());
    if ok { Ok(()) } else { fail(format!("The {what} profile has non-finite values or a zero step.")) }
}

fn median(values: &mut [f64]) -> f64 {
    let (n, mid) = (values.len(), values.len() / 2);
    let (lower, upper, _) = values.select_nth_unstable_by(mid, f64::total_cmp);
    if n % 2 == 1 { *upper } else { (lower.iter().copied().fold(f64::NEG_INFINITY, f64::max) + *upper) / 2.0 }
}

/// Running median and robust scale max(1.4826·MAD, 1e-6·|median|) over the finite values in
/// i − W/2 ..= i + W/2, shortened at the ends of the series; (0, 0) where there are none (the point
/// itself is then not finite).
fn running_median_scale(series: &[f64], window: usize) -> Vec<(f64, f64)> {
    let half = window / 2;
    let mut buffer = Vec::with_capacity(2 * half + 1);
    (0..series.len())
        .map(|i| {
            buffer.clear();
            let around = &series[i.saturating_sub(half)..(i + half + 1).min(series.len())];
            buffer.extend(around.iter().copied().filter(|x| x.is_finite()));
            if buffer.is_empty() {
                return (0.0, 0.0);
            }
            let m = median(&mut buffer);
            buffer.iter_mut().for_each(|x| *x = (*x - m).abs());
            (m, (MAD_SCALE * median(&mut buffer)).max(SCALE_FLOOR * m.abs()))
        })
        .collect()
}

/// Flags the points of a time series farther than k·1.4826·MAD from the running median (window W
/// centered, shortened at the ends), and points that are not finite.
pub fn running_mad_mask(series: &[f64], window: usize, k: f64) -> Vec<bool> {
    series
        .iter()
        .zip(running_median_scale(series, window))
        .map(|(x, (m, s))| !x.is_finite() || (x - m).abs() > k * s)
        .collect()
}

/// Checks a selection of `n` spectra: at least one range, each non-empty and inside the recording,
/// and no spectrum in two ranges.
pub fn check_ranges(ranges: &[Range<usize>], n: usize, what: &str) -> Result<(), ProcessError> {
    if ranges.is_empty() {
        return fail(format!("The {what} selection is empty."));
    }
    if let Some(r) = ranges.iter().find(|r| r.start >= r.end) {
        return fail(format!("The {what} selection has an empty range {}..{}.", r.start, r.end));
    }
    if let Some(r) = ranges.iter().find(|r| r.end > n) {
        return fail(format!("The {what} selection {}..{} is outside the recording ({n} spectra).", r.start, r.end));
    }
    let mut sorted: Vec<&Range<usize>> = ranges.iter().collect();
    sorted.sort_by_key(|r| r.start);
    if let Some(pair) = sorted.windows(2).find(|pair| pair[1].start < pair[0].end) {
        return fail(format!(
            "The {what} selection ranges {}..{} and {}..{} overlap; select each spectrum once.",
            pair[0].start, pair[0].end, pair[1].start, pair[1].end
        ));
    }
    Ok(())
}

/// Selected spectra of a recording and their flags, `index.len() × channels`.
struct Selection {
    index: Vec<usize>,
    flagged: Vec<bool>,
}

impl Selection {
    /// Spectra with at least one unflagged channel.
    fn usable(&self, channels: usize) -> usize {
        self.flagged.chunks(channels).filter(|s| s.iter().any(|f| !f)).count()
    }
}

/// Flags = recorded flags ∪ non-finite values ∪ per-channel outliers in time ∪ whole spectra whose
/// band power (channel sum, flagged samples replaced by their running median) is an outlier. Each
/// range is flagged on its own, so a switch between ranges is not taken for interference.
fn select(rec: &Recording, ranges: &[Range<usize>], params: &Params, what: &str) -> Result<Selection, ProcessError> {
    let ch = rec.channels;
    check_ranges(ranges, rec.len(), what)?;
    let index: Vec<usize> = ranges.iter().flat_map(Clone::clone).collect();
    let mut flagged = vec![false; index.len() * ch];
    let mut first = 0;
    for range in ranges {
        let mut band = vec![0.0; range.len()];
        for k in 0..ch {
            let series: Vec<f64> = range.clone().map(|i| f64::from(rec.spectra[i * ch + k])).collect();
            for (s, (&x, (m, scale))) in
                series.iter().zip(running_median_scale(&series, params.mask_window)).enumerate()
            {
                let bad =
                    rec.recorded_flag(range.start + s, k) || !x.is_finite() || (x - m).abs() > params.mask_k * scale;
                flagged[(first + s) * ch + k] = bad;
                band[s] += if bad { m } else { x };
            }
        }
        for (s, out) in running_mad_mask(&band, params.mask_window, params.mask_k).into_iter().enumerate() {
            if out {
                flagged[(first + s) * ch..(first + s + 1) * ch].fill(true);
            }
        }
        first += range.len();
    }
    Ok(Selection { index, flagged })
}

/// Per-channel mean over the spectra `index`, skipping samples for which `skip(s, k, x)` holds, and
/// the number averaged; 0 where none.
fn channel_mean(rec: &Recording, index: &[usize], skip: impl Fn(usize, usize, f64) -> bool) -> (Vec<f64>, Vec<usize>) {
    let (mut sum, mut count) = (vec![0.0; rec.channels], vec![0usize; rec.channels]);
    for (s, &i) in index.iter().enumerate() {
        for (k, &x) in rec.spectrum(i).iter().enumerate() {
            let x = f64::from(x);
            if !skip(s, k, x) {
                sum[k] += x;
                count[k] += 1;
            }
        }
    }
    let mean = sum.iter().zip(&count).map(|(s, &c)| if c > 0 { s / c as f64 } else { 0.0 }).collect();
    (mean, count)
}

/// Weighted least-squares polynomial c0 + c1·x + … + c_d·x^d minimizing Σ w·(y − p(x))²; points of
/// zero weight are ignored. Solves the normal equations, so x should lie in about [−1, 1]. Empty when
/// the system is singular (fewer than d + 1 distinct weighted points).
pub fn polyfit(x: &[f64], y: &[f64], w: &[f64], degree: usize) -> Vec<f64> {
    let m = degree + 1;
    // Augmented normal equations [VᵀWV | VᵀWy].
    let mut a = vec![vec![0.0; m + 1]; m];
    for ((&x, &y), &w) in x.iter().zip(y).zip(w).filter(|(_, w)| **w != 0.0) {
        let powers: Vec<f64> = std::iter::successors(Some(1.0), |p| Some(p * x)).take(m).collect();
        for r in 0..m {
            for c in 0..m {
                a[r][c] += w * powers[r] * powers[c];
            }
            a[r][m] += w * powers[r] * y;
        }
    }
    solve(a).unwrap_or_default()
}

/// Solves the augmented system [A | b] (m rows of m + 1 values) by Gaussian elimination with partial
/// pivoting; `None` when it is singular (a pivot at most 1e-12 of A's first diagonal element).
fn solve(mut a: Vec<Vec<f64>>) -> Option<Vec<f64>> {
    let m = a.len();
    let norm = a[0][0].abs();
    for col in 0..m {
        let pivot = (col..m).max_by(|&i, &j| a[i][col].abs().total_cmp(&a[j][col].abs())).unwrap_or(col);
        let size = a[pivot][col].abs();
        if size.is_nan() || size <= 1e-12 * norm {
            return None;
        }
        a.swap(col, pivot);
        let pivot_row = a[col].clone();
        for row in &mut a[col + 1..] {
            let factor = row[col] / pivot_row[col];
            row.iter_mut().zip(&pivot_row).skip(col).for_each(|(x, p)| *x -= factor * p);
        }
    }
    let mut x = vec![0.0; m];
    for r in (0..m).rev() {
        let known: f64 = (r + 1..m).map(|c| a[r][c] * x[c]).sum();
        x[r] = (a[r][m] - known) / a[r][r];
    }
    Some(x)
}

fn polyval(coefficients: &[f64], x: f64) -> f64 {
    coefficients.iter().rev().fold(0.0, |acc, c| acc * x + c)
}

/// Moves one spectrum's per-channel values to the LSR grid v_j = v0 + j·dv, j < n, by linear
/// interpolation between the two nearest channels at v_topo = v_j − Δv_LSR. A point is `None` outside
/// the band or when a channel it needs is `None` (flagged).
pub fn regrid(
    rec: &Recording,
    values: &[Option<f64>],
    lsr_kms: f64,
    v0_kms: f64,
    dv_kms: f64,
    n: usize,
) -> Vec<Option<f64>> {
    (0..n)
        .map(|j| {
            let x = rec.channel(v0_kms + j as f64 * dv_kms - lsr_kms);
            let (k, f) = if (x - x.round()).abs() < SNAP { (x.round(), 0.0) } else { (x.floor(), x - x.floor()) };
            if !(0.0..values.len() as f64).contains(&k) {
                return None;
            }
            let k = k as usize;
            if f == 0.0 { values[k] } else { Some((1.0 - f) * values[k]? + f * (*values.get(k + 1)?)?) }
        })
        .collect()
}

/// Receiver and system temperature from the hot-load and cold-sky mean powers (Rayleigh-Jeans):
/// Y = P_hot/P_cold, T_rx = (T_hot − Y·T_cold)/(Y − 1), T_sys = T_rx + T_cold. Returns (T_rx, T_sys).
pub fn y_factor(p_hot: f64, p_cold: f64, t_hot_k: f64, t_cold_k: f64) -> Result<(f64, f64), ProcessError> {
    let y = p_hot / p_cold;
    let t_rx = (t_hot_k - y * t_cold_k) / (y - 1.0);
    if !(y.is_finite() && y > 1.0 && t_rx.is_finite() && t_rx > 0.0) {
        return fail(format!(
            "The Y factor ({y:.4}) gives no positive receiver temperature; the hot load must give more power than the cold sky."
        ));
    }
    Ok((t_rx, t_rx + t_cold_k))
}

/// Points on each side of the centre that [`boxcar`] averages.
fn boxcar_half(dv_kms: f64, width_kms: f64) -> usize {
    (width_kms / 2.0 / dv_kms.abs() + SNAP).floor() as usize
}

/// The velocity span [`boxcar`] actually averages, (2·⌊w/(2·dv)⌋ + 1)·dv: one step when `width_kms` is
/// below one step.
pub fn boxcar_span_kms(dv_kms: f64, width_kms: f64) -> f64 {
    (2 * boxcar_half(dv_kms, width_kms) + 1) as f64 * dv_kms.abs()
}

/// Boxcar average on a uniform grid of step `dv_kms`: each covered point (`coverage` > 0) becomes the
/// mean of the covered points within ±`width_kms`/2 of it; uncovered points stay gaps (0). A width
/// below one step leaves the values as they are.
pub fn boxcar(values: &[f64], coverage: &[f64], dv_kms: f64, width_kms: f64) -> Vec<f64> {
    let half = boxcar_half(dv_kms, width_kms);
    let n = values.len().min(coverage.len());
    (0..n)
        .map(|j| {
            if coverage[j] <= 0.0 {
                return 0.0;
            }
            let near = (j.saturating_sub(half)..(j + half + 1).min(n)).filter(|&k| coverage[k] > 0.0);
            let (sum, count) = near.fold((0.0, 0.0), |(sum, count), k| (sum + values[k], count + 1.0));
            sum / count
        })
        .collect()
}

/// Why [`tangent_velocity`] found no threshold crossing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NoCrossing {
    /// No point inside the window exceeds the threshold.
    BelowThreshold,
    /// The profile is still above the threshold at the last point inside the window.
    WindowEdge,
    /// The profile is still above the threshold at the last point of the data.
    DataEdge,
}

impl NoCrossing {
    fn note(self, threshold_k: f64) -> String {
        match self {
            Self::BelowThreshold => format!(
                "No tangent velocity: the smoothed T_B stays below the threshold of {threshold_k:.2} K inside the line window."
            ),
            Self::WindowEdge => format!(
                "No tangent velocity: the smoothed T_B is still above the threshold of {threshold_k:.2} K at the upper edge of the line window; widen the line window."
            ),
            Self::DataEdge => format!(
                "No tangent velocity: the smoothed T_B is still above the threshold of {threshold_k:.2} K at the highest velocity with data, so the recorded band ends before the line does."
            ),
        }
    }
}

/// Largest velocity inside the window where T_B exceeds the threshold, linearly interpolated to the
/// crossing with the next point. `v_kms` is ascending.
pub fn tangent_velocity(
    v_kms: &[f64],
    t_b: &[f64],
    window_kms: (f64, f64),
    threshold_k: f64,
) -> Result<f64, NoCrossing> {
    let inside = |v: f64| (window_kms.0..=window_kms.1).contains(&v);
    let n = v_kms.len().min(t_b.len());
    let last = (0..n).rev().find(|&j| inside(v_kms[j]) && t_b[j] > threshold_k).ok_or(NoCrossing::BelowThreshold)?;
    let next = last + 1;
    if next >= n {
        return Err(NoCrossing::DataEdge);
    }
    if !inside(v_kms[next]) {
        return Err(NoCrossing::WindowEdge);
    }
    let f = (t_b[last] - threshold_k) / (t_b[last] - t_b[next]);
    Ok(v_kms[last] + f * (v_kms[next] - v_kms[last]))
}

/// erfc(x) by Abramowitz and Stegun 1964, eq. 7.1.26 (absolute error ≤ 1.5e-7).
fn erfc(x: f64) -> f64 {
    if x < 0.0 {
        return 2.0 - erfc(-x);
    }
    let t = 1.0 / (1.0 + 0.3275911 * x);
    t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * (-x * x).exp()
}

/// The fitted edge T(v) = Σ a_i·erfc((v − v_t)/Δv_i) of [`edge_fit`].
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeFit {
    pub v_t_kms: f64,
    /// a_i of the widths 6.3, 12.3 and 25.9 km/s (K).
    pub amplitudes_k: [f64; 3],
    /// √(residual sum of squares / points) (K).
    pub rms_k: f64,
    pub window_kms: (f64, f64),
}

/// Why [`edge_fit`] found no edge.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NoEdge {
    /// Fewer than 10 points in the window.
    TooFewPoints,
    /// Every amplitude of the best fit is 0.
    NoAmplitude,
    /// The best v_t lies within 1 km/s of a window end.
    WindowEdge,
}

impl NoEdge {
    fn note(self, (lo, hi): (f64, f64)) -> String {
        match self {
            Self::TooFewPoints => format!(
                "No tangent velocity: the edge fit window {lo:.1} to {hi:.1} km/s holds fewer than 10 points with data."
            ),
            Self::NoAmplitude => format!(
                "No tangent velocity: the edge fit finds no emission edge in its window {lo:.1} to {hi:.1} km/s (every amplitude is 0)."
            ),
            Self::WindowEdge => format!(
                "No tangent velocity: the edge fit ended at the edge of its window {lo:.1} to {hi:.1} km/s, so the profile has no clear edge there."
            ),
        }
    }
}

/// Fits T(v) = Σ a_i·erfc((v − v_t)/Δv_i), a_i ≥ 0, Δv_i = 6.3, 12.3 and 25.9 km/s, to the points with v
/// inside `window_kms` (McClure-Griffiths and Dickey 2007, Eq. 4, mirrored for the first quadrant, where
/// the edge is at positive velocity). v_t runs from the window's lower to its upper end in steps of
/// 0.05 km/s; for each, the amplitudes are the non-negative least-squares solution, and the v_t with the
/// smallest residual is kept (the first on ties).
pub fn edge_fit(v_kms: &[f64], t_b: &[f64], window_kms: (f64, f64)) -> Result<EdgeFit, NoEdge> {
    let (lo, hi) = window_kms;
    let points: Vec<(f64, f64)> =
        v_kms.iter().zip(t_b).filter(|(v, _)| (lo..=hi).contains(*v)).map(|(v, t)| (*v, *t)).collect();
    if points.len() < EDGE_MIN_POINTS {
        return Err(NoEdge::TooFewPoints);
    }
    let tt: f64 = points.iter().map(|(_, t)| t * t).sum();
    let steps = ((hi - lo) / EDGE_STEP_KMS + SNAP).floor() as usize;
    let mut best = (f64::INFINITY, lo, [0.0; 3]);
    for k in 0..=steps {
        let v_t = lo + k as f64 * EDGE_STEP_KMS;
        // Normal equations G·a = g of the three columns erfc((v − v_t)/Δv_i).
        let (mut gram, mut g) = ([[0.0; 3]; 3], [0.0; 3]);
        for &(v, t) in &points {
            let column = EDGE_WIDTHS_KMS.map(|w| erfc((v - v_t) / w));
            for i in 0..3 {
                g[i] += column[i] * t;
                for j in 0..3 {
                    gram[i][j] += column[i] * column[j];
                }
            }
        }
        let (residual, a) = nonnegative_least_squares(&gram, &g, tt);
        if residual < best.0 {
            best = (residual, v_t, a);
        }
    }
    let (residual, v_t, a) = best;
    if a.iter().all(|a| *a == 0.0) {
        return Err(NoEdge::NoAmplitude);
    }
    if v_t - lo < EDGE_END_KMS || hi - v_t < EDGE_END_KMS {
        return Err(NoEdge::WindowEdge);
    }
    Ok(EdgeFit { v_t_kms: v_t, amplitudes_k: a, rms_k: (residual.max(0.0) / points.len() as f64).sqrt(), window_kms })
}

/// Least squares with a ≥ 0 from the normal equations G·a = g and tᵀt: a = 0, or the solution of the
/// subset of columns (of the 7 non-empty ones) that is non-negative and leaves the smallest residual
/// tᵀt − 2·aᵀg + aᵀG·a. Singular subsets are skipped. Returns (residual, a).
fn nonnegative_least_squares(gram: &[[f64; 3]; 3], g: &[f64; 3], tt: f64) -> (f64, [f64; 3]) {
    let mut best = (tt, [0.0; 3]);
    for subset in 1..8 {
        let columns: Vec<usize> = (0..3).filter(|i| subset & (1 << i) != 0).collect();
        let system = columns.iter().map(|&i| columns.iter().map(|&j| gram[i][j]).chain([g[i]]).collect()).collect();
        let Some(x) = solve(system) else { continue };
        if x.iter().any(|x| *x < 0.0) {
            continue;
        }
        let mut a = [0.0; 3];
        columns.iter().zip(&x).for_each(|(&i, &x)| a[i] = x);
        let quadratic: f64 =
            (0..3).flat_map(|i| (0..3).map(move |j| (i, j))).map(|(i, j)| a[i] * gram[i][j] * a[j]).sum();
        let residual = tt - 2.0 * (0..3).map(|i| a[i] * g[i]).sum::<f64>() + quadratic;
        if residual < best.0 {
            best = (residual, a);
        }
    }
    best
}

/// The terminal velocity of a profile on ascending velocities `v_kms`: the threshold crossing of
/// `smoothed` ([`tangent_velocity`]) anchors the window [v_thr − 40, v_thr + 30] km/s of the edge fit
/// to `t_b` ([`edge_fit`]). Returns v_thr and the fit, or the note saying why there is none.
pub fn terminal_velocity(
    v_kms: &[f64],
    t_b: &[f64],
    smoothed: &[f64],
    line_window_kms: (f64, f64),
    threshold_k: f64,
) -> Result<(f64, EdgeFit), String> {
    let v_thr =
        tangent_velocity(v_kms, smoothed, line_window_kms, threshold_k).map_err(|miss| miss.note(threshold_k))?;
    let window = (v_thr - EDGE_FIT_BELOW_KMS, v_thr + EDGE_FIT_ABOVE_KMS);
    let fit = edge_fit(v_kms, t_b, window).map_err(|miss| miss.note(window))?;
    Ok((v_thr, fit))
}

/// The expected T_B = `model_k`/η at the grid points of `out` that hold data and lie on the model's
/// grid (`None` at gaps and past the pack's velocity range), and the rms of T_B − model/η over those
/// inside the line window (`None` if there are none): how far the profile departs from the pack's.
pub fn model_residual(out: &Processed, model_k: &Profile, eta: f64) -> (Vec<Option<f64>>, Option<f64>) {
    let (lo, hi) = out.line_window_kms;
    let velocity = &out.velocity;
    let model: Vec<Option<f64>> = (0..velocity.values.len())
        .map(|j| if velocity.values[j] > 0.0 { model_k.get(velocity.velocity(j)).map(|m| m / eta) } else { None })
        .collect();
    let squares: Vec<f64> = (0..model.len())
        .filter(|&j| (lo..=hi).contains(&velocity.velocity(j)))
        .filter_map(|j| model[j].map(|m| (out.t_b[j] - m).powi(2)))
        .collect();
    let rms = (!squares.is_empty()).then(|| (squares.iter().sum::<f64>() / squares.len() as f64).sqrt());
    (model, rms)
}

/// Where T_B = profile/η exceeds 0.5 K, widened by 10 km/s on each side; `None` where it never does.
pub fn line_window(profile: &Profile, eta: f64) -> Option<(f64, f64)> {
    let (lo, hi) = (0..profile.values.len())
        .filter(|&j| profile.values[j] / eta > LINE_LEVEL_K)
        .map(|j| profile.velocity(j))
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), v| (lo.min(v), hi.max(v)));
    (lo <= hi).then_some((lo - LINE_MARGIN_KMS, hi + LINE_MARGIN_KMS))
}

/// Per-channel flagged mean power of a hot or cold recording; `None` for channels flagged in every
/// spectrum or inside the line window (at the recording's mean Δv_LSR).
fn load_power(
    on: &Recording,
    (rec, ranges): &(Recording, Vec<Range<usize>>),
    params: &Params,
    window: (f64, f64),
    what: &str,
) -> Result<Vec<Option<f64>>, ProcessError> {
    rec.check(what)?;
    rec.check_matches(on, what)?;
    let sel = select(rec, ranges, params, what)?;
    let (mean, count) = channel_mean(rec, &sel.index, |s, k, _| sel.flagged[s * rec.channels + k]);
    let lsr = sel.index.iter().map(|&i| rec.lsr_kms[i]).sum::<f64>() / sel.index.len() as f64;
    let inside = |k: usize| (window.0..=window.1).contains(&(rec.velocity(k as f64) + lsr));
    Ok((0..rec.channels).map(|k| (count[k] > 0 && !inside(k)).then_some(mean[k])).collect())
}

/// Runs the pipeline: flags, r = P_on/P̄_ref per ON spectrum, a = r and b = r·T_ref regridded to the
/// LSR grid and averaged, baseline projection, calibration, T_A = P(a)·T_sys + P(b), T_B = T_A/η,
/// rms and tangent velocity.
pub fn process(
    on: &Recording,
    on_ranges: &[Range<usize>],
    reference: &Reference,
    calibration: &Calibration,
    params: &Params,
) -> Result<Processed, ProcessError> {
    params.check()?;
    on.check("ON")?;
    let (ref_rec, ref_ranges, line_k) = match reference {
        Reference::Sky { rec, ranges, line_k } => (rec, ranges, line_k.as_ref()),
        Reference::Load { rec, ranges, .. } => (rec, ranges, None),
        Reference::SameRecording { ranges, line_k } => (on, ranges, line_k.as_ref()),
    };
    ref_rec.check("reference")?;
    ref_rec.check_matches(on, "reference")?;
    let model = match calibration {
        Calibration::FitReference { model_k } => Some(model_k),
        _ => None,
    };
    if let Some(p) = line_k {
        check_profile(p, "reference line")?;
    }
    if let Some(p) = model {
        check_profile(p, "model")?;
    }
    let ch = on.channels;

    let on_sel = select(on, on_ranges, params, "ON")?;
    let ref_sel = select(ref_rec, ref_ranges, params, "reference")?;
    if on_sel.usable(ch) == 0 {
        return fail("Insufficient data: every channel of the ON selection is flagged.");
    }
    if ref_sel.usable(ch) == 0 {
        return fail("Insufficient data: every channel of the reference selection is flagged.");
    }
    let (raw_mean, _) = channel_mean(on, &on_sel.index, |_, _, x| !x.is_finite());
    let (flagged_mean, _) = channel_mean(on, &on_sel.index, |s, k, _| on_sel.flagged[s * ch + k]);
    let (ref_mean, ref_count) = channel_mean(ref_rec, &ref_sel.index, |s, k, _| ref_sel.flagged[s * ch + k]);

    // T̄_ref(ν): the reference line moved to frequency with each reference spectrum's Δv_LSR and
    // averaged over the same samples as P̄_ref, so that P̄_ref = G·(T_sys + T̄_ref).
    let t_ref: Vec<f64> = (0..ch)
        .map(|k| match line_k {
            Some(p) if ref_count[k] > 0 => {
                let v = ref_rec.velocity(k as f64);
                let sum: f64 = (ref_sel.index.iter().enumerate())
                    .filter(|(s, _)| !ref_sel.flagged[s * ch + k])
                    .map(|(_, &i)| p.at(v + ref_rec.lsr_kms[i]))
                    .sum();
                sum / ref_count[k] as f64
            }
            _ => 0.0,
        })
        .collect();

    let window = match params.line_window_kms {
        Some(w) => w,
        None => model.or(line_k).and_then(|p| line_window(p, params.eta)).ok_or_else(|| {
            ProcessError(
                "Enter a line window: there is no model profile with T_B above 0.5 K to derive it from.".into(),
            )
        })?,
    };

    // LSR grid: step c·Δν/ν0, aligned with the channels of the first ON spectrum, over the velocity
    // range every selected ON spectrum covers.
    let dv = C_KMS * on.channel_width_hz() / on.rest_hz;
    let lsr: Vec<f64> = on_sel.index.iter().map(|&i| on.lsr_kms[i]).collect();
    let (lsr_lo, lsr_hi) = lsr.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), &v| (lo.min(v), hi.max(v)));
    let (bottom, top) = (on.velocity((ch - 1) as f64), on.velocity(0.0));
    let anchor = bottom + lsr[0];
    let v0 = anchor + ((lsr_hi - lsr[0]) / dv - SNAP).ceil() * dv;
    let points = ((top + lsr_lo - v0) / dv + SNAP).floor() + 1.0;
    if points.is_nan() || points < 2.0 {
        return fail(
            "The LSR corrections of the ON selection differ by more than the bandwidth; there is no common velocity range.",
        );
    }
    let n = points as usize;

    let (mut sum_a, mut sum_b, mut weight) = (vec![0.0; n], vec![0.0; n], vec![0.0; n]);
    for (s, &i) in on_sel.index.iter().enumerate() {
        let spectrum = on.spectrum(i);
        let r: Vec<Option<f64>> = (0..ch)
            .map(|k| {
                let usable = !on_sel.flagged[s * ch + k] && ref_count[k] > 0 && ref_mean[k] > 0.0;
                usable.then(|| f64::from(spectrum[k]) / ref_mean[k])
            })
            .collect();
        let rt: Vec<Option<f64>> = r.iter().zip(&t_ref).map(|(r, t)| r.map(|r| r * t)).collect();
        let (ga, gb) = (regrid(on, &r, on.lsr_kms[i], v0, dv, n), regrid(on, &rt, on.lsr_kms[i], v0, dv, n));
        for j in 0..n {
            if let (Some(a), Some(b)) = (ga[j], gb[j]) {
                sum_a[j] += a;
                sum_b[j] += b;
                weight[j] += 1.0;
            }
        }
    }
    let mean = |sum: &[f64]| -> Vec<f64> {
        sum.iter().zip(&weight).map(|(s, w)| if *w > 0.0 { s / w } else { 0.0 }).collect()
    };
    let (a, b) = (mean(&sum_a), mean(&sum_b));
    let velocity = Profile { v0_kms: v0, dv_kms: dv, values: weight };
    let v: Vec<f64> = (0..n).map(|j| velocity.velocity(j)).collect();
    let covered = |j: usize| velocity.values[j] > 0.0;
    let inside: Vec<bool> = v.iter().map(|v| (window.0..=window.1).contains(v)).collect();
    if !(0..n).any(|j| inside[j] && covered(j)) {
        return fail("Insufficient data: the line window holds no unflagged data in the common velocity range.");
    }

    // Baseline projection P: weighted polynomial fit outside the line window, x = v scaled to [−1, 1].
    let fit_w: Vec<f64> = (0..n).map(|j| if inside[j] { 0.0 } else { velocity.values[j] }).collect();
    let degree = usize::from(params.baseline_degree);
    if fit_w.iter().filter(|w| **w > 0.0).count() <= degree {
        return fail(format!(
            "Insufficient data: too few unflagged channels outside the line window for a baseline of degree {degree}."
        ));
    }
    let x: Vec<f64> = v.iter().map(|vj| 2.0 * (vj - v[0]) / (v[n - 1] - v[0]) - 1.0).collect();
    let (ca, cb) = (polyfit(&x, &a, &fit_w, degree), polyfit(&x, &b, &fit_w, degree));
    if ca.is_empty() || cb.is_empty() {
        return fail("The baseline fit is singular; widen the velocity range outside the line window.");
    }
    let fa: Vec<f64> = x.iter().map(|&x| polyval(&ca, x)).collect();
    let fb: Vec<f64> = x.iter().map(|&x| polyval(&cb, x)).collect();
    let weight_out: f64 = fit_w.iter().sum();
    let mean_out = |f: &dyn Fn(usize) -> f64| (0..n).map(|j| fit_w[j] * f(j)).sum::<f64>() / weight_out;

    let scale = |t_sys: f64| match reference {
        Reference::Load { t_sys_load_k: Some(t), .. } => *t,
        Reference::Load { t_sys_load_k: None, .. } => t_sys / mean_out(&|j| a[j]),
        _ => t_sys,
    };
    let (t_sys, t_rx) = match calibration {
        Calibration::Manual { t_sys_k } => (scale(*t_sys_k), None),
        Calibration::YFactor { hot, cold, t_hot_k, t_cold_k } => {
            let hot = load_power(on, hot, params, window, "hot load")?;
            let cold = load_power(on, cold, params, window, "cold sky")?;
            let pairs: Vec<(f64, f64)> = hot.iter().zip(&cold).filter_map(|(h, c)| Some(((*h)?, (*c)?))).collect();
            if pairs.is_empty() {
                return fail(
                    "Insufficient data: the hot and cold recordings share no unflagged channel outside the line window.",
                );
            }
            let (p_hot, p_cold) = pairs.iter().fold((0.0, 0.0), |(sh, sc), (h, c)| (sh + h, sc + c));
            let (t_rx, t_sys) = y_factor(p_hot, p_cold, *t_hot_k, *t_cold_k)?;
            (scale(t_sys), Some(t_rx))
        }
        Calibration::FitReference { model_k } => {
            let (num, den) = (0..n).filter(|&j| inside[j] && covered(j)).fold((0.0, 0.0), |(num, den), j| {
                let (pa, pb) = (a[j] - fa[j], b[j] - fb[j]);
                (num + pa * (model_k.at(v[j]) - pb), den + pa * pa)
            });
            (num / den, None)
        }
    };
    if !(t_sys.is_finite() && t_sys > 0.0) {
        return fail(format!("The calibration gives no positive system temperature ({t_sys:.3} K)."));
    }

    let baseline: Vec<f64> = (0..n).map(|j| t_sys * fa[j] + fb[j]).collect();
    let t_a: Vec<f64> = (0..n).map(|j| if covered(j) { a[j] * t_sys + b[j] - baseline[j] } else { 0.0 }).collect();
    let t_b: Vec<f64> = t_a.iter().map(|t| t / params.eta).collect();
    let outside: Vec<usize> = (0..n).filter(|&j| fit_w[j] > 0.0).collect();
    let rms_k = (outside.iter().map(|&j| t_b[j] * t_b[j]).sum::<f64>() / outside.len() as f64).sqrt();
    let dnu = on.channel_width_hz();
    let t_on = on_sel.usable(ch) as f64 * params.integration_s;
    let t_off = ref_sel.usable(ch) as f64 * params.integration_s;
    let t_total = mean_out(&|j| a[j] * t_sys + b[j]);
    let expected_rms_k = t_total * (1.0 / (dnu * t_on) + 1.0 / (dnu * t_off)).sqrt() / params.eta;
    let t_b_baseline = baseline.iter().map(|x| (x - t_total) / params.eta).collect();

    // Threshold crossing on T_B smoothed over `tangent_smoothing_kms`, its threshold from the smoothed
    // rms; the edge fit around it on the unsmoothed T_B gives v_t.
    let l = params.galactic_l_deg;
    let smoothing_kms = params.tangent_smoothing_kms;
    let smoothed = boxcar(&t_b, &velocity.values, dv, smoothing_kms);
    let smoothed_rms_k =
        (outside.iter().map(|&j| smoothed[j] * smoothed[j]).sum::<f64>() / outside.len() as f64).sqrt();
    let threshold_k = (3.0 * smoothed_rms_k).max(MIN_THRESHOLD_K);
    let (tangent, tangent_note) = if l > 0.0 && l < 90.0 {
        let points: Vec<usize> = (0..n).filter(|&j| covered(j)).collect();
        let column = |values: &[f64]| points.iter().map(|&j| values[j]).collect::<Vec<f64>>();
        match terminal_velocity(&column(&v), &column(&t_b), &column(&smoothed), window, threshold_k) {
            Ok((threshold_v_kms, fit)) => {
                let sin_l = l.to_radians().sin();
                let tangent = Tangent {
                    v_max_kms: fit.v_t_kms,
                    threshold_v_kms,
                    smoothing_kms,
                    rms_k: smoothed_rms_k,
                    threshold_k,
                    fit_window_kms: fit.window_kms,
                    fit_amplitudes_k: fit.amplitudes_k,
                    fit_rms_k: fit.rms_k,
                    r_kpc: params.r0_kpc * sin_l,
                    v_kms: fit.v_t_kms + params.v0_kms * sin_l,
                };
                (Some(tangent), None)
            }
            Err(note) => (None, Some(note)),
        }
    } else {
        (None, Some(format!("No tangent velocity: it is defined only for 0° < l < 90°, and the mean l is {l:.2}°.")))
    };

    Ok(Processed {
        raw_mean,
        flagged_mean,
        ref_mean,
        flagged_fraction: on_sel.flagged.iter().filter(|f| **f).count() as f64 / on_sel.flagged.len() as f64,
        velocity,
        a,
        b,
        a_baseline: fa,
        baseline,
        t_b_baseline,
        t_a,
        t_b,
        t_b_smoothed: smoothed,
        smoothing_span_kms: boxcar_span_kms(dv, smoothing_kms),
        t_sys_k: t_sys,
        t_rx_k: t_rx,
        line_window_kms: window,
        rms_k,
        expected_rms_k,
        tangent,
        tangent_note,
    })
}

#[cfg(test)]
#[path = "processing_tests.rs"]
mod tests;
