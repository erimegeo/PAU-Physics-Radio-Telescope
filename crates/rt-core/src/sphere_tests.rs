use super::*;

/// A whole-sky CAR grid with spacing `step`: l = 0..360 - step, b = -90..+90.
fn grid(step: f64) -> PackGrid {
    PackGrid {
        frame: "galactic".into(),
        l0_deg: 0.0,
        dl_deg: step,
        nl: (360.0 / step).round() as usize,
        b0_deg: -90.0,
        db_deg: step,
        nb: (180.0 / step).round() as usize + 1,
    }
}

/// One value per pixel (nv = 1) from a function of (l, b) in degrees.
fn map(g: &PackGrid, f: impl Fn(f64, f64) -> f64) -> Vec<f32> {
    let mut m = Vec::with_capacity(g.nl * g.nb);
    for ib in 0..g.nb {
        for il in 0..g.nl {
            m.push(f(g.l0_deg + il as f64 * g.dl_deg, g.b0_deg + ib as f64 * g.db_deg) as f32);
        }
    }
    m
}

fn smooth_map(g: &PackGrid, m: &[f32], l: f64, b: f64, fwhm: f64) -> f64 {
    let nl = g.nl;
    let s = smooth_point(g, move |ib, il| &m[ib * nl + il..][..1], l, b, fwhm);
    assert_eq!(s.len(), 1);
    s[0]
}

fn sigma(fwhm: f64) -> f64 {
    fwhm / (2.0 * (2.0 * 2f64.ln()).sqrt())
}

/// Great-circle distance in degrees by the spherical law of cosines (independent of the code's haversine).
fn dist(l1: f64, b1: f64, l2: f64, b2: f64) -> f64 {
    let (l1, b1, l2, b2) = (l1.to_radians(), b1.to_radians(), l2.to_radians(), b2.to_radians());
    (b1.sin() * b2.sin() + b1.cos() * b2.cos() * (l1 - l2).cos()).clamp(-1.0, 1.0).acos().to_degrees()
}

/// Half-maximum crossing of `f` going from x = 0 (its peak) in direction `dir`, by linear interpolation.
fn half_max_crossing(f: &impl Fn(f64) -> f64, dir: f64) -> f64 {
    let half = f(0.0) / 2.0;
    let (mut x, mut prev) = (0.0, f(0.0));
    loop {
        let next = x + dir * 0.01;
        let v = f(next);
        if v < half {
            return x + dir * 0.01 * (prev - half) / (prev - v);
        }
        (x, prev) = (next, v);
    }
}

/// A point source observed with a 1.5 deg beam on the 0.5 deg grid, smoothed to 2.5 deg in total
/// (kernel sqrt(2.5^2 - 1.5^2) = 2 deg), has a measured FWHM of 2.5 deg in every direction.
#[test]
fn point_source_smoothed_to_the_target_fwhm() {
    let g = grid(0.5);
    let s15 = sigma(1.5);
    let kernel = (2.5f64 * 2.5 - 1.5 * 1.5).sqrt();
    for (l0, b0) in [(0.0, 0.0), (0.0, 60.0), (200.0, -35.0)] {
        let m = map(&g, |l, b| (-dist(l, b, l0, b0).powi(2) / (2.0 * s15 * s15)).exp());
        // Along the meridian: a great circle through the source.
        let along_b = |x: f64| smooth_map(&g, &m, l0, b0 + x, kernel);
        let fwhm_b = half_max_crossing(&along_b, 1.0) - half_max_crossing(&along_b, -1.0);
        assert!((fwhm_b - 2.5).abs() < 0.05, "source ({l0}, {b0}): FWHM along b {fwhm_b}");
        // Along the parallel (not a great circle): the crossing is converted to angular distance;
        // at l0 = 0 the profile crosses l = 0/360.
        let along_l = |x: f64| smooth_map(&g, &m, l0 + x, b0, kernel);
        let right = dist(l0, b0, l0 + half_max_crossing(&along_l, 1.0), b0);
        let left = dist(l0, b0, l0 + half_max_crossing(&along_l, -1.0), b0);
        assert!((right + left - 2.5).abs() < 0.05, "source ({l0}, {b0}): FWHM along l {}", right + left);
    }
}

/// Normalization: a constant field stays constant everywhere, the poles and l = 0/360 included.
#[test]
fn constant_field_is_unchanged() {
    let g = grid(0.5);
    let nl = g.nl;
    let pixel = [3.7f32, -1.25];
    let cube: Vec<f32> = (0..g.nl * g.nb).flat_map(|_| pixel).collect();
    for (l, b) in [(0.0, 0.0), (359.9, -45.3), (123.4, 89.5), (0.0, 90.0), (200.0, -90.0), (17.0, 88.7), (-0.2, 3.0)] {
        for fwhm in [0.0, 2.0, 9.887] {
            let s = smooth_point(&g, |ib, il| &cube[(ib * nl + il) * 2..][..2], l, b, fwhm);
            assert_eq!(s.len(), 2);
            for (got, want) in s.iter().zip(pixel) {
                assert!((got - want as f64).abs() < 1e-6, "({l}, {b}) fwhm {fwhm}: {got} vs {want}");
            }
        }
    }
}

