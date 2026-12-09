use super::*;
use crate::constants::HI_REST_HZ;
use crate::pack::{PackGrid, PackHeader, PackResolution, PackSource, PackVelocity, write_pack};

/// A whole-sky pack on a `step` grid (l = 0..360 − step, b = −90..+90) at resolution `fwhm`, with
/// `nv` channels from v = −220 km/s in steps of 2.576 km/s; `f(l, b, k)` is the value of channel k.
pub(crate) fn cube(step: f64, fwhm: f64, nv: usize, f: impl Fn(f64, f64, usize) -> f64) -> HiCube {
    let (nl, nb) = ((360.0 / step).round() as usize, (180.0 / step).round() as usize + 1);
    let header = PackHeader {
        name: "test-sky".into(),
        version: 1,
        kind: "hi-cube".into(),
        created_at: "2026-12-08T00:00:00Z".into(),
        source: PackSource {
            name: "synthetic".into(),
            url: "https://example.org".into(),
            doi: "none".into(),
            md5: "none".into(),
            license: "none".into(),
            attribution: "none".into(),
        },
        grid: PackGrid { frame: "galactic".into(), l0_deg: 0.0, dl_deg: step, nl, b0_deg: -90.0, db_deg: step, nb },
        velocity: PackVelocity { v0_kms: -220.0, dv_kms: 2.576, nv, frame: "LSRK".into(), convention: "radio".into() },
        unit: "K".into(),
        dtype: "float16".into(),
        resolution: PackResolution {
            fwhm_deg: fwhm,
            source_beam_fwhm_deg: fwhm,
            kernel_fwhm_deg: 0.0,
            velocity_bin: 1,
        },
    };
    let mut values = Vec::with_capacity(nl * nb * nv);
    for ib in 0..nb {
        for il in 0..nl {
            for k in 0..nv {
                values.push(f(il as f64 * step, -90.0 + ib as f64 * step, k) as f32);
            }
        }
    }
    HiCube::parse(&write_pack(&header, &values).unwrap()).unwrap()
}

/// Great-circle distance in degrees.
fn dist(l1: f64, b1: f64, l2: f64, b2: f64) -> f64 {
    let (l1, b1, l2, b2) = (l1.to_radians(), b1.to_radians(), l2.to_radians(), b2.to_radians());
    (b1.sin() * b2.sin() + b1.cos() * b2.cos() * (l1 - l2).cos()).clamp(-1.0, 1.0).acos().to_degrees()
}

/// Width between the two half-maximum crossings of `f` around its peak at x = 0, by linear
/// interpolation on a 0.01 step.
fn fwhm_of(f: impl Fn(f64) -> f64) -> f64 {
    let half = f(0.0) / 2.0;
    let crossing = |dir: f64| {
        let (mut x, mut prev) = (0.0, f(0.0));
        loop {
            let next = x + dir * 0.01;
            let v = f(next);
            if v < half {
                return x + dir * 0.01 * (prev - half) / (prev - v);
            }
            (x, prev) = (next, v);
        }
    };
    crossing(1.0) - crossing(-1.0)
}

fn four_m_beam() -> f64 {
    beam_fwhm_deg(4.0, HI_REST_HZ)
}

#[test]
fn beam_of_a_4_m_dish_at_21_cm() {
    // 70 · 0.211061 m / 4 m
    assert!((four_m_beam() - 3.693_57).abs() < 1e-4, "{}", four_m_beam());
    assert!((beam_fwhm_deg(8.0, HI_REST_HZ) - four_m_beam() / 2.0).abs() < 1e-12);
}

