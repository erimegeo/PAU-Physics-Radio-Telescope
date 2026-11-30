//! Synthetic spectrum source: for exercising the whole flow without hardware.
//!
//! Model (channel k, frequency ν_k, in-band position x_k ∈ [−1, 1)):
//!
//! `P_k = G(x_k) · (Tsys + Σ A_i·exp(−4·ln2·(ν_k − ν_HI − δ_i)² / FWHM_i²)) · (1 + n_k/√(Δν·t))`
//!
//! `n_k` is standard normal; the noise term is the radiometer equation (S21).
//! `G` is the bandpass shape and is not corrected, so the values are in "raw" units.
//! The generated data is representative, not a measurement.

use serde::{Deserialize, Serialize};

use crate::constants::HI_REST_HZ;
use crate::spectrum::{SourceKind, SpectrumFormat, SpectrumSource, Unit};
use crate::validation::FieldError;

/// Below this value of `Δν·t` the noise is not well represented by a Gaussian distribution.
const MIN_TIME_BANDWIDTH: f64 = 100.0;

/// Maximum number of Gaussian components that can be defined.
pub const MAX_COMPONENTS: usize = 8;

/// A single Gaussian-shaped HI component.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HiComponent {
    /// Peak temperature, kelvin.
    pub amplitude_k: f64,
    /// Offset from the rest frequency, Hz. A positive value is a higher frequency (approaching gas).
    pub offset_hz: f64,
    /// Full width at half maximum, Hz.
    pub fwhm_hz: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyntheticParams {
    pub center_frequency_hz: f64,
    pub sample_rate_hz: f64,
    pub channels: u32,
    /// Integration time per spectrum, seconds.
    pub integration_s: f64,
    /// System noise temperature, kelvin.
    pub system_temperature_k: f64,
    pub components: Vec<HiComponent>,
    /// Seed of the random number generator. The same seed produces the same spectra.
    pub seed: u32,
}

impl Default for SyntheticParams {
    fn default() -> Self {
        Self {
            center_frequency_hz: 1_420_405_000.0,
            sample_rate_hz: 2_400_000.0,
            channels: 2048,
            integration_s: 1.0,
            system_temperature_k: 150.0,
            components: vec![
                HiComponent { amplitude_k: 30.0, offset_hz: 20_000.0, fwhm_hz: 110_000.0 },
                HiComponent { amplitude_k: 12.0, offset_hz: -230_000.0, fwhm_hz: 70_000.0 },
            ],
            seed: 1,
        }
    }
}

impl SyntheticParams {
    /// Returns one error per invalid field; field names start with `synthetic.`.
    pub fn validate(&self) -> Vec<FieldError> {
        let mut errors = Vec::new();

        if !(self.center_frequency_hz.is_finite() && self.center_frequency_hz > 0.0) {
            errors.push(FieldError::new("synthetic.centerFrequencyHz", "Center frequency must be greater than zero."));
        }

        let rate_ok = self.sample_rate_hz.is_finite() && (1e4..=1e8).contains(&self.sample_rate_hz);
        if !rate_ok {
            errors.push(FieldError::new("synthetic.sampleRateHz", "Sample rate must be between 10 kHz and 100 MHz."));
        }

        let channels_ok = (16..=16384).contains(&self.channels);
        if !channels_ok {
            errors.push(FieldError::new("synthetic.channels", "Channel count must be between 16 and 16384."));
        }

        if !(self.integration_s.is_finite() && (0.1..=600.0).contains(&self.integration_s)) {
            errors.push(FieldError::new(
                "synthetic.integrationS",
                "Integration per spectrum must be between 0.1 and 600 seconds.",
            ));
        } else if rate_ok && channels_ok {
            let time_bandwidth = self.sample_rate_hz / f64::from(self.channels) * self.integration_s;
            if time_bandwidth < MIN_TIME_BANDWIDTH {
                let shown = format!("{time_bandwidth:.1}");
                errors.push(FieldError::new(
                    "synthetic.integrationS",
                    format!(
                        "Integration is too short for this channel count: channel width × time must be at least 100 (currently {shown})."
                    ),
                ));
            }
        }

        if !(self.system_temperature_k.is_finite() && self.system_temperature_k > 0.0) {
            errors
                .push(FieldError::new("synthetic.systemTemperatureK", "System temperature must be greater than zero."));
        }

        if self.components.len() > MAX_COMPONENTS {
            errors.push(FieldError::new("synthetic.components", "At most 8 components can be defined."));
        } else if self.components.iter().any(|c| {
            !(c.amplitude_k.is_finite() && c.amplitude_k >= 0.0 && c.offset_hz.is_finite())
                || !(c.fwhm_hz.is_finite() && c.fwhm_hz > 0.0)
        }) {
            errors.push(FieldError::new(
                "synthetic.components",
                "Each component must have an amplitude of zero or more and a width greater than zero.",
            ));
        }

        errors
    }
}

