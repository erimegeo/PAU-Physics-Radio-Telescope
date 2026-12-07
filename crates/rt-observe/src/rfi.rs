//! Interference tracker: bursts and steady lines, on the recording's own clock.
//!
//! All windows are measured in recording time (the `t_s` passed to `push`), never wall-clock time,
//! so accelerated synthetic runs and tests behave like a real-time recording.
//!
//! * Burst: the band power deviates, in either direction, from the median of the preceding 60 s by
//!   more than 5σ̂, with σ̂ = 1.4826 × MAD the normalized MAD. A raw 5 MAD is only about 3.37σ for
//!   Gaussian noise, which would give about 0.075 % false bursts per spectrum (one every two
//!   minutes at 0.1 s integration). The band-power rule needs at least [`MIN_SAMPLES`] spectra in
//!   the window; the MAD has a floor of 1e-6 of the median so a noiseless history does not turn
//!   rounding noise into bursts. More than 10 % of the channels flagged is also a burst, and that
//!   rule needs no history, so it applies from the first spectrum. Consecutive burst spectra
//!   count as one burst.
//! * Steady line: a channel flagged in at least half of the window, or whose mean over the window
//!   exceeds a running-median baseline (width [`BASELINE_WIDTH`] channels) by more than five times
//!   the expected radiometer noise of that mean, σ = baseline × 1/√(Δν·t) (S21), t being the time
//!   spanned by the window, and is also narrow: it stands 5σ × √1.5 above the mean of its two
//!   shoulders d channels away (√1.5: the shoulders add their own noise), and neither shoulder
//!   keeps a quarter of its height above the baseline. d = [`LINE_SHOULDER_HZ`] in channels, at
//!   least [`LINE_SHOULDER_MIN_CHANNELS`]. The median alone cannot follow the HI line, so a height
//!   test by itself reports HI as interference.

use std::collections::{BTreeSet, VecDeque};

use rt_core::observation::RfiSummary;
use rt_core::spectrum::{Integration, SpectrumFormat, flag_at, flagged_count};

/// Length of the sliding window (s).
const WINDOW_S: f64 = 60.0;
/// Spectra needed in the window before band-power bursts are judged. With 10, the MAD was too
/// noisy for a 5σ test: 5.8 % of clean 30 s recordings started with a false burst (0.25-0.5 % at 30).
/// The 60 s window holds 60/t spectra, so this rule needs an integration of 2 s or less.
pub const MIN_SAMPLES: usize = 30;
/// Spectra needed before steady lines are scanned (integration of 6 s or less). Lower than
/// [`MIN_SAMPLES`] because the line tests use the expected radiometer noise, not a MAD.
pub const LINE_MIN_SAMPLES: usize = 10;
/// Burst threshold in normalized MADs (σ̂) of the band power.
const BURST_SIGMA: f64 = 5.0;
/// Converts a MAD to a standard deviation for Gaussian data.
const MAD_TO_SIGMA: f64 = 1.4826;
/// Flagged channel fraction above which a spectrum is a burst.
const BURST_FLAGGED_FRACTION: f64 = 0.10;
/// Width of the running-median baseline (channels, odd).
pub const BASELINE_WIDTH: usize = 33;
/// Steady-line threshold in expected radiometer sigmas of the window mean.
const LINE_SIGMA: f64 = 5.0;
/// Shoulder distance of the narrowness test (Hz). A carrier is one or two channels wide (rectangular
/// window leakage three channels out is under 5 % of its peak); HI is 5 kHz (coldest) to 150 kHz wide.
pub const LINE_SHOULDER_HZ: f64 = 2_000.0;
/// Least shoulder distance (channels), so that window leakage around a carrier is tolerated.
pub const LINE_SHOULDER_MIN_CHANNELS: usize = 3;
/// Share of its height above the baseline that a steady line may keep at either shoulder.
const LINE_SHOULDER_FRACTION: f64 = 0.25;
/// Minimum recording time between two steady-line scans (s).
const SCAN_INTERVAL_S: f64 = 1.0;

/// Per-spectrum figures for the row log.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RowStats {
    /// Mean channel power of the spectrum.
    pub band_power: f64,
    /// Number of flagged channels.
    pub flagged: u32,
    pub burst: bool,
}

struct Entry {
    t_s: f64,
    band_power: f64,
    flags: Vec<u8>,
    mean: Vec<f32>,
}

pub struct RfiTracker {
    format: SpectrumFormat,
    window: VecDeque<Entry>,
    /// Per channel: flagged spectra in the window.
    flag_counts: Vec<u32>,
    /// Per channel: sum of the means in the window.
    mean_sums: Vec<f64>,
    /// Per channel: sum of the squared means in the window.
    square_sums: Vec<f64>,
    flagged_total: u64,
    spectra_total: u64,
    bursts: u32,
    in_burst: bool,
    last_burst_s: Option<f64>,
    lines: BTreeSet<u32>,
    next_scan_s: f64,
}

fn median(values: &mut [f64]) -> f64 {
    values.sort_unstable_by(f64::total_cmp);
    let n = values.len();
    if n % 2 == 1 { values[n / 2] } else { (values[n / 2 - 1] + values[n / 2]) / 2.0 }
}

