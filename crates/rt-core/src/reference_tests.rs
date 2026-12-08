use super::*;
use crate::constants::HI_REST_HZ;
use crate::sky::{beam_fwhm_deg, tests::cube};

/// 2026-12-08 00:00 UTC.
const T0: f64 = 1_796_688_000.0;

fn beam() -> f64 {
    beam_fwhm_deg(4.0, HI_REST_HZ)
}

fn test_pack() -> HiCube {
    HiCube::parse(include_bytes!("../tests/fixtures/hi4pi-test.rtpack")).unwrap()
}

fn w_at(cube: &HiCube, l: f64, b: f64) -> f64 {
    velocity_integral(&beam_profile(cube, l, b, beam()).profile)
}

#[test]
fn trapezoid_integral_and_column_density() {
    let p = Profile { v0_kms: -10.0, dv_kms: 2.0, values: vec![1.0, 1.0, 1.0] };
    assert_eq!(velocity_integral(&p), 4.0);
    let p = Profile { v0_kms: 0.0, dv_kms: 1.0, values: vec![0.0, 2.0, 0.0] };
    assert_eq!(velocity_integral(&p), 2.0);
    assert_eq!(velocity_integral(&Profile { v0_kms: 0.0, dv_kms: 1.0, values: vec![] }), 0.0);
    // A descending velocity axis gives the same positive W, so the weakest direction still has the smallest.
    let p = Profile { v0_kms: 10.0, dv_kms: -2.0, values: vec![1.0, 1.0, 1.0] };
    assert_eq!(velocity_integral(&p), 4.0);
    // 100 K km/s is 1.823e20 cm^-2 (Dickey & Lockman 1990).
    assert!((column_density_cm2(100.0) / 1.823e20 - 1.0).abs() < 1e-12);
}

/// Against a brute-force minimum over the same candidate set, written with integer indices, on the
/// committed pack; and W at the suggestion does not exceed W at the target.
#[test]
fn matches_the_brute_force_minimum_on_the_test_pack() {
    let (cube, site) = (test_pack(), Site::default());
    for target_el in [20.0, 45.0, 80.0] {
        let got = suggest_reference(&cube, &site, T0, target_el, beam()).unwrap();
        let (jd, later) = (astro::julian_date(T0), astro::julian_date(T0 + 900.0));
        let (lo, hi) = ((target_el - 10.0f64).max(10.0), (target_el + 10.0f64).min(85.0));
        let mut min = f64::INFINITY;
        for i in 0..72 {
            for j in 0..=((hi - lo) / 2.0).floor() as usize {
                let (az, el) = (i as f64 * 5.0, lo + j as f64 * 2.0);
                let e = astro::to_equatorial(Horizontal { az_deg: az, el_deg: el }, &site, jd);
                if astro::to_horizontal(e, &site, later).el_deg >= 10.0 {
                    let g = astro::to_galactic(e);
                    min = min.min(w_at(&cube, g.l_deg, g.b_deg));
                }
            }
        }
        assert_eq!(got.w_k_kms, min, "target el {target_el}");
        assert!((lo..=hi).contains(&got.el_deg) && got.az_deg % 5.0 == 0.0 && (got.el_deg - lo) % 2.0 == 0.0);
        assert_eq!(got.n_hi_cm2, 1.823e18 * got.w_k_kms);
        // The reported (l, b) is the direction's, and W is that direction's.
        assert_eq!((got.l_deg, got.b_deg), galactic_of(&site, got.az_deg, got.el_deg, jd));
        assert_eq!(got.w_k_kms, w_at(&cube, got.l_deg, got.b_deg));
        // The target's own direction (here toward az 150) is no weaker than the suggestion.
        let (l, b) = galactic_of(&site, 150.0, target_el, jd);
        let target_w = w_at(&cube, l, b);
        assert!(got.w_k_kms <= target_w, "W {} vs target {target_w}", got.w_k_kms);
    }
}

fn dist(l1: f64, b1: f64, l2: f64, b2: f64) -> f64 {
    let (l1, b1, l2, b2) = (l1.to_radians(), b1.to_radians(), l2.to_radians(), b2.to_radians());
    (b1.sin() * b2.sin() + b1.cos() * b2.cos() * (l1 - l2).cos()).clamp(-1.0, 1.0).acos().to_degrees()
}

/// The weakest hydrogen of the whole candidate set lies where a low western direction is about to set:
/// the unconstrained minimum is a direction that is under 10 deg 15 minutes later, and the suggestion
/// is another one that stays up (so the test fails when the 15-minute check is removed).
#[test]
fn skips_directions_that_set_within_15_minutes() {
    let site = Site::default();
    let (jd, later) = (astro::julian_date(T0), astro::julian_date(T0 + 900.0));
    let el_after = |az: f64, el: f64| {
        let e = astro::to_equatorial(Horizontal { az_deg: az, el_deg: el }, &site, jd);
        astro::to_horizontal(e, &site, later).el_deg
    };
    // A candidate (target elevation 12 deg: band 10..22 deg) that sets within 15 minutes.
    let (az, el) = (0..72)
        .map(|i| (i as f64 * 5.0, 10.0))
        .find(|&(az, el)| el_after(az, el) < 10.0)
        .expect("a low direction sets within 15 minutes");
    let (hole_l, hole_b) = galactic_of(&site, az, el, jd);
    let c = cube(1.0, 1.0, 4, |l, b, _| 60.0 - 50.0 * (-dist(l, b, hole_l, hole_b).powi(2) / 50.0).exp());

    // Unconstrained minimum over the same candidates.
    let mut best = (f64::INFINITY, 0.0, 0.0);
    for i in 0..72 {
        for j in 0..=6 {
            let (az, el) = (i as f64 * 5.0, 10.0 + j as f64 * 2.0);
            let (l, b) = galactic_of(&site, az, el, jd);
            let w = w_at(&c, l, b);
            if w < best.0 {
                best = (w, az, el);
            }
        }
    }
    assert!(el_after(best.1, best.2) < 10.0, "the unconstrained minimum {best:?} does not set");

    let got = suggest_reference(&c, &site, T0, 12.0, beam()).unwrap();
    assert!(got.w_k_kms > best.0);
    assert!(el_after(got.az_deg, got.el_deg) >= 10.0);
}

#[test]
fn no_candidate_below_the_horizon_or_too_high() {
    let (cube, site) = (test_pack(), Site::default());
    assert_eq!(suggest_reference(&cube, &site, T0, -30.0, beam()), None);
    assert_eq!(suggest_reference(&cube, &site, T0, 0.0, beam()).map(|s| s.el_deg >= 10.0), Some(true));
    // el 95 gives the single elevation 85.
    assert!(suggest_reference(&cube, &site, T0, 95.0, beam()).is_none_or(|s| s.el_deg == 85.0));
}
