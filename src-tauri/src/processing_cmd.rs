//! Processing commands: `process_observation` runs `rt_core::processing::process` on recordings from
//! the local store and keeps the run in the observation's `processing.json`; `processing_get` reads it;
//! `processing_tangents` collects the tangent results of every local observation for the rotation curve.
//!
//! This module adds what the pure pipeline takes as input:
//!
//! | Quantity | Rule | Source |
//! |---|---|---|
//! | Time of spectrum i | t_i = start + (i + ½)·t_int | `observation::spectrum_time_unix_s`, as the synthetic source |
//! | Beam direction | fixed: (az, el) at t_i to J2000; tracking: the target | `rt_core::astro` |
//! | Δv_LSR,i | `astro::lsr_correction_kms` toward the beam at t_i | `rt_core::astro` |
//! | Target selection | separation from the target < HPBW/2, HPBW = 70·λ/D | spec, step 1 of processing |
//! | Sky model | η × mean of `sky::beam_profile` over the spectra, recomputed after a 0.1° move; 0 below the horizon | as the synthetic source |
//! | Mean l | circular mean of l_i over the ON spectra | |

use std::ops::Range;

use rt_core::astro::{self, Equatorial, Galactic, Horizontal};
use rt_core::constants::HI_REST_HZ;
use rt_core::observation::{MountMode, ObservationMeta, Site, TargetFrame, spectrum_time_unix_s};
use rt_core::pack::HiCube;
use rt_core::processing::{self, Calibration, Params, ProcessError, Processed, Profile, Recording, Reference};
use rt_core::reference::{ReferenceSuggestion, suggest_reference, velocity_integral};
use rt_core::sky::{PROFILE_STEP_DEG, beam_fwhm_deg, beam_profile, smoothing_kernel_deg};
use rt_core::spectrum::SourceKind;
use rt_core::synthetic::PackSky;
use rt_observe::rtl_sdr::{MAX_CENTER_HZ, MIN_CENTER_HZ};
use rt_observe::{Store, StoreError};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime, State};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

use crate::observe::{CommandError, ObserveState};
use crate::packs::PacksState;

const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Schema version of `processing.json`.
pub const SCHEMA_VERSION: u32 = 1;

pub const COARSE_PACK_WARNING: &str = "The data pack is coarser than the beam; the model uses the pack's resolution.";
const FIT_NEEDS_PACK: &str = "Fitting to the reference model needs an installed data pack.";
const SAME_NEEDS_PACK: &str = "Choosing a reference by hydrogen needs an installed data pack.";
pub const NO_PACK_REFERENCE_WARNING: &str = "No data pack is selected, so the hydrogen in the reference direction is not subtracted; a line there shows as a dip in T_B.";
/// Default length of the same-recording reference (s), from the spec.
const SAME_REFERENCE_S: f64 = 600.0;
const NON_FINITE: &str = "The result contains non-finite values; processing.json was not written.";

/// Spectrum indices [start, end).
pub type SpectrumRange = [u64; 2];

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Direction {
    pub l_deg: f64,
    pub b_deg: f64,
}

