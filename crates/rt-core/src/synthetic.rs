//! Synthetic spectrum source used in place of an SDR.
//!
//! Model for channel k at frequency ν_k and normalized band position x_k ∈ [−1, 1):
//!
//! `P_k = G(x_k) · (T_sys + Σ A_i·exp(−4·ln2·(ν_k − ν_HI − δ_i)² / FWHM_i²)) · (1 + n_k/√(Δν·t))`
//!
//! Each HI component i is a Gaussian of peak A_i, offset δ_i and width FWHM_i; n_k ~ N(0, 1).
//! The noise term is the radiometer equation (S21). The bandpass G is not removed, so the
//! output is in raw units. The spectra are representative, not a measurement.
//!
//! With a pack sky ([`PackSky`], [`SyntheticSource::with_sky`]) the line term is instead the antenna
//! temperature T_A(ν_k) = η·T_B(v_topo(ν_k) + Δv_LSR), and the Gaussian components are ignored. T_B is
//! the pack's beam-convolved profile ([`crate::sky::beam_profile`]) toward the beam direction at the
//! spectrum's mid time t_k = start + (k + ½)·t, v_topo = c·(ν0 − ν)/ν0 (radio convention), Δv_LSR is
//! [`crate::astro::lsr_correction_kms`] at t_k and η the main-beam efficiency (stray radiation from
//! the sidelobes is not modelled). Below the horizon T_A = 0.

use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::astro::{
    Equatorial, Galactic, Horizontal, galactic_to_equatorial, julian_date, lsr_correction_kms, separation_deg,
    to_equatorial, to_galactic, to_horizontal,
};
use crate::constants::{C, HI_REST_HZ};
use crate::fft::{sk_is_flagged, sk_null_sample, sk_thresholds, spectral_kurtosis};
use crate::observation::{MountMode, Pointing, Site, TargetFrame, spectrum_time_unix_s};
use crate::pack::HiCube;
use crate::processing::Profile;
use crate::sky::{beam_fwhm_deg, beam_profile};
use crate::spectrum::{Integration, SourceKind, SpectrumFormat, SpectrumSource, Unit, pack_flags};
use crate::validation::FieldError;

/// Lower limit on Δν·t; below it the radiometer noise is not well approximated as Gaussian.
const MIN_TIME_BANDWIDTH: f64 = 100.0;

/// Upper limit on the injected burst rate; keeps the burst list and scheduling loop bounded.
const MAX_BURSTS_PER_MINUTE: f64 = 600.0;

/// Maximum number of Gaussian HI components.
pub const MAX_COMPONENTS: usize = 8;

/// A pack sky's profile is recomputed once the beam has moved more than this from where it was last
/// computed (deg); far below the 3.7 deg beam of a 4 m dish.
pub const PROFILE_STEP_DEG: f64 = 0.1;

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

/// Injected interference: an optional constant carrier and Poisson bursts, as multiples of the
/// channel's noise power (k = interference power / noise power).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RfiInjection {
    /// Carrier offset from the center frequency (Hz); `None` for no carrier.
    pub carrier_offset_hz: Option<f64>,
    /// Carrier power over noise power in its channel.
    pub carrier_k: f64,
    /// Mean burst rate (per minute of simulated time).
    pub bursts_per_minute: f64,
    pub burst_duration_s: f64,
    /// Bandwidth of each burst (Hz), centered at a random frequency in the band.
    pub burst_width_hz: f64,
    /// Burst power over noise power.
    pub burst_k: f64,
}

/// HI sky from an installed data pack, in place of the Gaussian components.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackSky {
    /// Pack name and version as in the pack header.
    pub name: String,
    pub version: u32,
    /// SHA-256 of the pack file (hex); the caller checks it when installing the pack.
    pub sha256: String,
    /// Main-beam efficiency η: T_A = η·T_B, 0 < η ≤ 1.
    pub eta: f64,
}

/// What a pack sky needs besides the parameters: the pack, and where, when and how the dish points.
#[derive(Debug, Clone)]
pub struct SkyContext {
    pub cube: Arc<HiCube>,
    pub site: Site,
    pub pointing: Pointing,
    /// Start of the first integration (Unix time, s).
    pub start_unix_s: f64,
    pub dish_diameter_m: f64,
    /// Rest frequency ν0 of the line (Hz); sets the beam width and the velocity axis.
    pub rest_hz: f64,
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
    /// Injected interference; `None` leaves the spectra clean.
    #[serde(default)]
    pub rfi: Option<RfiInjection>,
    /// HI sky from a data pack; `None` uses `components`.
    #[serde(default)]
    pub sky: Option<PackSky>,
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
            rfi: None,
            sky: None,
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