#[test]
fn uniform_cube_stays_uniform_in_both_branches() {
    let c = cube(0.5, 1.0, 2, |_, _, k| 20.0 + k as f64);
    // 3.69 deg: kernel sigma 1.51 deg >= 0.5 deg step, smoothing. 1.2 deg: kernel sigma 0.28 deg,
    // under-sampled, interpolation. 0.8 deg: beam finer than the pack, interpolation.
    for (beam, effective) in [(four_m_beam(), four_m_beam()), (1.2, 1.0), (0.8, 1.0)] {
        for (l, b) in [(30.0, 0.0), (359.9, -45.3), (0.1, 89.9), (181.3, -89.95)] {
            let p = beam_profile(&c, l, b, beam);
            assert_eq!(p.effective_fwhm_deg, effective);
            assert_eq!((p.profile.v0_kms, p.profile.dv_kms), (-220.0, 2.576));
            assert_eq!(p.profile.values.len(), 2);
            assert!((p.profile.values[0] - 20.0).abs() < 1e-9 && (p.profile.values[1] - 21.0).abs() < 1e-9, "{l} {b}");
        }
    }
}

/// A point source at (20, 5) deg in a pack of 1.0 deg resolution on a 0.5 deg grid, seen with the 4 m
/// beam: the beam profile across the source has the beam's FWHM. The pack holds the source as the
/// pack's own 1.0 deg beam sees it; a single bright pixel (a point source at zero resolution) comes
/// out at the kernel width √(beam² − 1²) instead.
#[test]
fn point_source_comes_out_at_the_beam_fwhm() {
    let sigma_pack = 1.0 / (2.0 * (2.0 * std::f64::consts::LN_2).sqrt());
    let gaussian =
        cube(0.5, 1.0, 1, |l, b, _| 100.0 * (-dist(l, b, 20.0, 5.0).powi(2) / (2.0 * sigma_pack.powi(2))).exp());
    let pixel = cube(0.5, 1.0, 1, |l, b, _| if (l, b) == (20.0, 5.0) { 100.0 } else { 0.0 });
    let beam = four_m_beam();
    let kernel = (beam * beam - 1.0).sqrt();
    for (c, want) in [(&gaussian, beam), (&pixel, kernel)] {
        assert_eq!(beam_profile(c, 20.0, 5.0, beam).effective_fwhm_deg, beam);
        let along_b = fwhm_of(|x| beam_profile(c, 20.0, 5.0 + x, beam).profile.values[0]);
        // Along the row, x is a longitude offset; cos b turns it into an angle on the sky.
        let along_l = fwhm_of(|x| beam_profile(c, 20.0 + x, 5.0, beam).profile.values[0]) * 5f64.to_radians().cos();
        eprintln!("FWHM along b {along_b:.4}, along l {along_l:.4}, expected {want:.4} deg");
        for got in [along_b, along_l] {
            assert!((got / want - 1.0).abs() < 0.02, "FWHM {got}, expected {want}");
        }
    }
}

/// On a field symmetric about l = 0, targets at l = 359.8 and 0.2 deg give the same profile.
#[test]
fn longitude_wraps_at_zero() {
    let c = cube(0.5, 1.0, 1, |l, b, _| 10.0 + 50.0 * (-dist(l, b, 0.0, 0.0).powi(2) / 8.0).exp());
    for beam in [four_m_beam(), 0.8] {
        for b in [0.0, 1.3, -2.7] {
            let west = beam_profile(&c, 359.8, b, beam).profile.values[0];
            let east = beam_profile(&c, 0.2, b, beam).profile.values[0];
            let far = beam_profile(&c, 180.0, b, beam).profile.values[0];
            assert!((west - east).abs() < 1e-9 * east, "beam {beam} b {b}: {west} vs {east}");
            assert!(west - far > 1.0, "beam {beam} b {b}: the source near l = 0 is missing");
        }
    }
}