/// Spectra of a stored recording.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    pub id: String,
    pub ranges: Vec<SpectrumRange>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ReferenceRequest {
    /// A separate sky recording.
    Sky { id: String, ranges: Vec<SpectrumRange> },
    /// A recording on a load; `t_sys_load_k` is the system temperature on it.
    Load { id: String, ranges: Vec<SpectrumRange>, t_sys_load_k: Option<f64> },
    /// Other spectra of the ON recording.
    Same { ranges: Vec<SpectrumRange> },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum CalibrationRequest {
    Manual {
        t_sys_k: f64,
    },
    YFactor {
        hot: Selection,
        cold: Selection,
        t_hot_k: f64,
        t_cold_k: f64,
    },
    /// Fit to the sky model; needs a data pack.
    Fit,
}

/// `rt_core::processing::Params` without the values taken from the recording.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessParams {
    pub mask_k: f64,
    pub mask_window: u32,
    pub baseline_degree: u8,
    pub line_window_kms: Option<[f64; 2]>,
    pub eta: f64,
    pub r0_kpc: f64,
    pub v0_kms: f64,
    pub tangent_smoothing_kms: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessRequest {
    /// The ON observation.
    pub id: String,
    pub on_ranges: Vec<SpectrumRange>,
    /// Keeps the ON spectra whose beam lies within HPBW/2 of it; fixed (drift) recordings only.
    pub target: Option<Direction>,
    pub reference: ReferenceRequest,
    pub calibration: CalibrationRequest,
    /// Installed `hi-cube` pack for the sky model; `None` for no model.
    pub pack: Option<String>,
    pub params: ProcessParams,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkyInfo {
    pub name: String,
    pub version: u32,
    pub sha256: String,
    /// Resolution of the model profiles: the beam, or the pack's own when it is coarser.
    pub effective_fwhm_deg: f64,
    /// The pack's source attribution, kept with the run that used it.
    #[serde(default)]
    pub attribution: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessResponse {
    pub result: Processed,
    /// The ON ranges used, after the target selection.
    pub on_ranges: Vec<SpectrumRange>,
    /// Mean direction of the ON spectra; its l is the one used for the tangent point.
    pub direction: Direction,
    /// Mean direction of the reference spectra; `None` for a load.
    pub reference_direction: Option<Direction>,
    pub beam_fwhm_deg: f64,
    pub sky: Option<SkyInfo>,
    /// Expected ON profile η·T_B from the pack.
    pub model_k: Option<Profile>,
    /// Expected line η·T_B in the reference direction; `None` for a load or without a pack.
    pub reference_line_k: Option<Profile>,
    /// The model on the result's velocity grid on the T_B scale (model/η); `None` in gaps.
    #[serde(default, rename = "modelTBOnGrid")]
    pub model_t_b_on_grid: Option<Vec<Option<f64>>>,
    /// rms of T_B − model/η over the covered points inside the line window.
    #[serde(default)]
    pub residual_rms_k: Option<f64>,
    pub warnings: Vec<String>,
}

/// Contents of `processing.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessingFile {
    pub schema_version: u32,
    pub app_version: String,
    /// ISO 8601 UTC.
    pub processed_at: String,
    pub request: ProcessRequest,
    pub response: ProcessResponse,
}

fn fail<T>(message: impl Into<String>) -> Result<T, CommandError> {
    Err(CommandError::Message(message.into()))
}

fn failed(error: ProcessError) -> CommandError {
    CommandError::Message(error.0)
}

fn ranges(pairs: &[SpectrumRange]) -> Vec<Range<usize>> {
    pairs.iter().map(|[start, end]| *start as usize..*end as usize).collect()
}

fn pairs(ranges: &[Range<usize>]) -> Vec<SpectrumRange> {
    ranges.iter().map(|r| [r.start as u64, r.end as u64]).collect()
}

/// A stored recording with the beam direction and Δv_LSR of every spectrum.
struct Loaded {
    meta: ObservationMeta,
    spectra: Vec<f32>,
    flags: Option<Vec<u8>>,
    rest_hz: f64,
    equatorial: Vec<Equatorial>,
    galactic: Vec<Galactic>,
    lsr_kms: Vec<f64>,
    /// Tracking spectra taken with the target below the horizon; never set in fixed mode.
    below_horizon: Vec<bool>,
}

/// Circular mean of l and mean b.
fn mean_direction<'a>(directions: impl IntoIterator<Item = &'a Galactic>) -> Direction {
    let (mut sin, mut cos, mut b, mut n) = (0.0, 0.0, 0.0, 0.0);
    for g in directions {
        sin += g.l_deg.to_radians().sin();
        cos += g.l_deg.to_radians().cos();
        b += g.b_deg;
        n += 1.0;
    }
    // rem_euclid of a tiny negative angle rounds to 360.
    Direction { l_deg: sin.atan2(cos).to_degrees().rem_euclid(360.0) % 360.0, b_deg: b / n }
}

impl Loaded {
    fn read(store: &Store, id: &str, what: &str) -> Result<Self, CommandError> {
        let unreadable = |e: StoreError| CommandError::Message(format!("The {what} recording cannot be read: {e}"));
        let meta = store.get(id).map_err(unreadable)?.meta;
        let bytes = store.read_spectra(id).map_err(unreadable)?;
        let flags = store.read_flags(id).map_err(unreadable)?;
        let spectra = bytes.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect();
        let Ok(start) = OffsetDateTime::parse(&meta.started_at, &Rfc3339) else {
            return fail(format!("The {what} recording has an unreadable start time."));
        };
        let start_unix_s = start.unix_timestamp_nanos() as f64 / 1e9;
        let p = &meta.pointing;
        let target = match (p.mode, p.target) {
            (MountMode::Fixed, _) => None,
            (MountMode::Tracking, Some(t)) => Some(match t.frame {
                TargetFrame::Equatorial => Equatorial { ra_deg: t.lon_deg, dec_deg: t.lat_deg },
                TargetFrame::Galactic => astro::galactic_to_equatorial(Galactic { l_deg: t.lon_deg, b_deg: t.lat_deg }),
            }),
            (MountMode::Tracking, None) => return fail(format!("The {what} recording tracks no target.")),
        };
        let horizontal = Horizontal { az_deg: p.azimuth_deg, el_deg: p.elevation_deg };
        let (mut equatorial, mut galactic, mut lsr_kms, mut below_horizon) = (vec![], vec![], vec![], vec![]);
        for i in 0..meta.spectrum_count {
            let jd = astro::julian_date(spectrum_time_unix_s(start_unix_s, i, meta.format.integration_s));
            let e = target.unwrap_or_else(|| astro::to_equatorial(horizontal, &meta.site, jd));
            equatorial.push(e);
            galactic.push(astro::to_galactic(e));
            lsr_kms.push(astro::lsr_correction_kms(e, &meta.site, jd));
            below_horizon.push(target.is_some() && astro::to_horizontal(e, &meta.site, jd).el_deg < 0.0);
        }
        let rest_hz = meta.rest_frequency_hz.unwrap_or(HI_REST_HZ);
        Ok(Self { meta, spectra, flags, rest_hz, equatorial, galactic, lsr_kms, below_horizon })
    }

    fn recording(&self) -> Recording<'_> {
        Recording {
            spectra: &self.spectra,
            channels: self.meta.format.channels as usize,
            center_hz: self.meta.format.center_frequency_hz,
            sample_rate_hz: self.meta.format.sample_rate_hz,
            rest_hz: self.rest_hz,
            flags: self.flags.as_deref(),
            lsr_kms: &self.lsr_kms,
        }
    }

    fn beam_fwhm_deg(&self) -> f64 {
        beam_fwhm_deg(self.meta.hardware.dish_diameter_m, self.rest_hz)
    }

    /// Checks `pairs` against this recording.
    fn ranges(&self, pairs: &[SpectrumRange], what: &str) -> Result<Vec<Range<usize>>, CommandError> {
        let ranges = ranges(pairs);
        processing::check_ranges(&ranges, self.lsr_kms.len(), what).map_err(failed)?;
        Ok(ranges)
    }

    /// Circular mean of l and mean b over the spectra in `ranges`.
    fn mean_direction(&self, ranges: &[Range<usize>]) -> Direction {
        mean_direction(ranges.iter().flat_map(|r| &self.galactic[r.clone()]))
    }

    /// η × the mean beam profile of the pack over the spectra in the checked, non-empty `ranges`
    /// (index order), each computed profile weighted by the spectra that used it. As in the synthetic
    /// source, a profile is recomputed once the beam has moved more than `PROFILE_STEP_DEG` from where
    /// it was last computed, and a spectrum taken with the target below the horizon adds no line.
    fn expected_profile(&self, cube: &HiCube, ranges: &[Range<usize>], eta: f64) -> Profile {
        let mut index: Vec<usize> = ranges.iter().flat_map(Clone::clone).collect();
        index.sort_unstable();
        let axis = &cube.header.velocity;
        let mut sum = vec![0.0; axis.nv];
        let mut cached: Option<(Equatorial, Vec<f64>)> = None;
        for &i in index.iter().filter(|&&i| !self.below_horizon[i]) {
            let e = self.equatorial[i];
            if !cached.as_ref().is_some_and(|(at, _)| astro::separation_deg(*at, e) <= PROFILE_STEP_DEG) {
                let g = self.galactic[i];
                cached = Some((e, beam_profile(cube, g.l_deg, g.b_deg, self.beam_fwhm_deg()).profile.values));
            }
            if let Some((_, values)) = &cached {
                sum.iter_mut().zip(values).for_each(|(s, v)| *s += v);
            }
        }
        let values = sum.iter().map(|s| eta * s / index.len() as f64).collect();
        Profile { v0_kms: axis.v0_kms, dv_kms: axis.dv_kms, values }
    }

    /// The window of `len` consecutive spectra outside `on` (checked) with the smallest mean W = ∫T_B dv
    /// of the beam profile (beam-averaged model, profiles recomputed after `PROFILE_STEP_DEG` as in
    /// [`Self::expected_profile`]). Fixed recordings only (the caller checks), where no spectrum is below
    /// the horizon. When no outside block holds `len` spectra, the largest block (the earliest of equals).
    fn weakest_outside(&self, cube: &HiCube, on: &[Range<usize>], len: usize) -> Result<Range<usize>, CommandError> {
        let blocks = outside(on, self.lsr_kms.len());
        let Some(largest) = blocks.iter().reduce(|best, r| if r.len() > best.len() { r } else { best }) else {
            return fail("The ON ranges cover the whole recording; no spectra are left for a reference.");
        };
        if largest.len() < len {
            return Ok(largest.clone());
        }
        let mut cached: Option<(Equatorial, f64)> = None;
        let mut best: Option<(f64, usize)> = None;
        for block in blocks.iter().filter(|b| b.len() >= len) {
            // Prefix sums of W.
            let mut prefix = vec![0.0];
            for i in block.clone() {
                let e = self.equatorial[i];
                if !cached.as_ref().is_some_and(|(at, _)| astro::separation_deg(*at, e) <= PROFILE_STEP_DEG) {
                    let g = self.galactic[i];
                    let profile = beam_profile(cube, g.l_deg, g.b_deg, self.beam_fwhm_deg()).profile;
                    cached = Some((e, velocity_integral(&profile)));
                }
                prefix.push(prefix[prefix.len() - 1] + cached.as_ref().map_or(0.0, |(_, w)| *w));
            }
            for start in 0..=block.len() - len {
                let sum = prefix[start + len] - prefix[start];
                if sum.is_finite() && best.is_none_or(|(b, _)| sum < b) {
                    best = Some((sum, block.start + start));
                }
            }
        }
        match best {
            Some((_, start)) => Ok(start..start + len),
            None => fail("The data pack gives no usable hydrogen value outside the ON ranges."),
        }
    }

    /// Spectra in `ranges` taken with the target below the horizon.
    fn below_horizon(&self, ranges: &[Range<usize>]) -> usize {
        ranges.iter().flat_map(|r| &self.below_horizon[r.clone()]).filter(|b| **b).count()
    }

    /// The parts of `ranges` whose beam centre lies within HPBW/2 of `target`, each range split
    /// into its runs of consecutive spectra.
    fn near(&self, ranges: &[Range<usize>], target: Direction) -> Result<Vec<Range<usize>>, CommandError> {
        if self.meta.pointing.mode != MountMode::Fixed {
            return fail("A target selection applies to fixed (drift) recordings only.");
        }
        if !(target.l_deg.is_finite() && target.b_deg.is_finite() && target.b_deg.abs() <= 90.0) {
            return fail("The target needs a finite l and a b between −90° and 90°.");
        }
        let at = astro::galactic_to_equatorial(Galactic { l_deg: target.l_deg, b_deg: target.b_deg });
        let radius = self.beam_fwhm_deg() / 2.0;
        let mut kept = Vec::new();
        for range in ranges {
            let inside: Vec<usize> =
                range.clone().filter(|&i| astro::separation_deg(self.equatorial[i], at) < radius).collect();
            kept.extend(inside.chunk_by(|a, b| b - a == 1).map(|run| run[0]..run[run.len() - 1] + 1));
        }
        if kept.is_empty() {
            return fail(format!(
                "No selected ON spectrum points within {radius:.2}° (half the beam width) of the target l = {:.2}°, b = {:.2}°.",
                target.l_deg, target.b_deg
            ));
        }
        Ok(kept)
    }
}

