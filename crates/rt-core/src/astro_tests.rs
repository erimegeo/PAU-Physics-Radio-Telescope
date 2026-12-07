use super::*;

const FIXTURE: &str = include_str!("../tests/fixtures/astro.json");

fn fixture() -> (Site, Vec<serde_json::Value>) {
    let v: serde_json::Value = serde_json::from_str(FIXTURE).unwrap();
    let site = serde_json::from_value(v["site"].clone()).unwrap();
    (site, v["cases"].as_array().unwrap().clone())
}

fn f(c: &serde_json::Value, key: &str) -> f64 {
    c[key].as_f64().unwrap()
}

/// Angle difference in degrees, wrapped to [-180, 180).
fn dang(a: f64, b: f64) -> f64 {
    (a - b + 540.0).rem_euclid(360.0) - 180.0
}

/// Worst error per field over all cases: (coordinate, lst, lsr).
#[test]
fn matches_astropy_fixtures() {
    let (site, cases) = fixture();
    assert_eq!(cases.len(), 24);
    let mut worst = [0.0_f64; 7];
    for c in &cases {
        let name = format!("{} @ {}", c["name"], c["unix"]);
        let jd = julian_date(f(c, "unix"));
        let eq = Equatorial { ra_deg: f(c, "ra_deg"), dec_deg: f(c, "dec_deg") };
        let h = to_horizontal(eq, &site, jd);
        let g = to_galactic(eq);
        let s = sun(jd);
        let errs = [
            (jd - f(c, "jd")).abs(),
            dang(lst_deg(jd, site.longitude_deg), f(c, "lst_deg")).abs(),
            dang(h.az_deg, f(c, "az_deg")).abs() * h.el_deg.to_radians().cos(),
            (h.el_deg - f(c, "el_deg")).abs(),
            dang(g.l_deg, f(c, "l_deg")).abs() * g.b_deg.to_radians().cos().max(1e-3),
            (g.b_deg - f(c, "b_deg")).abs(),
            separation_deg(s, Equatorial { ra_deg: f(c, "sun_ra_deg"), dec_deg: f(c, "sun_dec_deg") }),
        ];
        let lsr = (lsr_correction_kms(eq, &site, jd) - f(c, "lsrk_kms")).abs();
        assert!(errs[0] < 1e-6, "{name}: jd");
        assert!(errs[1] < 0.01, "{name}: lst {}", errs[1]);
        assert!(errs[2] < 0.05, "{name}: az {}", errs[2]);
        assert!(errs[3] < 0.05, "{name}: el {}", errs[3]);
        assert!(errs[4] < 0.05, "{name}: l {}", errs[4]);
        assert!(errs[5] < 0.05, "{name}: b {}", errs[5]);
        assert!(errs[6] < 0.05, "{name}: sun {}", errs[6]);
        assert!(lsr < 0.05, "{name}: lsr {lsr}");
        for (w, e) in worst.iter_mut().zip(errs.iter().chain([&lsr]).skip(1)) {
            *w = w.max(*e);
        }
    }
    eprintln!("worst: lst, az, el, l, b, sun, lsr = {worst:?}");
}

#[test]
fn horizontal_round_trip() {
    let (site, _) = fixture();
    let jd = 2461100.3;
    let e = Equatorial { ra_deg: 83.6, dec_deg: 22.0 };
    let back = to_equatorial(to_horizontal(e, &site, jd), &site, jd);
    assert!(separation_deg(e, back) < 1e-9);
}

#[test]
fn galactic_round_trip() {
    for (l, b) in [(30.0, 0.0), (0.0, 90.0), (200.0, -45.0), (359.9, 12.3)] {
        let g = Galactic { l_deg: l, b_deg: b };
        let r = to_galactic(galactic_to_equatorial(g));
        assert!(dang(r.l_deg, l).abs() * b.to_radians().cos() < 1e-9 && (r.b_deg - b).abs() < 1e-9);
    }
}

#[test]
fn galactic_plane_transit_from_denizli() {
    let (site, _) = fixture();
    let e = galactic_to_equatorial(Galactic { l_deg: 30.0, b_deg: 0.0 });
    let jd0 = 2461100.0;
    let t = next_transit(e, &site, jd0);
    assert!(t.jd >= jd0 && t.jd - jd0 < 1.0028);
    assert!((t.elevation_deg - 49.6).abs() < 0.1, "{}", t.elevation_deg);
}