        if let Some(r) = &self.rfi {
            let ok = r.carrier_offset_hz.is_none_or(f64::is_finite)
                && r.carrier_offset_hz.is_none_or(|o| o.abs() <= self.sample_rate_hz / 2.0)
                && (0.0..=MAX_BURSTS_PER_MINUTE).contains(&r.bursts_per_minute)
                && [r.carrier_k, r.burst_duration_s, r.burst_k].iter().all(|v| v.is_finite() && *v >= 0.0)
                && r.burst_width_hz.is_finite()
                && r.burst_width_hz > 0.0;
            if !ok {
                errors.push(FieldError::new(
                    "synthetic.rfi",
                    "Interference values must be finite and zero or more, the burst width greater than zero, the carrier within the band and at most 600 bursts per minute.",
                ));
            }
        }

        if let Some(sky) = &self.sky {
            if !(sky.eta > 0.0 && sky.eta <= 1.0) {
                errors.push(FieldError::new(
                    "synthetic.sky.eta",
                    "Main-beam efficiency must be greater than 0 and at most 1.",
                ));
            }
            if !(sky.sha256.len() == 64 && sky.sha256.bytes().all(|c| c.is_ascii_hexdigit())) {
                errors
                    .push(FieldError::new("synthetic.sky.sha256", "The pack checksum must be 64 hexadecimal digits."));
            }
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
    /// Stream for everything beyond the mean (SK, max hold, bursts), so `rng` keeps the old spectra.
    rng_sk: Rng,
    /// Blocks per integration M.
    blocks: u64,
    thresholds: (f64, f64),
    index: u64,
    /// Bursts (start s, center Hz) not yet over, in simulated time, and the start of the next one.
    bursts: Vec<(f64, f64)>,
    next_burst_s: f64,
    carrier_channel: Option<usize>,
    last_injection: Vec<f32>,
    last_sk: Vec<f64>,
    blocks_in_burst: Vec<bool>,
    sky: Option<SkyState>,
}

#[derive(Debug, Clone)]
struct SkyState {
    context: SkyContext,
    eta: f64,
    beam_fwhm_deg: f64,
    /// Beam direction (J2000) where the profile was last computed, and the profile.
    cached: Option<(Equatorial, Profile)>,
    computations: u64,
}

impl SkyState {
    /// The T_B profile toward the beam direction at `unix_s` and Δv_LSR there (km/s); `None` below
    /// the horizon. The profile is recomputed only when the direction has moved more than
    /// [`PROFILE_STEP_DEG`] since it was last computed.
    fn at(&mut self, unix_s: f64) -> Option<(&Profile, f64)> {
        let (c, jd) = (&self.context, julian_date(unix_s));
        let (equatorial, galactic, elevation) = match c.pointing.target {
            Some(t) if c.pointing.mode == MountMode::Tracking => {
                let (e, g) = match t.frame {
                    TargetFrame::Equatorial => {
                        let e = Equatorial { ra_deg: t.lon_deg, dec_deg: t.lat_deg };
                        (e, to_galactic(e))
                    }
                    TargetFrame::Galactic => {
                        let g = Galactic { l_deg: t.lon_deg, b_deg: t.lat_deg };
                        (galactic_to_equatorial(g), g)
                    }
                };
                (e, g, to_horizontal(e, &c.site, jd).el_deg)
            }
            _ => {
                let h = Horizontal { az_deg: c.pointing.azimuth_deg, el_deg: c.pointing.elevation_deg };
                let e = to_equatorial(h, &c.site, jd);
                (e, to_galactic(e), h.el_deg)
            }
        };
        if elevation < 0.0 {
            return None;
        }
        let dv = lsr_correction_kms(equatorial, &c.site, jd);
        if !self.cached.as_ref().is_some_and(|(at, _)| separation_deg(*at, equatorial) <= PROFILE_STEP_DEG) {
            let sky = beam_profile(&c.cube, galactic.l_deg, galactic.b_deg, self.beam_fwhm_deg);
            self.cached = Some((equatorial, sky.profile));
            self.computations += 1;
        }
        self.cached.as_ref().map(|(_, profile)| (profile, dv))
    }
}

impl SyntheticSource {
    /// A source with the Gaussian components; parameters with a pack sky need [`Self::with_sky`].
    pub fn new(params: SyntheticParams) -> Result<Self, Vec<FieldError>> {
        Self::build(params, None)
    }

    /// A source whose sky comes from the pack in `sky`, which must be the pack `params.sky` names.
    pub fn with_sky(params: SyntheticParams, sky: SkyContext) -> Result<Self, Vec<FieldError>> {
        Self::build(params, Some(sky))
    }