/// The parts of `0..n` not covered by `ranges`, in order.
fn outside(ranges: &[Range<usize>], n: usize) -> Vec<Range<usize>> {
    let mut sorted = ranges.to_vec();
    sorted.sort_by_key(|r| r.start);
    let (mut blocks, mut from) = (Vec::new(), 0);
    for r in sorted {
        if r.start > from {
            blocks.push(from..r.start);
        }
        from = from.max(r.end);
    }
    if from < n {
        blocks.push(from..n);
    }
    blocks
}

/// Every recording must integrate as long per spectrum as the ON recording (the channels and
/// frequencies are checked by `rt_core::processing`).
fn check_integration(on: &Loaded, other: &Loaded, what: &str) -> Result<(), CommandError> {
    let (t, t_on) = (other.meta.format.integration_s, on.meta.format.integration_s);
    if (t - t_on).abs() > 1e-9 * t_on.abs() {
        return fail(format!(
            "The {what} recording integrates {t} s per spectrum and the ON recording {t_on} s; record both with the same integration time."
        ));
    }
    Ok(())
}

/// Loads the recordings, builds the inputs of `rt_core::processing::process` and runs it.
pub fn process(store: &Store, packs: &PacksState, request: &ProcessRequest) -> Result<ProcessResponse, CommandError> {
    let p = &request.params;
    if request.calibration == CalibrationRequest::Fit && request.pack.is_none() {
        return fail(FIT_NEEDS_PACK);
    }
    let on = Loaded::read(store, &request.id, "ON")?;
    let mut on_ranges = on.ranges(&request.on_ranges, "ON")?;
    if let Some(target) = request.target {
        on_ranges = on.near(&on_ranges, target)?;
    }

    let (ref_source, ref_pairs) = match &request.reference {
        ReferenceRequest::Sky { id, ranges } | ReferenceRequest::Load { id, ranges, .. } => {
            (Some(Loaded::read(store, id, "reference")?), ranges)
        }
        ReferenceRequest::Same { ranges } => (None, ranges),
    };
    let ref_rec = ref_source.as_ref().unwrap_or(&on);
    let ref_ranges = ref_rec.ranges(ref_pairs, "reference")?;
    check_integration(&on, ref_rec, "reference")?;
    processing::check_eta(p.eta).map_err(failed)?;

    let mut warnings = Vec::new();
    let is_load = matches!(request.reference, ReferenceRequest::Load { .. });
    let below = on.below_horizon(&on_ranges)
        + match &request.reference {
            ReferenceRequest::Sky { .. } => ref_rec.below_horizon(&ref_ranges),
            // Spectra in both selections count once.
            ReferenceRequest::Same { .. } => ref_ranges
                .iter()
                .flat_map(Clone::clone)
                .filter(|i| on.below_horizon[*i] && !on_ranges.iter().any(|r| r.contains(i)))
                .count(),
            ReferenceRequest::Load { .. } => 0,
        };
    if below > 0 {
        warnings.push(format!("{below} spectra were taken with the target below the horizon."));
    }
    let (sky, model_k, reference_line_k) = match &request.pack {
        None => {
            // T_ref = 0 then: the line in a sky or same-recording reference is not taken out.
            if !is_load {
                warnings.push(NO_PACK_REFERENCE_WARNING.to_string());
            }
            (None, None, None)
        }
        Some(name) => {
            let (cube, sha256) = packs.load_hi_cube_with_sha(name)?;
            let (beam, pack_fwhm) = (on.beam_fwhm_deg(), cube.header.resolution.fwhm_deg);
            let kernel = smoothing_kernel_deg(&cube, beam);
            if pack_fwhm >= beam {
                warnings.push(COARSE_PACK_WARNING.to_string());
            } else if kernel.is_none() {
                warnings.push(format!(
                    "The data pack's grid is too coarse to smooth it to the beam; the model has the pack's resolution ({pack_fwhm:.2}°) instead of the beam's ({beam:.2}°)."
                ));
            }
            let model = on.expected_profile(&cube, &on_ranges, p.eta);
            let line = (!is_load).then(|| ref_rec.expected_profile(&cube, &ref_ranges, p.eta));
            let header = &cube.header;
            let effective_fwhm_deg = if kernel.is_some() { beam } else { pack_fwhm };
            let info = SkyInfo {
                name: header.name.clone(),
                version: header.version,
                sha256,
                effective_fwhm_deg,
                attribution: header.source.attribution.clone(),
            };
            (Some(info), Some(model), line)
        }
    };

    let window = match (p.line_window_kms, &model_k) {
        (Some([lo, hi]), _) => (lo, hi),
        (None, Some(model)) => processing::line_window(model, p.eta).ok_or_else(|| {
            CommandError::Message("Enter a line window: the data pack has no T_B above 0.5 K in this direction.".into())
        })?,
        (None, None) => return fail("Enter a line window: no data pack is selected to find it."),
    };

    let direction = on.mean_direction(&on_ranges);
    let reference_direction = (!is_load).then(|| ref_rec.mean_direction(&ref_ranges));
    let reference = match &request.reference {
        ReferenceRequest::Sky { .. } => {
            Reference::Sky { rec: ref_rec.recording(), ranges: ref_ranges, line_k: reference_line_k.clone() }
        }
        ReferenceRequest::Load { t_sys_load_k, .. } => {
            Reference::Load { rec: ref_rec.recording(), ranges: ref_ranges, t_sys_load_k: *t_sys_load_k }
        }
        ReferenceRequest::Same { .. } => {
            Reference::SameRecording { ranges: ref_ranges, line_k: reference_line_k.clone() }
        }
    };
    let (hot_rec, cold_rec);
    let calibration = match &request.calibration {
        CalibrationRequest::Manual { t_sys_k } => Calibration::Manual { t_sys_k: *t_sys_k },
        CalibrationRequest::YFactor { hot, cold, t_hot_k, t_cold_k } => {
            hot_rec = Loaded::read(store, &hot.id, "hot load")?;
            cold_rec = Loaded::read(store, &cold.id, "cold sky")?;
            check_integration(&on, &hot_rec, "hot load")?;
            check_integration(&on, &cold_rec, "cold sky")?;
            Calibration::YFactor {
                hot: (hot_rec.recording(), hot_rec.ranges(&hot.ranges, "hot load")?),
                cold: (cold_rec.recording(), cold_rec.ranges(&cold.ranges, "cold sky")?),
                t_hot_k: *t_hot_k,
                t_cold_k: *t_cold_k,
            }
        }
        CalibrationRequest::Fit => match &model_k {
            Some(model) => Calibration::FitReference { model_k: model.clone() },
            None => return fail(FIT_NEEDS_PACK),
        },
    };
    let params = Params {
        mask_k: p.mask_k,
        mask_window: p.mask_window as usize,
        baseline_degree: p.baseline_degree,
        line_window_kms: Some(window),
        eta: p.eta,
        galactic_l_deg: direction.l_deg,
        r0_kpc: p.r0_kpc,
        v0_kms: p.v0_kms,
        integration_s: on.meta.format.integration_s,
        tangent_smoothing_kms: p.tangent_smoothing_kms,
    };
    let result = processing::process(&on.recording(), &on_ranges, &reference, &calibration, &params).map_err(failed)?;
    let (model_t_b_on_grid, residual_rms_k) = match &model_k {
        Some(model) => {
            let (grid, rms) = processing::model_residual(&result, model, p.eta);
            (Some(grid), rms)
        }
        None => (None, None),
    };

    Ok(ProcessResponse {
        result,
        on_ranges: pairs(&on_ranges),
        direction,
        reference_direction,
        beam_fwhm_deg: on.beam_fwhm_deg(),
        sky,
        model_k,
        reference_line_k,
        model_t_b_on_grid,
        residual_rms_k,
        warnings,
    })
}