impl RfiTracker {
    pub fn new(format: SpectrumFormat) -> Self {
        let channels = format.channels as usize;
        Self {
            format,
            window: VecDeque::new(),
            flag_counts: vec![0; channels],
            mean_sums: vec![0.0; channels],
            square_sums: vec![0.0; channels],
            flagged_total: 0,
            spectra_total: 0,
            bursts: 0,
            in_burst: false,
            last_burst_s: None,
            lines: BTreeSet::new(),
            next_scan_s: 0.0,
        }
    }

    /// Adds the integration recorded at `t_s` (s since the start of the recording).
    pub fn push(&mut self, integration: &Integration, t_s: f64) -> RowStats {
        let channels = self.format.channels as usize;
        let band_power =
            integration.mean.iter().map(|v| f64::from(*v)).sum::<f64>() / integration.mean.len().max(1) as f64;
        let flagged = flagged_count(&integration.flags, channels) as u32;

        // Judged against the history before this spectrum, so a burst does not shift its own baseline.
        let mut burst = f64::from(flagged) > BURST_FLAGGED_FRACTION * channels as f64;
        if self.window.len() >= MIN_SAMPLES {
            let mut powers: Vec<f64> = self.window.iter().map(|e| e.band_power).collect();
            let center = median(&mut powers);
            let mut deviations: Vec<f64> = powers.iter().map(|p| (p - center).abs()).collect();
            let mad = median(&mut deviations).max(1e-6 * center.abs()).max(f64::MIN_POSITIVE);
            burst |= (band_power - center).abs() > BURST_SIGMA * MAD_TO_SIGMA * mad;
        }
        if burst {
            if !self.in_burst {
                self.bursts += 1;
            }
            self.last_burst_s = Some(t_s);
        }
        self.in_burst = burst;

        self.flagged_total += u64::from(flagged);
        self.spectra_total += 1;
        for k in 0..channels {
            self.flag_counts[k] += u32::from(flag_at(&integration.flags, k));
            self.mean_sums[k] += f64::from(integration.mean[k]);
            self.square_sums[k] += f64::from(integration.mean[k]).powi(2);
        }
        self.window.push_back(Entry {
            t_s,
            band_power,
            flags: integration.flags.clone(),
            mean: integration.mean.clone(),
        });
        while self.window.front().is_some_and(|e| e.t_s <= t_s - WINDOW_S) {
            if let Some(old) = self.window.pop_front() {
                for k in 0..channels {
                    self.flag_counts[k] -= u32::from(flag_at(&old.flags, k));
                    self.mean_sums[k] -= f64::from(old.mean[k]);
                    self.square_sums[k] -= f64::from(old.mean[k]).powi(2);
                }
            }
        }

        if t_s >= self.next_scan_s && self.window.len() >= LINE_MIN_SAMPLES {
            self.scan_lines();
            self.next_scan_s = t_s + SCAN_INTERVAL_S;
        }
        RowStats { band_power, flagged, burst }
    }

    fn scan_lines(&mut self) {
        let n = self.window.len();
        let channels = self.flag_counts.len();
        for (k, count) in self.flag_counts.iter().enumerate() {
            if 2 * *count as usize >= n {
                self.lines.insert(k as u32);
            }
        }

        let means: Vec<f64> = self.mean_sums.iter().map(|s| s / n as f64).collect();
        let relative_noise = self.format.relative_noise(1) / (n as f64).sqrt();
        let half = BASELINE_WIDTH / 2;
        let shoulder =
            ((LINE_SHOULDER_HZ / self.format.channel_width_hz()).ceil() as usize).max(LINE_SHOULDER_MIN_CHANNELS);
        let mut buffer = Vec::with_capacity(BASELINE_WIDTH);
        for k in 0..channels {
            buffer.clear();
            buffer.extend_from_slice(&means[k.saturating_sub(half)..(k + half + 1).min(channels)]);
            let baseline = median(&mut buffer);
            // Bursts raise a channel's scatter well above the radiometer noise for the whole window, and
            // its noise peaks then pass for narrow lines; judge against whichever is larger.
            let scatter = (self.square_sums[k] / n as f64 - means[k].powi(2)).max(0.0).sqrt() / (n as f64).sqrt();
            let sigma = (baseline.abs() * relative_noise).max(scatter);
            let height = means[k] - baseline;
            let (low, high) = (means[k.saturating_sub(shoulder)], means[(k + shoulder).min(channels - 1)]);
            // Height alone flags the HI line, which the median cannot follow; a line must also be narrow,
            // judged against its own height since bright HI drops by many σ within a few channels.
            if height > LINE_SIGMA * sigma
                && means[k] - (low + high) / 2.0 > LINE_SIGMA * sigma * 1.5f64.sqrt()
                && low.max(high) - baseline < LINE_SHOULDER_FRACTION * height
            {
                self.lines.insert(k as u32);
            }
        }
    }

    pub fn summary(&self) -> RfiSummary {
        let total = self.spectra_total * u64::from(self.format.channels);
        RfiSummary {
            flagged_fraction: if total == 0 { 0.0 } else { self.flagged_total as f64 / total as f64 },
            bursts: self.bursts,
            last_burst_s: self.last_burst_s,
            steady_lines_hz: self.lines.iter().map(|k| self.format.channel_frequency_hz(*k)).collect(),
        }
    }
}

#[cfg(test)]
#[path = "rfi_tests.rs"]
mod tests;