    fn build(params: SyntheticParams, context: Option<SkyContext>) -> Result<Self, Vec<FieldError>> {
        let mut errors = params.validate();
        let sky = match (&params.sky, context) {
            (None, None) => None,
            (Some(_), None) => {
                errors.push(FieldError::new(
                    "synthetic.sky",
                    "A pack sky needs the installed pack, the site and the pointing.",
                ));
                None
            }
            (None, Some(_)) => {
                errors.push(FieldError::new("synthetic.sky", "No pack sky is selected."));
                None
            }
            (Some(pack), Some(c)) => {
                let header = &c.cube.header;
                if header.name != pack.name || header.version != pack.version {
                    errors.push(FieldError::new(
                        "synthetic.sky",
                        format!(
                            "The installed pack is {} version {}, not {} version {}.",
                            header.name, header.version, pack.name, pack.version
                        ),
                    ));
                }
                if c.pointing.mode == MountMode::Tracking && c.pointing.target.is_none() {
                    errors.push(FieldError::new("pointing.target", "Tracking mode requires a target coordinate."));
                }
                if !(c.start_unix_s.is_finite()
                    && [c.dish_diameter_m, c.rest_hz].iter().all(|v| v.is_finite() && *v > 0.0))
                {
                    errors.push(FieldError::new(
                        "synthetic.sky",
                        "The start time must be finite and the dish diameter and rest frequency greater than zero.",
                    ));
                }
                let beam_fwhm_deg = beam_fwhm_deg(c.dish_diameter_m, c.rest_hz);
                Some(SkyState { context: c, eta: pack.eta, beam_fwhm_deg, cached: None, computations: 0 })
            }
        };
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
        // With a pack sky the line is set per spectrum; until the first, T_sys alone.
        let components = if sky.is_some() { &[][..] } else { &params.components[..] };
        let expected = model_spectrum(&format, params.system_temperature_k, |f| sky_temperature(components, f));

        let blocks =
            ((params.integration_s * params.sample_rate_hz / f64::from(params.channels)).round() as u64).max(1);
        let channels = params.channels as usize;
        let carrier_channel = params.rfi.and_then(|r| r.carrier_offset_hz).and_then(|offset| {
            let k = (offset / format.channel_width_hz()).round() + f64::from(params.channels / 2);
            (k >= 0.0 && k < f64::from(params.channels)).then_some(k as usize)
        });
        let mut rng_sk = Rng::new(params.seed ^ 0xA5A5_5A5A);
        let next_burst_s = params.rfi.map_or(f64::INFINITY, |r| next_gap(&mut rng_sk, r.bursts_per_minute));
        Ok(Self {
            relative_sigma: format.relative_noise(1),
            rng: Rng::new(params.seed),
            rng_sk,
            blocks,
            thresholds: sk_thresholds(blocks),
            index: 0,
            bursts: Vec::new(),
            next_burst_s,
            carrier_channel,
            last_injection: vec![0.0; channels],
            last_sk: vec![1.0; channels],
            blocks_in_burst: vec![false; blocks as usize],
            params,
            format,
            expected,
            sky,
        })
    }

    /// Per channel of the last integration, the fraction of blocks covered by a burst (0 = none).
    /// For tests only; it never enters a recording.
    pub fn last_injection(&self) -> &[f32] {
        &self.last_injection
    }

    /// Spectral kurtosis per channel of the last integration (tests only).
    #[cfg(test)]
    pub(crate) fn last_sk(&self) -> &[f64] {
        &self.last_sk
    }

    pub fn params(&self) -> &SyntheticParams {
        &self.params
    }

    /// Noise-free model spectrum G(x_k)·(T_sys + T_HI(ν_k)); with a pack sky, that of the last
    /// spectrum (T_HI = T_A).
    pub fn expected(&self) -> &[f64] {
        &self.expected
    }

    /// Summed HI line temperature T_HI of the Gaussian components at the given frequency (K),
    /// excluding T_sys; not the pack sky.
    pub fn sky_temperature_k(&self, frequency_hz: f64) -> f64 {
        sky_temperature(&self.params.components, frequency_hz)
    }

    /// With a pack sky, the beam direction (J2000) where the profile was last computed.
    pub fn profile_direction(&self) -> Option<Equatorial> {
        self.sky.as_ref()?.cached.as_ref().map(|(at, _)| *at)
    }