/// Processes and writes `processing.json`.
pub fn process_and_save(
    store: &Store,
    packs: &PacksState,
    request: ProcessRequest,
) -> Result<ProcessResponse, CommandError> {
    let response = process(store, packs, &request)?;
    Ok(save(store, request, response))
}

/// Writes `processing.json` and returns the response. A file that cannot be written, or would not
/// read back as computed, is not written and the response carries a warning, so the result is not lost.
fn save(store: &Store, request: ProcessRequest, response: ProcessResponse) -> ProcessResponse {
    let file = ProcessingFile {
        schema_version: SCHEMA_VERSION,
        app_version: APP_VERSION.to_string(),
        processed_at: OffsetDateTime::now_utc().format(&Rfc3339).expect("RFC 3339 formatting"),
        request,
        response,
    };
    let not_saved = |e: &dyn std::fmt::Display| format!("The result could not be saved in processing.json: {e}");
    // JSON has no NaN or infinity (serde writes null), so a non-finite float anywhere in the file is
    // exactly what keeps it from reading back equal to what was computed.
    let warning = match serde_json::to_vec_pretty(&file) {
        Ok(json) if serde_json::from_slice::<ProcessingFile>(&json).ok().as_ref() != Some(&file) => {
            Some(NON_FINITE.to_string())
        }
        Ok(json) => store.write_processing(&file.request.id, &json).err().map(|e| not_saved(&e)),
        Err(e) => Some(not_saved(&e)),
    };
    let mut response = file.response;
    response.warnings.extend(warning);
    response
}

