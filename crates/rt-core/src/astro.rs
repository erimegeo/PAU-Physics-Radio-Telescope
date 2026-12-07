//! Positions of radio sources for the pointing helper: time scales, equatorial, galactic and
//! horizontal coordinates, the Sun, source transits and the velocity correction to the LSR.
//!
//! | Quantity | Source | Tag |
//! |---|---|---|
//! | Mean sidereal time | Meeus, Astronomical Algorithms, eq. 12.4 | C |
//! | Precession J2000 to date | Meeus ch. 21 (IAU 1976 angles) | C |
//! | Sun, low precision | Meeus ch. 25 | C |
//! | ICRS to galactic matrix | Hipparcos (ESA SP-1200, vol. 1, eq. 1.5.11) | C |
//! | Solar motion w.r.t. the LSRK | 20 km/s toward B1900 RA 270°, Dec +30°, as the J2000 vector used by astropy's `LSRK` | C |
//!
//! Accuracy is about 0.01° for positions and 0.05 km/s for the LSR correction against astropy.
//! There is no refraction, nutation, aberration or polar motion, and UT1 is taken as UTC. Equatorial
//! coordinates are J2000 (ICRS); azimuth runs from north through east.

use crate::observation::Site;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Equatorial {
    pub ra_deg: f64,
    pub dec_deg: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Galactic {
    pub l_deg: f64,
    pub b_deg: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Horizontal {
    pub az_deg: f64,
    pub el_deg: f64,
}

/// A source crossing the local meridian at its highest point.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Transit {
    pub jd: f64,
    pub elevation_deg: f64,
}

type Vec3 = [f64; 3];
type Mat3 = [Vec3; 3];

/// Sidereal degrees per solar day.
const SIDEREAL_DEG_PER_DAY: f64 = 360.985_647_366_29;
/// Mean orbital speed of the Earth, k = n·a (km/s).
const EARTH_ORBITAL_KMS: f64 = 29.7847;
/// Equatorial rotation speed of the Earth (km/s).
const EARTH_ROTATION_KMS: f64 = 0.465_101;
/// Sun's velocity w.r.t. the LSRK in ICRS axes (km/s), astropy's `LSRK` definition.
const SOLAR_MOTION_KMS: Vec3 = [0.289_997_06, -17.317_269_77, 10.001_411_99];
/// ICRS to galactic rotation (Hipparcos).
const GALACTIC: Mat3 = [
    [-0.054_875_560_416_215_4, -0.873_437_090_234_885, -0.483_835_015_548_713_2],
    [0.494_109_427_875_583_7, -0.444_829_629_960_011_2, 0.746_982_244_497_219],
    [-0.867_666_149_019_004_7, -0.198_076_373_431_201_5, 0.455_983_776_175_066_9],
];

fn unit(ra_deg: f64, dec_deg: f64) -> Vec3 {
    let (ra, dec) = (ra_deg.to_radians(), dec_deg.to_radians());
    [dec.cos() * ra.cos(), dec.cos() * ra.sin(), dec.sin()]
}

fn angles(v: Vec3) -> (f64, f64) {
    (v[1].atan2(v[0]).to_degrees().rem_euclid(360.0), v[2].atan2(v[0].hypot(v[1])).to_degrees())
}

fn mul(m: &Mat3, v: Vec3) -> Vec3 {
    m.map(|r| r[0] * v[0] + r[1] * v[1] + r[2] * v[2])
}

fn transpose(m: &Mat3) -> Mat3 {
    std::array::from_fn(|i| std::array::from_fn(|j| m[j][i]))
}

fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// Julian centuries since J2000.
fn centuries(jd: f64) -> f64 {
    (jd - 2_451_545.0) / 36525.0
}

/// Precession matrix from J2000 to the mean equator and equinox of date (Meeus 21.2).
fn precession(jd: f64) -> Mat3 {
    let t = centuries(jd);
    let arcsec = |a: f64| (a / 3600.0).to_radians();
    let zeta = arcsec(2306.2181 * t + 0.30188 * t * t + 0.017998 * t.powi(3));
    let z = arcsec(2306.2181 * t + 1.09468 * t * t + 0.018203 * t.powi(3));
    let theta = arcsec(2004.3109 * t - 0.42665 * t * t - 0.041833 * t.powi(3));
    let (cz, sz, cx, sx, ct, st) = (z.cos(), z.sin(), zeta.cos(), zeta.sin(), theta.cos(), theta.sin());
    [
        [cx * ct * cz - sx * sz, -sx * ct * cz - cx * sz, -st * cz],
        [cx * ct * sz + sx * cz, -sx * ct * sz + cx * cz, -st * sz],
        [cx * st, -sx * st, ct],
    ]
}

/// Julian date of a Unix time (UTC seconds).
pub fn julian_date(unix_s: f64) -> f64 {
    unix_s / 86400.0 + 2_440_587.5
}

/// Local mean sidereal time in degrees, [0, 360), for east-positive longitude.
pub fn lst_deg(jd: f64, lon_deg: f64) -> f64 {
    let t = centuries(jd);
    let gmst =
        280.460_618_37 + SIDEREAL_DEG_PER_DAY * (jd - 2_451_545.0) + 0.000_387_933 * t * t - t.powi(3) / 38_710_000.0;
    (gmst + lon_deg).rem_euclid(360.0)
}

/// J2000 equatorial to horizontal coordinates, without refraction.
pub fn to_horizontal(e: Equatorial, site: &Site, jd: f64) -> Horizontal {
    let (ra, dec) = angles(mul(&precession(jd), unit(e.ra_deg, e.dec_deg)));
    let h = (lst_deg(jd, site.longitude_deg) - ra).to_radians();
    let (dec, lat) = (dec.to_radians(), site.latitude_deg.to_radians());
    let el = (lat.sin() * dec.sin() + lat.cos() * dec.cos() * h.cos()).asin();
    let az = (-dec.cos() * h.sin()).atan2(dec.sin() * lat.cos() - dec.cos() * h.cos() * lat.sin());
    Horizontal { az_deg: az.to_degrees().rem_euclid(360.0), el_deg: el.to_degrees() }
}

/// Inverse of [`to_horizontal`].
pub fn to_equatorial(h: Horizontal, site: &Site, jd: f64) -> Equatorial {
    let (az, el, lat) = (h.az_deg.to_radians(), h.el_deg.to_radians(), site.latitude_deg.to_radians());
    let dec = (lat.sin() * el.sin() + lat.cos() * el.cos() * az.cos()).asin();
    let hour = (-az.sin() * el.cos()).atan2(el.sin() * lat.cos() - el.cos() * az.cos() * lat.sin());
    let ra = lst_deg(jd, site.longitude_deg) - hour.to_degrees();
    let (ra, dec) = angles(mul(&transpose(&precession(jd)), unit(ra, dec.to_degrees())));
    Equatorial { ra_deg: ra, dec_deg: dec }
}

pub fn to_galactic(e: Equatorial) -> Galactic {
    let (l, b) = angles(mul(&GALACTIC, unit(e.ra_deg, e.dec_deg)));
    Galactic { l_deg: l, b_deg: b }
}

pub fn galactic_to_equatorial(g: Galactic) -> Equatorial {
    let (ra, dec) = angles(mul(&transpose(&GALACTIC), unit(g.l_deg, g.b_deg)));
    Equatorial { ra_deg: ra, dec_deg: dec }
}

/// Orbital elements of the Sun's apparent path at `jd` (Meeus ch. 25): true longitude (deg, mean
/// equinox of date, without aberration), true anomaly (deg), eccentricity and mean obliquity (deg).
fn sun_orbit(jd: f64) -> (f64, f64, f64, f64) {
    let t = centuries(jd);
    let l0 = 280.46646 + 36000.76983 * t + 0.0003032 * t * t;
    let m = (357.52911 + 35999.05029 * t - 0.0001537 * t * t).to_radians();
    let e = 0.016708634 - 0.000042037 * t;
    let c =
        (1.914602 - 0.004817 * t) * m.sin() + (0.019993 - 0.000101 * t) * (2.0 * m).sin() + 0.000289 * (3.0 * m).sin();
    (l0 + c, m.to_degrees() + c, e, 23.439291 - 0.0130042 * t)
}

/// Apparent position of the Sun, J2000 equatorial.
pub fn sun(jd: f64) -> Equatorial {
    let (true_lon, _, _, eps0) = sun_orbit(jd);
    let omega = (125.04 - 1934.136 * centuries(jd)).to_radians();
    let lon = (true_lon - 0.00569 - 0.00478 * omega.sin()).to_radians();
    let eps = (eps0 + 0.00256 * omega.cos()).to_radians();
    let date = [lon.cos(), eps.cos() * lon.sin(), eps.sin() * lon.sin()];
    let (ra, dec) = angles(mul(&transpose(&precession(jd)), date));
    Equatorial { ra_deg: ra, dec_deg: dec }
}

/// Angular distance between two directions (deg).
pub fn separation_deg(a: Equatorial, b: Equatorial) -> f64 {
    let (u, v) = (unit(a.ra_deg, a.dec_deg), unit(b.ra_deg, b.dec_deg));
    let cross = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    dot(cross, cross).sqrt().atan2(dot(u, v)).to_degrees()
}

/// Velocity of the observer w.r.t. the LSRK projected on the direction of the source (km/s), so
/// that v_LSR = v_topo + correction. It is the sum of the Earth's orbital motion (the Sun's
/// barycentric wobble, about 0.01 km/s, is ignored), the Earth's rotation and the Sun's motion
/// w.r.t. the LSRK; positive when the observer moves toward the source.
pub fn lsr_correction_kms(e: Equatorial, site: &Site, jd: f64) -> f64 {
    let n = unit(e.ra_deg, e.dec_deg);
    let (true_lon, nu, ecc, eps0) = sun_orbit(jd);
    // Earth's heliocentric velocity in the ecliptic of date from the radial and transverse parts.
    let theta = (true_lon + 180.0).to_radians();
    let k = EARTH_ORBITAL_KMS / (1.0 - ecc * ecc).sqrt();
    let (vr, vt) = (k * ecc * nu.to_radians().sin(), k * (1.0 + ecc * nu.to_radians().cos()));
    let ecl = [vr * theta.cos() - vt * theta.sin(), vr * theta.sin() + vt * theta.cos()];
    let eps = eps0.to_radians();
    let orbital = [ecl[0], ecl[1] * eps.cos(), ecl[1] * eps.sin()];
    let lst = lst_deg(jd, site.longitude_deg).to_radians();
    let spin = EARTH_ROTATION_KMS * site.latitude_deg.to_radians().cos();
    let rotation = [-spin * lst.sin(), spin * lst.cos(), 0.0];
    let of_date = [orbital[0] + rotation[0], orbital[1] + rotation[1], orbital[2] + rotation[2]];
    dot(mul(&transpose(&precession(jd)), of_date), n) + dot(SOLAR_MOTION_KMS, n)
}

/// The next upper culmination of a source at or after `jd_from` and its elevation.
pub fn next_transit(e: Equatorial, site: &Site, jd_from: f64) -> Transit {
    let mut jd = jd_from;
    // The right ascension of date drifts by far less than a second per day, so two passes suffice.
    for _ in 0..2 {
        let (ra, _) = angles(mul(&precession(jd), unit(e.ra_deg, e.dec_deg)));
        jd = jd_from + (ra - lst_deg(jd_from, site.longitude_deg)).rem_euclid(360.0) / SIDEREAL_DEG_PER_DAY;
    }
    Transit { jd, elevation_deg: to_horizontal(e, site, jd).el_deg }
}

#[cfg(test)]
#[path = "astro_tests.rs"]
mod tests;
