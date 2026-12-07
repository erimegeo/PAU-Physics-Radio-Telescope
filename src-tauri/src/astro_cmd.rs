//! Pointing helper command: the astronomy is in `rt_core::astro`; this module adds the IPC types,
//! input checks and the transit rule (a source that never rises has no transit).

use rt_core::astro::{self, Equatorial, Galactic, Horizontal};
use rt_core::observation::{MountMode, Site, TargetCoordinate, TargetFrame};
use rt_core::validation::FieldError;
use serde::{Deserialize, Serialize};

use crate::observe::CommandError;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PointingRequest {
    pub site: Site,
    pub mode: MountMode,
    pub azimuth_deg: f64,
    pub elevation_deg: f64,
    pub target: Option<TargetCoordinate>,
    /// Unix time (UTC seconds).
    pub unix_s: f64,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Direction {
    pub az_deg: f64,
    pub el_deg: f64,
    pub l_deg: f64,
    pub b_deg: f64,
    pub ra_deg: f64,
    pub dec_deg: f64,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TransitInfo {
    pub unix_s: f64,
    pub elevation_deg: f64,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PointingInfo {
    pub lst_deg: f64,
    /// Fixed mode: the entered azimuth and elevation; tracking mode: the target.
    pub current: Direction,
    pub sun_separation_deg: f64,
    pub below_horizon: bool,
    /// Next upper culmination of the target; `None` without a target or when it never rises.
    pub transit: Option<TransitInfo>,
    pub lsr_correction_kms: f64,
}

fn check(request: &PointingRequest) -> Vec<FieldError> {
    let finite_in = |v: f64, lo: f64, hi: f64| v.is_finite() && (lo..=hi).contains(&v);
    let mut errors = Vec::new();
    let mut bad = |field: &str, message: &str| errors.push(FieldError::new(field, message));
    if !finite_in(request.site.latitude_deg, -90.0, 90.0) {
        bad("site.latitudeDeg", "Latitude must be between −90 and 90 degrees.");
    }
    if !finite_in(request.site.longitude_deg, -180.0, 180.0) {
        bad("site.longitudeDeg", "Longitude must be between −180 and 180 degrees.");
    }
    if !request.azimuth_deg.is_finite() {
        bad("azimuthDeg", "Azimuth must be a number.");
    }
    if !finite_in(request.elevation_deg, -90.0, 90.0) {
        bad("elevationDeg", "Elevation must be between −90 and 90 degrees.");
    }
    if !finite_in(request.unix_s, -1e11, 1e11) {
        bad("unixS", "Time must be a finite number of seconds.");
    }
    match (&request.target, request.mode) {
        (Some(t), _) => {
            if !t.lon_deg.is_finite() {
                bad("target.lonDeg", "Longitude or right ascension must be a number.");
            }
            if !finite_in(t.lat_deg, -90.0, 90.0) {
                bad("target.latDeg", "Latitude or declination must be between −90 and 90 degrees.");
            }
        }
        (None, MountMode::Tracking) => bad("target", "Tracking mode requires a target coordinate."),
        (None, MountMode::Fixed) => {}
    }
    errors
}

fn target_equatorial(target: &TargetCoordinate) -> Equatorial {
    match target.frame {
        TargetFrame::Equatorial => Equatorial { ra_deg: target.lon_deg.rem_euclid(360.0), dec_deg: target.lat_deg },
        TargetFrame::Galactic => {
            astro::galactic_to_equatorial(Galactic { l_deg: target.lon_deg, b_deg: target.lat_deg })
        }
    }
}

/// Pointing summary; below-horizon, near-pole and never-rising targets are normal results.
pub fn pointing(request: &PointingRequest) -> Result<PointingInfo, Vec<FieldError>> {
    let errors = check(request);
    if !errors.is_empty() {
        return Err(errors);
    }
    let site = &request.site;
    let jd = astro::julian_date(request.unix_s);
    let target = request.target.as_ref().map(target_equatorial);

    let (equatorial, horizontal) = match (request.mode, target) {
        (MountMode::Tracking, Some(e)) => (e, astro::to_horizontal(e, site, jd)),
        _ => {
            let h = Horizontal { az_deg: request.azimuth_deg.rem_euclid(360.0), el_deg: request.elevation_deg };
            (astro::to_equatorial(h, site, jd), h)
        }
    };
    let galactic = astro::to_galactic(equatorial);
    let transit = target
        .map(|e| astro::next_transit(e, site, jd))
        .filter(|t| t.elevation_deg >= 0.0)
        .map(|t| TransitInfo { unix_s: (t.jd - 2_440_587.5) * 86_400.0, elevation_deg: t.elevation_deg });

    Ok(PointingInfo {
        lst_deg: astro::lst_deg(jd, site.longitude_deg),
        current: Direction {
            az_deg: horizontal.az_deg,
            el_deg: horizontal.el_deg,
            l_deg: galactic.l_deg,
            b_deg: galactic.b_deg,
            ra_deg: equatorial.ra_deg,
            dec_deg: equatorial.dec_deg,
        },
        sun_separation_deg: astro::separation_deg(equatorial, astro::sun(jd)),
        below_horizon: horizontal.el_deg < 0.0,
        transit,
        lsr_correction_kms: astro::lsr_correction_kms(equatorial, site, jd),
    })
}

#[tauri::command]
pub fn astro_pointing(request: PointingRequest) -> Result<PointingInfo, CommandError> {
    pointing(&request).map_err(CommandError::Fields)
}

#[cfg(test)]
mod tests {
    use super::*;

    const UNIX_S: f64 = 1_796_600_000.0;

    fn request(mode: MountMode, target: Option<TargetCoordinate>) -> PointingRequest {
        PointingRequest {
            site: Site { latitude_deg: 37.78, longitude_deg: 29.09, height_m: 350.0 },
            mode,
            azimuth_deg: 180.0,
            elevation_deg: 45.0,
            target,
            unix_s: UNIX_S,
        }
    }

    fn equatorial(ra: f64, dec: f64) -> Option<TargetCoordinate> {
        Some(TargetCoordinate { frame: TargetFrame::Equatorial, lon_deg: ra, lat_deg: dec })
    }

    #[test]
    fn never_rising_target_has_no_transit_and_no_error() {
        let info = pointing(&request(MountMode::Tracking, equatorial(10.0, -80.0))).unwrap();
        assert!(info.transit.is_none());
        assert!(info.below_horizon);
    }

    #[test]
    fn circumpolar_target_keeps_its_transit() {
        let info = pointing(&request(MountMode::Tracking, equatorial(10.0, 89.0))).unwrap();
        assert!(!info.below_horizon);
        let transit = info.transit.unwrap();
        assert!(transit.elevation_deg > 0.0 && transit.unix_s >= UNIX_S);
    }

    #[test]
    fn target_below_the_horizon_now_still_transits_later() {
        let site = request(MountMode::Tracking, None).site;
        // Opposite the local meridian on the equator: below the horizon now, rises later.
        let ra = astro::lst_deg(astro::julian_date(UNIX_S), site.longitude_deg) + 180.0;
        let info = pointing(&request(MountMode::Tracking, equatorial(ra.rem_euclid(360.0), 0.0))).unwrap();
        assert!(info.below_horizon && info.current.el_deg < 0.0);
        let transit = info.transit.unwrap();
        assert!(transit.elevation_deg > 40.0);
        assert!(
            (transit.unix_s - UNIX_S - 43_000.0).abs() < 1_000.0,
            "half a sidereal day: {}",
            transit.unix_s - UNIX_S
        );
    }

    #[test]
    fn fixed_mode_uses_the_entered_direction_and_tracking_the_target() {
        let target = equatorial(300.0, 40.0);
        let fixed = pointing(&request(MountMode::Fixed, target)).unwrap();
        assert_eq!((fixed.current.az_deg, fixed.current.el_deg), (180.0, 45.0));
        assert!((fixed.current.dec_deg - 40.0).abs() > 1e-3 || (fixed.current.ra_deg - 300.0).abs() > 1e-3);
        // The transit still belongs to the target.
        assert!(fixed.transit.is_some());

        let tracking = pointing(&request(MountMode::Tracking, target)).unwrap();
        assert!((tracking.current.ra_deg - 300.0).abs() < 1e-9 && (tracking.current.dec_deg - 40.0).abs() < 1e-9);
        assert_eq!(tracking.transit, fixed.transit);

        let no_target = pointing(&request(MountMode::Fixed, None)).unwrap();
        assert!(no_target.transit.is_none());
    }

    #[test]
    fn malformed_input_is_rejected() {
        let mut bad = request(MountMode::Fixed, None);
        bad.elevation_deg = f64::NAN;
        assert_eq!(pointing(&bad).unwrap_err()[0].field, "elevationDeg");
        assert_eq!(pointing(&request(MountMode::Tracking, None)).unwrap_err()[0].field, "target");
    }
}