/// `processing.json` of a stored observation; `None` when it has none or the file is damaged.
pub fn read(store: &Store, id: &str) -> Result<Option<ProcessingFile>, CommandError> {
    let bytes = match store.read_processing(id) {
        Ok(Some(bytes)) => bytes,
        Ok(None) => return Ok(None),
        Err(error @ (StoreError::InvalidId | StoreError::NotFound)) => return Err(error.into()),
        Err(error) => {
            eprintln!("Cannot read processing.json of {id}: {error}");
            return Ok(None);
        }
    };
    match serde_json::from_slice::<ProcessingFile>(&bytes) {
        Ok(file) if file.schema_version == SCHEMA_VERSION => Ok(Some(file)),
        Ok(file) => {
            eprintln!("Ignoring processing.json of {id}: unknown schema version {}", file.schema_version);
            Ok(None)
        }
        Err(error) => {
            eprintln!("Ignoring the damaged processing.json of {id}: {error}");
            Ok(None)
        }
    }
}

/// One point of the rotation curve: an observation's stored tangent result, with R and V for the
/// constants asked for.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TangentPoint {
    pub id: String,
    pub target_name: String,
    pub started_at: String,
    /// Origin of the spectra; a synthetic recording is simulated, not a measurement.
    pub source: SourceKind,
    /// The data pack whose sky a synthetic recording simulated; `None` for other recordings.
    pub sky: Option<PackSky>,
    /// Mean direction of the ON spectra; its l is the one of the tangent point.
    pub l_deg: f64,
    pub b_deg: f64,
    /// Terminal velocity v_t from the edge fit (km/s).
    pub v_max_kms: f64,
    /// The threshold crossing, for comparison (km/s).
    pub threshold_v_kms: f64,
    pub smoothing_kms: f64,
    pub threshold_k: f64,
    /// R0·sin l (kpc).
    pub r_kpc: f64,
    /// v_t + V0·sin l (km/s).
    pub v_kms: f64,
}

