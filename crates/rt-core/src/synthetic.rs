//! Synthetic spectrum source used in place of an SDR.
//!
//! Model for channel k at frequency ν_k and normalized band position x_k ∈ [−1, 1):
//!
//! `P_k = G(x_k) · (T_sys + Σ A_i·exp(−4·ln2·(ν_k − ν_HI − δ_i)² / FWHM_i²)) · (1 + n_k/√(Δν·t))`
//!
//! Each HI component i is a Gaussian of peak A_i, offset δ_i and width FWHM_i; n_k ~ N(0, 1).
//! The noise term is the radiometer equation (S21). The bandpass G is not removed, so the
//! output is in raw units. The spectra are representative, not a measurement.

use serde::{Deserialize, Serialize};

use crate::constants::HI_REST_HZ;
use crate::spectrum::{Integration, SourceKind, SpectrumFormat, SpectrumSource, Unit};
use crate::validation::FieldError;

/// Lower limit on Δν·t; below it the radiometer noise is not well approximated as Gaussian.
const MIN_TIME_BANDWIDTH: f64 = 100.0;

/// Maximum number of Gaussian HI components.
pub const MAX_COMPONENTS: usize = 8;

/// Gaussian HI emission component.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HiComponent {
    /// Peak antenna temperature A (K).
    pub amplitude_k: f64,
    /// Offset from the HI rest frequency δ (Hz); positive values are blueshifted (approaching gas).
    pub offset_hz: f64,
    /// Full width at half maximum (Hz).
    pub fwhm_hz: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyntheticParams {
    pub center_frequency_hz: f64,
    pub sample_rate_hz: f64,
    pub channels: u32,
    /// Integration time per spectrum t (s).
    pub integration_s: f64,
    /// System temperature T_sys (K).
    pub system_temperature_k: f64,
    pub components: Vec<HiComponent>,
    /// PRNG seed; equal seeds give identical spectra.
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
    /// One error per invalid field, keyed `synthetic.<field>`.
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

/// Model receiver bandpass G(x); x = −1, 0, 1 at the lower edge, center and upper edge of the band.
/// Small linear tilt and cosine ripple, with a steep roll-off reaching half power at |x| = 0.9.
pub fn bandpass(x: f64) -> f64 {
    let ripple = 1.0 + 0.06 * x + 0.03 * (3.0 * std::f64::consts::PI * x).cos();
    ripple / (1.0 + (x.abs() / 0.9).powi(12))
}

/// xoshiro256++ generator (Blackman and Vigna 2021, https://prng.di.unimi.it/), seeded through splitmix64.
#[derive(Debug, Clone)]
pub(crate) struct Rng {
    state: [u64; 4],
    spare: Option<f64>,
}

impl Rng {
    pub(crate) fn new(seed: u32) -> Self {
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

    /// Uniform deviate in the open interval (0, 1); zero is excluded so that ln u is finite.
    pub(crate) fn uniform(&mut self) -> f64 {
        ((self.next_u64() >> 11) as f64 + 0.5) / (1u64 << 53) as f64
    }

    /// Standard normal deviate (Box-Muller); the second value of each pair is kept for the next call.
    pub(crate) fn normal(&mut self) -> f64 {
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

    /// Noise-free model spectrum G(x_k)·(T_sys + T_HI(ν_k)).
    pub fn expected(&self) -> &[f64] {
        &self.expected
    }

    /// Summed HI line temperature T_HI at the given frequency (K), excluding T_sys.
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

    fn next_spectrum(&mut self) -> Result<Integration, String> {
        let sigma = self.relative_sigma;
        let rng = &mut self.rng;
        let mean: Vec<f32> = self.expected.iter().map(|model| (model * (1.0 + sigma * rng.normal())) as f32).collect();
        // Temporary until the synthetic source simulates max hold and kurtosis.
        let flags = vec![0; mean.len().div_ceil(8)];
        Ok(Integration { max_hold: mean.clone(), mean, flags })
    }
}

#[cfg(test)]
#[path = "synthetic_tests.rs"]
mod tests;
