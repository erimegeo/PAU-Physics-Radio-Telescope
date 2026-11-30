//! Spectrum format, spectrum source interface and averaging.
//!
//! | Quantity | Formula | Tag |
//! |---|---|---|
//! | Channel width | Δν = sample rate / channel count | C |
//! | Channel frequency | ν_k = ν_center + (k − N/2)·Δν | C |
//! | Relative noise | σ/T = 1/√(Δν·t) | S21 (radiometer equation) |

use serde::{Deserialize, Serialize};

/// Unit of the spectrum values.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Unit {
    /// Uncalibrated power; the bandpass shape is not corrected.
    Raw,
    /// Antenna temperature, kelvin.
    Kelvin,
}

/// Where the spectrum comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind {
    Synthetic,
    Sdr,
    File,
}

/// Common format of the spectra a source produces. Does not change during an observation.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpectrumFormat {
    /// Center frequency of the band, Hz.
    pub center_frequency_hz: f64,
    /// Sample rate, Hz. Equal to the bandwidth for complex sampling.
    pub sample_rate_hz: f64,
    /// Number of channels in the spectrum.
    pub channels: u32,
    /// Integration time of a single spectrum, seconds.
    pub integration_s: f64,
    pub unit: Unit,
}

impl SpectrumFormat {
    /// Channel width Δν, Hz.
    pub fn channel_width_hz(&self) -> f64 {
        self.sample_rate_hz / f64::from(self.channels)
    }

    /// Center frequency of channel `k`, Hz. Channel N/2 is at the band center.
    pub fn channel_frequency_hz(&self, k: u32) -> f64 {
        self.center_frequency_hz + (f64::from(k) - f64::from(self.channels / 2)) * self.channel_width_hz()
    }

    /// Expected relative noise in the average of `spectra` spectra: 1/√(Δν·t).
    pub fn relative_noise(&self, spectra: u64) -> f64 {
        1.0 / (self.channel_width_hz() * self.integration_s * spectra as f64).sqrt()
    }

    /// Size of one spectrum in the file, bytes (32 bits per channel).
    pub fn bytes_per_spectrum(&self) -> u64 {
        u64::from(self.channels) * 4
    }
}

/// Common interface of anything that produces averaged spectra.
///
/// The first implementation is the synthetic source. When a real SDR arrives it implements the same
/// interface and the observation screen uses it without changes.
pub trait SpectrumSource: Send {
    fn kind(&self) -> SourceKind;

    fn format(&self) -> SpectrumFormat;

    /// A single spectrum averaged over one integration time; its length is `format().channels`.
    /// A real device waits for the integration time in this call; the synthetic source returns at once.
    fn next_spectrum(&mut self) -> Result<Vec<f32>, String>;
}

/// Channel-by-channel average of spectra. The sum is kept in double precision.
#[derive(Debug, Clone)]
pub struct RunningMean {
    sum: Vec<f64>,
    count: u64,
}

impl RunningMean {
    pub fn new(channels: usize) -> Self {
        Self { sum: vec![0.0; channels], count: 0 }
    }

    /// A spectrum whose length differs from the channel count is a programming error.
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

    /// All zeros if no spectrum was added.
    pub fn mean(&self) -> Vec<f32> {
        if self.count == 0 {
            return vec![0.0; self.sum.len()];
        }
        let n = self.count as f64;
        self.sum.iter().map(|total| (total / n) as f32).collect()
    }
}

/// Maximum number of points in the preview drawn in lists.
pub const MAX_PREVIEW_POINTS: usize = 256;

/// Reduces the mean spectrum to at most `max_points` points by block averaging.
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