/// Bandpass shape of the receiver. `x` is the position within the band: −1 lower edge, 0 center, 1 upper edge.
/// Slightly tilted and rippled in the middle, falls off quickly at the edges.
pub fn bandpass(x: f64) -> f64 {
    let ripple = 1.0 + 0.06 * x + 0.03 * (3.0 * std::f64::consts::PI * x).cos();
    ripple / (1.0 + (x.abs() / 0.9).powi(12))
}

/// xoshiro256++ generator (Blackman and Vigna, https://prng.di.unimi.it/). The seed is spread with splitmix64.
#[derive(Debug, Clone)]
struct Rng {
    state: [u64; 4],
    spare: Option<f64>,
}

impl Rng {
    fn new(seed: u32) -> Self {
        let mut mixer = u64::from(seed);
        let mut next = || {
            mixer = mixer.wrapping_add(0x9E37_79B9_7F4A_7C15);
            let mut z = mixer;
            z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
            z ^ (z >> 31)
        };
        Self { state: [next(), next(), next(), next()], spare: None }
    }

    fn next_u64(&mut self) -> u64 {
        let s = &mut self.state;
        let result = s[0].wrapping_add(s[3]).rotate_left(23).wrapping_add(s[0]);
        let t = s[1] << 17;
        s[2] ^= s[0];
        s[3] ^= s[1];
        s[1] ^= s[2];
        s[0] ^= s[3];
        s[2] ^= t;
        s[3] = s[3].rotate_left(45);
        result
    }

    /// Uniformly distributed number in (0, 1]; zero is never produced.
    fn uniform(&mut self) -> f64 {
        ((self.next_u64() >> 11) as f64 + 0.5) / (1u64 << 53) as f64
    }

    /// Standard normal number (Box-Muller).
    fn normal(&mut self) -> f64 {
        if let Some(value) = self.spare.take() {
            return value;
        }
        let radius = (-2.0 * self.uniform().ln()).sqrt();
        let angle = 2.0 * std::f64::consts::PI * self.uniform();
        self.spare = Some(radius * angle.sin());
        radius * angle.cos()
    }
}

#[derive(Debug, Clone)]
pub struct SyntheticSource {
    params: SyntheticParams,
    format: SpectrumFormat,
    expected: Vec<f64>,
    relative_sigma: f64,
    rng: Rng,
}

impl SyntheticSource {
    pub fn new(params: SyntheticParams) -> Result<Self, Vec<FieldError>> {
        let errors = params.validate();
        if !errors.is_empty() {
            return Err(errors);
        }

        let format = SpectrumFormat {
            center_frequency_hz: params.center_frequency_hz,
            sample_rate_hz: params.sample_rate_hz,
            channels: params.channels,
            integration_s: params.integration_s,
            unit: Unit::Raw,
        };
        let middle = f64::from(params.channels / 2);
        let half = f64::from(params.channels) / 2.0;
        let expected = (0..params.channels)
            .map(|k| {
                let x = (f64::from(k) - middle) / half;
                let sky = sky_temperature(&params.components, format.channel_frequency_hz(k));
                bandpass(x) * (params.system_temperature_k + sky)
            })
            .collect();

        Ok(Self { relative_sigma: format.relative_noise(1), rng: Rng::new(params.seed), params, format, expected })
    }

    pub fn params(&self) -> &SyntheticParams {
        &self.params
    }

    /// Noise-free spectrum: bandpass shape × (system temperature + sky temperature).
    pub fn expected(&self) -> &[f64] {
        &self.expected
    }

    /// Total temperature of the HI components at the given frequency, kelvin (excluding system temperature).
    pub fn sky_temperature_k(&self, frequency_hz: f64) -> f64 {
        sky_temperature(&self.params.components, frequency_hz)
    }
}

fn sky_temperature(components: &[HiComponent], frequency_hz: f64) -> f64 {
    components
        .iter()
        .map(|c| {
            let distance = (frequency_hz - HI_REST_HZ - c.offset_hz) / c.fwhm_hz;
            c.amplitude_k * (-4.0 * std::f64::consts::LN_2 * distance * distance).exp()
        })
        .sum()
}

impl SpectrumSource for SyntheticSource {
    fn kind(&self) -> SourceKind {
        SourceKind::Synthetic
    }

    fn format(&self) -> SpectrumFormat {
        self.format
    }

    fn next_spectrum(&mut self) -> Result<Vec<f32>, String> {
        let sigma = self.relative_sigma;
        let rng = &mut self.rng;
        Ok(self.expected.iter().map(|model| (model * (1.0 + sigma * rng.normal())) as f32).collect())
    }
}

#[cfg(test)]
#[path = "synthetic_tests.rs"]
mod tests;