    /// With a pack sky, how many times the beam profile has been computed.
    pub fn profile_computations(&self) -> u64 {
        self.sky.as_ref().map_or(0, |s| s.computations)
    }
}

/// G(x_k)·(T_sys + T(ν_k)) for every channel, with the line temperature T(ν) from `line` (K).
fn model_spectrum(format: &SpectrumFormat, t_sys: f64, line: impl Fn(f64) -> f64) -> Vec<f64> {
    let middle = f64::from(format.channels / 2);
    let half = f64::from(format.channels) / 2.0;
    (0..format.channels)
        .map(|k| {
            let x = (f64::from(k) - middle) / half;
            bandpass(x) * (t_sys + line(format.channel_frequency_hz(k)))
        })
        .collect()
}

/// Antenna temperature η·T_B(v_LSR) (K) at topocentric frequency ν, with v_LSR = c·(ν0 − ν)/ν0 + Δv_LSR.
fn pack_antenna_temperature(profile: &Profile, eta: f64, rest_hz: f64, dv_kms: f64, frequency_hz: f64) -> f64 {
    eta * profile.at(C / 1000.0 * (rest_hz - frequency_hz) / rest_hz + dv_kms)
}

/// Exponential gap to the next burst of a Poisson process (s); infinite at rate 0.
fn next_gap(rng: &mut Rng, per_minute: f64) -> f64 {
    if per_minute > 0.0 { -rng.uniform().ln() * 60.0 / per_minute } else { f64::INFINITY }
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
        if let Some(sky) = &mut self.sky {
            let t = spectrum_time_unix_s(sky.context.start_unix_s, self.index, self.params.integration_s);
            let (eta, rest_hz, t_sys) = (sky.eta, sky.context.rest_hz, self.params.system_temperature_k);
            self.expected = match sky.at(t) {
                Some((profile, dv)) => {
                    model_spectrum(&self.format, t_sys, |f| pack_antenna_temperature(profile, eta, rest_hz, dv, f))
                }
                None => model_spectrum(&self.format, t_sys, |_| 0.0),
            };
        }
        let sigma = self.relative_sigma;
        let rng = &mut self.rng;
        let mut mean: Vec<f32> =
            self.expected.iter().map(|model| (model * (1.0 + sigma * rng.normal())) as f32).collect();
        let mut max_hold = vec![0.0f32; mean.len()];

        let (m, rng) = (self.blocks, &mut self.rng_sk);
        let t0 = self.index as f64 * self.params.integration_s;
        let t1 = t0 + self.params.integration_s;
        self.index += 1;
        if let Some(r) = self.params.rfi {
            while self.next_burst_s < t1 {
                self.bursts.push((
                    self.next_burst_s,
                    self.format.center_frequency_hz + (rng.uniform() - 0.5) * self.format.sample_rate_hz,
                ));
                self.next_burst_s += next_gap(rng, r.bursts_per_minute);
            }
            self.bursts.retain(|(start, _)| start + r.burst_duration_s > t0);
        }

        let block_s = self.params.integration_s / m as f64;
        let mut flagged = vec![false; mean.len()];
        for k in 0..mean.len() {
            let model = self.expected[k];
            let frequency = self.format.channel_frequency_hz(k as u32);
            let rfi = self.params.rfi;
            let hit = rfi.map(|r| {
                self.bursts
                    .iter()
                    .filter(move |(start, center)| *start < t1 && (frequency - center).abs() <= r.burst_width_hz / 2.0)
            });
            self.blocks_in_burst.fill(false);
            let mut covered = 0usize;
            if let (Some(r), Some(hit)) = (rfi, hit) {
                for (start, _) in hit {
                    let first = ((start - t0) / block_s).floor().max(0.0) as usize;
                    let end = (((start + r.burst_duration_s - t0) / block_s).ceil().max(0.0) as usize).min(m as usize);
                    for slot in self.blocks_in_burst.iter_mut().take(end).skip(first) {
                        *slot = true;
                    }
                }
                covered = self.blocks_in_burst.iter().filter(|b| **b).count();
            }
            self.last_injection[k] = covered as f32 / m as f32;
            let sk = match (rfi, covered > 0 || self.carrier_channel == Some(k)) {
                (Some(r), true) => {
                    let amplitude = if self.carrier_channel == Some(k) { (r.carrier_k * model).sqrt() } else { 0.0 };
                    let (mut s1, mut s2, mut peak) = (0.0, 0.0, 0.0f64);
                    for &in_burst in &self.blocks_in_burst {
                        let variance = if in_burst { model * (1.0 + r.burst_k) } else { model };
                        let half = (variance / 2.0).sqrt();
                        let (re, im) = (amplitude + half * rng.normal(), half * rng.normal());
                        let power = re * re + im * im;
                        s1 += power;
                        s2 += power * power;
                        peak = peak.max(power);
                    }
                    mean[k] = (s1 / m as f64) as f32;
                    max_hold[k] = peak as f32;
                    spectral_kurtosis(s1, s2, m)
                }
                _ => {
                    max_hold[k] = (-model * (1.0 - rng.uniform().powf(1.0 / m as f64)).ln()) as f32;
                    sk_null_sample(m, rng.uniform())
                }
            };
            self.last_sk[k] = sk;
            // Fewer than two blocks: SK is undefined, all clear, as in the FFT path.
            flagged[k] = m >= 2 && sk_is_flagged(sk, self.thresholds);
        }
        Ok(Integration { mean, max_hold, flags: pack_flags(&flagged) })
    }
}

#[cfg(test)]
#[path = "synthetic_tests.rs"]
mod tests;
