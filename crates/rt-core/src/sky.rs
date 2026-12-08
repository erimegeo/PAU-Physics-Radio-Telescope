//! Beam-convolved HI sky: the brightness temperature profile a dish sees toward a direction, from an
//! HI data pack.
//!
//! The dish's main beam is taken as a circular Gaussian of FWHM θ_b = k·λ/D (see
//! [`BEAMWIDTH_FACTOR_DEG`]). A pack is the sky already convolved to its resolution θ_p (Gaussian),
//! so convolving it with a Gaussian kernel of FWHM √(θ_b² − θ_p²) gives the sky at θ_b (Gaussian
//! widths add in quadrature).

use crate::constants::{BEAMWIDTH_FACTOR_DEG, C};
use crate::pack::HiCube;
use crate::processing::Profile;
use crate::sphere::smooth_point;

/// A beam profile is recomputed once the beam has moved more than this from where it was last
/// computed (deg); far below the 3.7 deg beam of a 4 m dish. Used by the synthetic source and the
/// processing's sky model alike.
pub const PROFILE_STEP_DEG: f64 = 0.1;

/// Half-power beam width θ_b = k·λ/D (deg) of a dish of `diameter_m` at `rest_hz`.
pub fn beam_fwhm_deg(diameter_m: f64, rest_hz: f64) -> f64 {
    BEAMWIDTH_FACTOR_DEG * (C / rest_hz) / diameter_m
}

#[derive(Debug, Clone, PartialEq)]
pub struct SkyProfile {
    /// Brightness temperature T_B (K) on the pack's velocity axis (LSRK, radio convention).
    pub profile: Profile,
    /// Angular resolution of `profile` (deg): the beam, or the pack's own (see [`beam_profile`]).
    pub effective_fwhm_deg: f64,
}

/// The pack's T_B profile toward (`l_deg`, `b_deg`) as a beam of `beam_fwhm_deg` sees it.
///
/// With kernel FWHM √(max(θ_b² − θ_p², 0)) and σ_k = FWHM / (2√(2 ln 2)):
/// - σ_k at least the grid step h = max(|Δl|, |Δb|): the pack smoothed with the kernel on the
///   sphere ([`smooth_point`]); the result has the beam's resolution.
/// - otherwise the pack is as coarse as or coarser than the beam (no kernel), or the kernel is too
///   narrow for a discrete sum on this grid: the pack is interpolated bilinearly in (l, b) between
///   the four surrounding grid points, without a kernel, and the result keeps the pack's
///   resolution θ_p. A coarse pack then gives a smoother sky than the dish would see.
pub fn beam_profile(cube: &HiCube, l_deg: f64, b_deg: f64, beam_fwhm_deg: f64) -> SkyProfile {
    let header = &cube.header;
    let (values, effective_fwhm_deg) = match smoothing_kernel_deg(cube, beam_fwhm_deg) {
        Some(kernel) => {
            (smooth_point(&header.grid, |ib, il| cube.spectrum(ib, il), l_deg, b_deg, kernel), beam_fwhm_deg)
        }
        None => (bilinear(cube, l_deg, b_deg), header.resolution.fwhm_deg),
    };
    let profile = Profile { v0_kms: header.velocity.v0_kms, dv_kms: header.velocity.dv_kms, values };
    SkyProfile { profile, effective_fwhm_deg }
}

/// FWHM of the kernel [`beam_profile`] smooths the pack with for this beam (deg), √(θ_b² − θ_p²);
/// `None` when it interpolates at the pack's resolution instead: the pack is as coarse as the beam or
/// coarser, or σ_k is below the grid step.
pub fn smoothing_kernel_deg(cube: &HiCube, beam_fwhm_deg: f64) -> Option<f64> {
    let (grid, pack_fwhm) = (&cube.header.grid, cube.header.resolution.fwhm_deg);
    let kernel = (beam_fwhm_deg.powi(2) - pack_fwhm.powi(2)).max(0.0).sqrt();
    let sigma = kernel / (2.0 * (2.0 * std::f64::consts::LN_2).sqrt());
    (sigma >= grid.dl_deg.abs().max(grid.db_deg.abs())).then_some(kernel)
}

/// Bilinear interpolation of the cube's spectra in (l, b): longitude wraps around 360 deg, latitude
/// is clamped to the outermost rows.
fn bilinear(cube: &HiCube, l_deg: f64, b_deg: f64) -> Vec<f64> {
    let g = &cube.header.grid;
    let x = ((l_deg - g.l0_deg) / g.dl_deg).rem_euclid(g.nl as f64);
    let y = ((b_deg - g.b0_deg) / g.db_deg).clamp(0.0, (g.nb - 1) as f64);
    // rem_euclid can round up to nl itself, hence the % nl.
    let (il, ib) = (x.floor() as usize % g.nl, (y.floor() as usize).min(g.nb.saturating_sub(2)));
    let (fl, fb) = (x - x.floor(), y - ib as f64);
    let (il1, ib1) = ((il + 1) % g.nl, (ib + 1).min(g.nb - 1));
    let mut out = vec![0.0; cube.header.velocity.nv];
    for (row, col, w) in
        [(ib, il, (1.0 - fl) * (1.0 - fb)), (ib, il1, fl * (1.0 - fb)), (ib1, il, (1.0 - fl) * fb), (ib1, il1, fl * fb)]
    {
        if w != 0.0 {
            for (o, &v) in out.iter_mut().zip(&cube.spectrum(row, col)) {
                *o += w * f64::from(v);
            }
        }
    }
    out
}

#[cfg(test)]
#[path = "sky_tests.rs"]
pub(crate) mod tests;
