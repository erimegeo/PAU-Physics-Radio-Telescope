//! Spectrum format, the spectrum source interface and channel averaging.
//!
//! | Quantity | Formula | Tag |
//! |---|---|---|
//! | Channel width | Δν = f_s / N | C |
//! | Channel frequency | ν_k = ν_c + (k − N/2)·Δν | C |
//! | Relative noise | σ_T/T = 1/√(Δν·t) | S21 (radiometer equation) |
//!
//! f_s is the complex sample rate, N the channel count, ν_c the band center and t the
//! integration time. The noise relation assumes Δν·t ≫ 1.

use serde::{Deserialize, Serialize};

/// Unit of the spectral values.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Unit {
    /// Uncalibrated power, bandpass not removed.
    Raw,
    /// Antenna temperature T_A (K).
    Kelvin,
}

/// Origin of the spectra.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind {
    Synthetic,
    Sdr,
    File,
}

/// Format shared by all spectra of a source; constant over an observation.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpectrumFormat {
    /// Band center frequency ν_c (Hz).
    pub center_frequency_hz: f64,
    /// Sample rate f_s (Hz); equal to the bandwidth for complex (IQ) sampling.
    pub sample_rate_hz: f64,
    /// Number of channels N.
    pub channels: u32,
    /// Integration time per spectrum t (s).
    pub integration_s: f64,
    pub unit: Unit,
}

impl SpectrumFormat {
    /// Channel width Δν = f_s / N (Hz).
    pub fn channel_width_hz(&self) -> f64 {
        self.sample_rate_hz / f64::from(self.channels)
    }

    /// Center frequency of channel k (Hz); channel N/2 lies at ν_c.
    pub fn channel_frequency_hz(&self, k: u32) -> f64 {
        self.center_frequency_hz + (f64::from(k) - f64::from(self.channels / 2)) * self.channel_width_hz()
    }

    /// Radiometer noise σ_T/T = 1/√(Δν·t·n) of the mean of n = `spectra` spectra (S21).
    pub fn relative_noise(&self, spectra: u64) -> f64 {
        1.0 / (self.channel_width_hz() * self.integration_s * spectra as f64).sqrt()
    }

    /// Size of one spectrum on disk (bytes), 4 bytes per channel.
    pub fn bytes_per_spectrum(&self) -> u64 {
        u64::from(self.channels) * 4
    }
}

/// Source of integrated spectra.
///
/// Implemented by the synthetic source; an SDR receiver is to implement the same trait.
pub trait SpectrumSource: Send {
    fn kind(&self) -> SourceKind;

    fn format(&self) -> SpectrumFormat;

    /// Next integration, accumulated over one integration time; mean and max hold have length
    /// `format().channels`. A hardware source blocks for the integration time; the synthetic source
    /// returns immediately.
    fn next_spectrum(&mut self) -> Result<Integration, String>;
}

/// One integration: the mean spectrum plus in-FFT interference statistics.
#[derive(Debug, Clone, PartialEq)]
pub struct Integration {
    /// Mean channel power over the integration.
    pub mean: Vec<f32>,
    /// Per-channel maximum over the blocks of the integration, same scale as `mean`.
    pub max_hold: Vec<f32>,
    /// Spectral-kurtosis flags, one bit per channel: channel k is byte k/8, bit k mod 8 (LSB first);
    /// length `channels.div_ceil(8)`.
    pub flags: Vec<u8>,
}

/// Packs per-channel flags into bytes (channel k → byte k/8, bit k mod 8).
pub fn pack_flags(flagged: &[bool]) -> Vec<u8> {
    let mut bytes = vec![0u8; flagged.len().div_ceil(8)];
    for (k, _) in flagged.iter().enumerate().filter(|(_, f)| **f) {
        bytes[k / 8] |= 1 << (k % 8);
    }
    bytes
}

/// Whether channel `k` is flagged; false beyond the end.
pub fn flag_at(flags: &[u8], k: usize) -> bool {
    flags.get(k / 8).is_some_and(|byte| byte >> (k % 8) & 1 == 1)
}

/// Number of flagged channels among the first `channels`.
pub fn flagged_count(flags: &[u8], channels: usize) -> usize {
    (0..channels).filter(|&k| flag_at(flags, k)).count()
}

/// Per-channel running mean of spectra, accumulated in double precision.
#[derive(Debug, Clone)]
pub struct RunningMean {
    sum: Vec<f64>,
    count: u64,
}

impl RunningMean {
    pub fn new(channels: usize) -> Self {
        Self { sum: vec![0.0; channels], count: 0 }
    }

    /// Adds one spectrum. Panics if its length differs from the channel count.
    pub fn add(&mut self, spectrum: &[f32]) {
        assert_eq!(spectrum.len(), self.sum.len(), "spectrum length must equal the channel count");
        for (total, value) in self.sum.iter_mut().zip(spectrum) {
            *total += f64::from(*value);
        }
        self.count += 1;
    }

    pub fn count(&self) -> u64 {
        self.count
    }

    /// Current mean; all zeros before the first spectrum.
    pub fn mean(&self) -> Vec<f32> {
        if self.count == 0 {
            return vec![0.0; self.sum.len()];
        }
        let n = self.count as f64;
        self.sum.iter().map(|total| (total / n) as f32).collect()
    }
}

/// Maximum number of points in a preview spectrum.
pub const MAX_PREVIEW_POINTS: usize = 256;

/// Block average of the spectrum to at most `max_points` points.
pub fn preview(mean: &[f32], max_points: usize) -> Vec<f32> {
    if mean.is_empty() || max_points == 0 {
        return Vec::new();
    }
    let block = mean.len().div_ceil(max_points);
    mean.chunks(block)
        .map(|chunk| (chunk.iter().map(|v| f64::from(*v)).sum::<f64>() / chunk.len() as f64) as f32)
        .collect()
}

#[cfg(test)]
#[path = "spectrum_tests.rs"]
mod tests;