/// Every local observation whose `processing.json` holds a tangent result, sorted by R, with
/// R = R0·sin l and V = v_t + V0·sin l recomputed for `r0_kpc` and `v0_kms`, so that all points use
/// one set of constants. Damaged files, runs without a tangent and observations marked invalid in the
/// cloud (the invalidation kept in `sync.json`, whichever server it came from) are skipped.
pub fn tangents(store: &Store, r0_kpc: f64, v0_kms: f64) -> Result<Vec<TangentPoint>, CommandError> {
    if !([r0_kpc, v0_kms].iter().all(|v| v.is_finite() && *v > 0.0)) {
        return fail("R0 and V0 must be finite numbers greater than zero.");
    }
    let mut points: Vec<TangentPoint> = (store.list()?.observations.into_iter())
        .filter(|observation| observation.sync.as_ref().is_none_or(|sync| sync.invalidation.is_none()))
        .filter_map(|observation| {
            let response = read(store, &observation.meta.id).ok().flatten()?.response;
            let tangent = response.result.tangent?;
            let Direction { l_deg, b_deg } = response.direction;
            let sin_l = l_deg.to_radians().sin();
            Some(TangentPoint {
                id: observation.meta.id,
                target_name: observation.meta.target_name,
                started_at: observation.meta.started_at,
                source: observation.meta.source,
                sky: observation.meta.synthetic.and_then(|synthetic| synthetic.sky),
                l_deg,
                b_deg,
                v_max_kms: tangent.v_max_kms,
                threshold_v_kms: tangent.threshold_v_kms,
                smoothing_kms: tangent.smoothing_kms,
                threshold_k: tangent.threshold_k,
                r_kpc: r0_kpc * sin_l,
                v_kms: tangent.v_max_kms + v0_kms * sin_l,
            })
        })
        .collect();
    points.sort_by(|a, b| a.r_kpc.total_cmp(&b.r_kpc));
    Ok(points)
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SuggestRequest {
    /// Installed `hi-cube` pack.
    pub pack: String,
    pub site: Site,
    /// Unix time (UTC seconds) the direction must be visible at.
    pub unix_s: f64,
    pub target_elevation_deg: f64,
    pub dish_diameter_m: f64,
    /// Rest frequency (Hz); the HI line when absent.
    #[serde(default)]
    pub rest_hz: Option<f64>,
}

/// Suggested sky reference direction; `None` when no direction qualifies.
pub fn suggest(packs: &PacksState, request: &SuggestRequest) -> Result<Option<ReferenceSuggestion>, CommandError> {
    let rest_hz = request.rest_hz.unwrap_or(HI_REST_HZ);
    let (site, finite) = (&request.site, |v: f64| v.is_finite());
    if !(finite(site.latitude_deg) && finite(site.longitude_deg) && finite(request.unix_s)) {
        return fail("The site and time must be finite numbers.");
    }
    if !(finite(request.target_elevation_deg) && (-90.0..=90.0).contains(&request.target_elevation_deg)) {
        return fail("The target elevation must be between −90° and 90°.");
    }
    if !(0.3..=100.0).contains(&request.dish_diameter_m) {
        return fail("Dish diameter must be between 0.3 and 100 meters.");
    }
    if !(MIN_CENTER_HZ..=MAX_CENTER_HZ).contains(&rest_hz) {
        return fail("Rest frequency must be 24 MHz to 2.2 GHz.");
    }
    let cube = packs.load_hi_cube(&request.pack)?;
    let beam = beam_fwhm_deg(request.dish_diameter_m, rest_hz);
    Ok(suggest_reference(&cube, site, request.unix_s, request.target_elevation_deg, beam))
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SameReferenceRequest {
    pub id: String,
    pub on_ranges: Vec<SpectrumRange>,
    /// Narrows the ON ranges as in [`process`] before the window is chosen; absent or `None` for none.
    #[serde(default)]
    pub target: Option<Direction>,
    pub pack: Option<String>,
    /// Length of the reference window (s); 600 when absent.
    #[serde(default)]
    pub duration_s: Option<f64>,
}

/// The default reference of a fixed (drift) recording: one window of `duration_s` outside the ON
/// ranges (after the target selection, if any) where the pack's hydrogen is weakest (see
/// [`Loaded::weakest_outside`]).
pub fn suggest_same_reference(
    store: &Store,
    packs: &PacksState,
    request: &SameReferenceRequest,
) -> Result<Vec<SpectrumRange>, CommandError> {
    let Some(name) = &request.pack else { return fail(SAME_NEEDS_PACK) };
    let duration = request.duration_s.unwrap_or(SAME_REFERENCE_S);
    if !(duration.is_finite() && duration > 0.0) {
        return fail("The reference duration must be greater than zero.");
    }
    let on = Loaded::read(store, &request.id, "ON")?;
    if on.meta.pointing.mode != MountMode::Fixed {
        return fail("A same-recording reference by hydrogen applies to fixed (drift) recordings only.");
    }
    let mut on_ranges = on.ranges(&request.on_ranges, "ON")?;
    if let Some(target) = request.target {
        on_ranges = on.near(&on_ranges, target)?;
    }
    let cube = packs.load_hi_cube(name)?;
    let len = ((duration / on.meta.format.integration_s).round() as usize).max(1);
    Ok(pairs(&[on.weakest_outside(&cube, &on_ranges, len)?]))
}

#[tauri::command]
pub async fn reference_suggest<R: Runtime>(
    app: AppHandle<R>,
    request: SuggestRequest,
) -> Result<Option<ReferenceSuggestion>, CommandError> {
    tauri::async_runtime::spawn_blocking(move || suggest(&app.state::<PacksState>(), &request))
        .await
        .map_err(|e| CommandError::Message(format!("The search stopped unexpectedly: {e}")))?
}

#[tauri::command]
pub async fn processing_suggest_same_reference<R: Runtime>(
    app: AppHandle<R>,
    request: SameReferenceRequest,
) -> Result<Vec<SpectrumRange>, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        suggest_same_reference(app.state::<ObserveState>().store(), &app.state::<PacksState>(), &request)
    })
    .await
    .map_err(|e| CommandError::Message(format!("The search stopped unexpectedly: {e}")))?
}