/// The neighbourhood of l = 359.5 and l = 0 wraps around.
#[test]
fn longitude_wraps_around() {
    let g = grid(0.5);
    let m = map(&g, |l, b| if l == 359.5 && b == 0.0 { 1.0 } else { 0.0 });
    let at_0 = smooth_map(&g, &m, 0.0, 0.0, 2.0);
    let at_359 = smooth_map(&g, &m, 359.0, 0.0, 2.0);
    assert!(at_0 > 0.01, "{at_0}");
    assert!((at_0 - at_359).abs() < 1e-12, "{at_0} vs {at_359}");
    assert!((smooth_map(&g, &m, 360.0, 0.0, 2.0) - at_0).abs() < 1e-12);
    assert!((smooth_map(&g, &m, 0.5, 0.0, 2.0) - smooth_map(&g, &m, 358.5, 0.0, 2.0)).abs() < 1e-12);
}

/// At b = 89.5 every longitude of that row lies within 4 sigma, and at the pole the result does not
/// depend on the longitude given for it.
#[test]
fn rows_near_the_pole_use_every_longitude() {
    let g = grid(0.5);
    let w = weights(&g, 0.0, 89.5, 2.0);
    let row = ((89.5 - g.b0_deg) / g.db_deg).round() as usize;
    let mut seen = vec![false; g.nl];
    for &(ib, il, _) in &w {
        if ib == row {
            seen[il] = true;
        }
    }
    assert!(seen.iter().all(|&s| s), "{} of {} longitudes", seen.iter().filter(|&&s| s).count(), g.nl);

    let m = map(&g, |l, b| (l.to_radians().cos() + 2.0) * (90.0 - b.abs()));
    for fwhm in [2.0, 9.887] {
        let a = smooth_map(&g, &m, 0.0, 90.0, fwhm);
        let b = smooth_map(&g, &m, 137.0, 90.0, fwhm);
        assert!((a - b).abs() < 1e-9, "fwhm {fwhm}: {a} vs {b}");
    }
}

/// The pixel set is exactly the pixels within 4 sigma (compared with a whole-sky scan), and the
/// weights sum to 1.
#[test]
fn weights_cover_exactly_the_pixels_within_four_sigma() {
    for (step, fwhm) in [(0.5, 2.0), (0.5, 9.887), (1.0, 4.0)] {
        let g = grid(step);
        let r = 4.0 * sigma(fwhm);
        for (l, b) in [(30.0, 0.0), (359.9, -10.0), (5.0, 87.3), (250.0, -89.2), (100.0, 70.0), (0.0, 90.0)] {
            let mut got: Vec<(usize, usize)> = weights(&g, l, b, fwhm).iter().map(|&(ib, il, _)| (ib, il)).collect();
            got.sort();
            let mut want = Vec::new();
            for ib in 0..g.nb {
                for il in 0..g.nl {
                    if dist(l, b, il as f64 * step, -90.0 + ib as f64 * step) <= r {
                        want.push((ib, il));
                    }
                }
            }
            assert_eq!(got, want, "step {step}, fwhm {fwhm}, ({l}, {b})");
            let sum: f64 = weights(&g, l, b, fwhm).iter().map(|w| w.2).sum();
            assert!((sum - 1.0).abs() < 1e-12, "{sum}");
        }
    }
}

/// Pixels are weighted by their solid angle: the kernel-weighted mean latitude around b0 is
/// b0 - (sigma^2 / 2) tan b0 (sigma in radians), because more sky lies on the equator side.
/// Weighting pixels equally would give b0 + (sigma^2 / 2) tan b0 instead.
#[test]
fn pixels_are_weighted_by_solid_angle() {
    let g = grid(0.5);
    let m = map(&g, |_, b| b);
    let (b0, fwhm) = (60.0f64, 5.0);
    let s = sigma(fwhm).to_radians();
    let want = b0 - (s * s / 2.0 * b0.to_radians().tan()).to_degrees();
    let got = smooth_map(&g, &m, 10.0, b0, fwhm);
    assert!((got - want).abs() < 0.01, "{got} vs {want}");
}

/// A kernel FWHM of 0 returns the nearest grid pixel unchanged.
#[test]
fn zero_fwhm_returns_the_nearest_pixel() {
    let g = grid(0.5);
    let m = map(&g, |l, b| l * 2.0 + 1000.0 * (b + 90.0) * 2.0);
    let pixel = |l: f64, b: f64| (l * 2.0 + 1000.0 * (b + 90.0) * 2.0) as f32 as f64;
    assert_eq!(smooth_map(&g, &m, 0.2, 0.3, 0.0), pixel(0.0, 0.5));
    assert_eq!(smooth_map(&g, &m, 359.8, -0.2, 0.0), pixel(0.0, 0.0));
    assert_eq!(smooth_map(&g, &m, 120.6, 89.9, 0.0), pixel(120.5, 90.0));
    assert_eq!(smooth_map(&g, &m, 33.0, -12.5, 1e-12), pixel(33.0, -12.5));
}

/// The pole row is a cap of radius |db|/2 and keeps its solid angle (cos b would give it none):
/// at the pole with FWHM 0.5 deg only the rows b = 90 and 89.5 lie within 4 sigma, and the row at
/// 0.5 deg = 1 FWHM carries the Gaussian factor 2^-4.
#[test]
fn pole_row_keeps_its_solid_angle() {
    let g = grid(0.5);
    let m = map(&g, |_, b| if b == 90.0 { 1.0 } else { 0.0 });
    let sin = |deg: f64| deg.to_radians().sin();
    let cap = 1.0 - sin(89.75);
    let ring = sin(89.75) - sin(89.25);
    let want = cap / (cap + ring / 16.0);
    let got = smooth_map(&g, &m, 0.0, 90.0, 0.5);
    assert!((got - want).abs() < 1e-9, "{got} vs {want}");
}