/// The committed test pack (4 deg grid, 10 deg resolution) is coarser than the 4 m beam: the
/// profile is the bilinear interpolation of the four surrounding grid spectra.
#[test]
fn committed_pack_is_interpolated_for_a_4_m_dish() {
    let c = HiCube::parse(include_bytes!("../tests/fixtures/hi4pi-test.rtpack")).unwrap();
    let spectrum = |ib: usize, il: usize| -> Vec<f64> { c.spectrum(ib, il).iter().map(|&v| f64::from(v)).collect() };
    // Columns 7 and 8 are l = 28 and 32 deg; rows 22 and 23 are b = 0 and 4 deg.
    assert_eq!((c.grid_l(7), c.grid_l(8), c.grid_b(22), c.grid_b(23)), (28.0, 32.0, 0.0, 4.0));
    for (b, fb) in [(0.0, 0.0), (1.0, 0.25)] {
        let p = beam_profile(&c, 30.0, b, four_m_beam());
        assert_eq!(p.effective_fwhm_deg, 10.0);
        assert_eq!((p.profile.v0_kms, p.profile.dv_kms), (c.velocity_kms(0), c.header.velocity.dv_kms));
        let (s00, s01, s10, s11) = (spectrum(22, 7), spectrum(22, 8), spectrum(23, 7), spectrum(23, 8));
        for k in 0..c.header.velocity.nv {
            let want = (1.0 - fb) * (0.5 * s00[k] + 0.5 * s01[k]) + fb * (0.5 * s10[k] + 0.5 * s11[k]);
            assert!((p.profile.values[k] - want).abs() < 1e-9, "b {b} channel {k}: {} vs {want}", p.profile.values[k]);
        }
        assert!(p.profile.values.iter().cloned().fold(0.0, f64::max) > 10.0, "no line at (30, {b})");
    }
}

#[test]
fn latitude_is_clamped_at_the_outermost_rows() {
    let c = HiCube::parse(include_bytes!("../tests/fixtures/hi4pi-test.rtpack")).unwrap();
    // Rows run from -88 to +88 deg; beyond them the outermost row holds.
    let top = beam_profile(&c, 30.0, 88.0, four_m_beam()).profile.values;
    assert_eq!(beam_profile(&c, 30.0, 89.9, four_m_beam()).profile.values, top);
    let bottom = beam_profile(&c, 30.0, -88.0, four_m_beam()).profile.values;
    assert_eq!(beam_profile(&c, 30.0, -90.0, four_m_beam()).profile.values, bottom);
}

/// The test pack (10 deg, 4 deg grid): no kernel for a beam at or below 10 deg, nor for a kernel
/// whose σ is below the 4 deg step (a 1.2 m dish, 12.3 deg beam); a kernel for a 0.5 m dish.
#[test]
fn smoothing_kernel_follows_beam_profile() {
    let c = HiCube::parse(include_bytes!("../tests/fixtures/hi4pi-test.rtpack")).unwrap();
    for (diameter_m, kernel) in [(4.0, false), (1.2, false), (0.5, true)] {
        let beam = beam_fwhm_deg(diameter_m, HI_REST_HZ);
        let want = kernel.then(|| (beam * beam - 100.0).sqrt());
        assert_eq!(smoothing_kernel_deg(&c, beam), want, "{diameter_m} m");
        let effective = beam_profile(&c, 30.0, 0.0, beam).effective_fwhm_deg;
        assert_eq!(effective, if kernel { beam } else { 10.0 }, "{diameter_m} m");
    }
    assert_eq!(smoothing_kernel_deg(&c, 10.0), None);
}

/// `src/packs/suitability.ts` tells which dishes a pack serves by the same rule: a 2.5° pack on a 1° grid
/// serves dishes up to 4.30 m (σ_k = 1° at 4.302 m).
#[test]
fn pack_limit_matches_the_typescript_rule() {
    let c = cube(1.0, 2.5, 1, |_, _, _| 0.0);
    assert!(smoothing_kernel_deg(&c, beam_fwhm_deg(4.29, HI_REST_HZ)).is_some());
    assert_eq!(smoothing_kernel_deg(&c, beam_fwhm_deg(4.31, HI_REST_HZ)), None);
}
