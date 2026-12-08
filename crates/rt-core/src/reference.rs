//! Suggested reference direction: where in the currently visible sky near the target's elevation
//! the pack's hydrogen is weakest, so a short off-source recording there makes a good bandpass
//! reference.

use serde::{Deserialize, Serialize};

use crate::astro::{self, Horizontal};
use crate::observation::Site;
use crate::pack::HiCube;
use crate::processing::Profile;
use crate::sky::beam_profile;

/// Column density per unit W in the optically thin limit, N_HI = 1.823 × 10¹⁸ · W cm⁻² with W in
/// K km/s (Dickey & Lockman 1990, ARA&A 28, 215).
pub const N_HI_PER_K_KMS: f64 = 1.823e18;

/// Azimuth step of the candidate grid (deg); 0 to 355.
const AZ_STEP_DEG: f64 = 5.0;
/// Elevation step of the candidate grid (deg).
const EL_STEP_DEG: f64 = 2.0;
/// Candidates are within this of the target's elevation (deg).
const EL_WINDOW_DEG: f64 = 10.0;
/// Lowest candidate elevation (deg): keeps the reference out of the ground and the worst atmosphere.
/// A choice of this software, not from the spec.
const EL_MIN_DEG: f64 = 10.0;
const EL_MAX_DEG: f64 = 85.0;
/// The direction must still be this high after [`TRACK_S`] while tracked (deg).
const EL_AFTER_TRACK_DEG: f64 = 10.0;
const TRACK_S: f64 = 900.0;

/// W = ∫T_B dv (K km/s) of a profile, trapezoid rule over its velocity axis; the step's size only,
/// so a descending axis gives the same W.
pub fn velocity_integral(profile: &Profile) -> f64 {
    let v = &profile.values;
    match (v.first(), v.last()) {
        (Some(first), Some(last)) => profile.dv_kms.abs() * (v.iter().sum::<f64>() - 0.5 * (first + last)),
        _ => 0.0,
    }
}

/// N_HI (cm⁻²) for W (K km/s), optically thin.
pub fn column_density_cm2(w_k_kms: f64) -> f64 {
    N_HI_PER_K_KMS * w_k_kms
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceSuggestion {
    pub az_deg: f64,
    pub el_deg: f64,
    pub l_deg: f64,
    pub b_deg: f64,
    /// ∫T_B dv of the beam-convolved profile (K km/s).
    pub w_k_kms: f64,
    /// Optically thin column density (cm⁻²).
    pub n_hi_cm2: f64,
}

/// Galactic (l, b) of a horizontal direction at `jd`.
pub fn galactic_of(site: &Site, az_deg: f64, el_deg: f64, jd: f64) -> (f64, f64) {
    let g = astro::to_galactic(astro::to_equatorial(Horizontal { az_deg, el_deg }, site, jd));
    (g.l_deg, g.b_deg)
}

/// The visible direction with the smallest W among azimuths 0° to 355° in 5° steps and elevations
/// from max(target − 10°, 10°) to min(target + 10°, 85°) in 2° steps, that is still at least 10°
/// above the horizon 15 minutes later. `None` when no candidate qualifies.
pub fn suggest_reference(
    cube: &HiCube,
    site: &Site,
    unix_s: f64,
    target_elevation_deg: f64,
    beam_fwhm_deg: f64,
) -> Option<ReferenceSuggestion> {
    let (jd, jd_later) = (astro::julian_date(unix_s), astro::julian_date(unix_s + TRACK_S));
    let (lo, hi) = (
        (target_elevation_deg - EL_WINDOW_DEG).max(EL_MIN_DEG),
        (target_elevation_deg + EL_WINDOW_DEG).min(EL_MAX_DEG),
    );
    let mut best: Option<ReferenceSuggestion> = None;
    let mut az = 0.0;
    while az < 360.0 {
        let mut el = lo;
        while el <= hi + 1e-9 {
            let e = astro::to_equatorial(Horizontal { az_deg: az, el_deg: el }, site, jd);
            if astro::to_horizontal(e, site, jd_later).el_deg >= EL_AFTER_TRACK_DEG {
                let g = astro::to_galactic(e);
                let w = velocity_integral(&beam_profile(cube, g.l_deg, g.b_deg, beam_fwhm_deg).profile);
                // A non-finite W (damaged pack) must not win the minimum.
                if w.is_finite() && best.is_none_or(|b| w < b.w_k_kms) {
                    best = Some(ReferenceSuggestion {
                        az_deg: az,
                        el_deg: el,
                        l_deg: g.l_deg,
                        b_deg: g.b_deg,
                        w_k_kms: w,
                        n_hi_cm2: column_density_cm2(w),
                    });
                }
            }
            el += EL_STEP_DEG;
        }
        az += AZ_STEP_DEG;
    }
    best
}

#[cfg(test)]
#[path = "reference_tests.rs"]
mod tests;