/// Runs the processing off the async runtime; it reads whole recordings.
#[tauri::command]
pub async fn process_observation<R: Runtime>(
    app: AppHandle<R>,
    request: ProcessRequest,
) -> Result<ProcessResponse, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        process_and_save(app.state::<ObserveState>().store(), &app.state::<PacksState>(), request)
    })
    .await
    .map_err(|e| CommandError::Message(format!("Processing stopped unexpectedly: {e}")))?
}

/// Saves the processing screen's CSV (built by the interface from the shown run) through a save
/// dialog. Returns the saved path, or `None` if the dialog is canceled.
#[tauri::command]
pub async fn processing_export_csv<R: Runtime>(
    app: AppHandle<R>,
    file_name: String,
    csv: String,
) -> Result<Option<String>, String> {
    crate::commands::save_csv(&app, "Save processed profile", &file_name, &csv)
}

/// Saves the rotation curve's CSV (built by the interface) through a save dialog, as
/// [`processing_export_csv`].
#[tauri::command]
pub async fn processing_tangents_export_csv<R: Runtime>(
    app: AppHandle<R>,
    file_name: String,
    csv: String,
) -> Result<Option<String>, String> {
    crate::commands::save_csv(&app, "Save rotation curve", &file_name, &csv)
}

/// The rotation curve's points; reads every local `processing.json`, so off the async runtime.
#[tauri::command]
pub async fn processing_tangents<R: Runtime>(
    app: AppHandle<R>,
    r0_kpc: f64,
    v0_kms: f64,
) -> Result<Vec<TangentPoint>, CommandError> {
    tauri::async_runtime::spawn_blocking(move || tangents(app.state::<ObserveState>().store(), r0_kpc, v0_kms))
        .await
        .map_err(|e| CommandError::Message(format!("Reading the rotation curve stopped unexpectedly: {e}")))?
}

#[tauri::command]
pub fn processing_get(state: State<'_, ObserveState>, id: String) -> Result<Option<ProcessingFile>, CommandError> {
    read(state.store(), &id)
}

#[cfg(test)]
#[path = "processing_cmd_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "processing_acceptance_tests.rs"]
mod acceptance_tests;
