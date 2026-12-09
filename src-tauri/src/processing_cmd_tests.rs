//! The processing command on real files: synthetic recordings (with the committed test pack as the
//! sky) written to a temporary store, processed through the same functions the commands call.

use std::sync::Arc;

use rt_core::astro::{
    Galactic, Horizontal, galactic_to_equatorial, julian_date, lsr_correction_kms, next_transit, separation_deg,
    to_equatorial, to_horizontal,
};
use rt_core::observation::{Hardware, ObservationSetup, Pointing, Site, TargetCoordinate};
use rt_core::processing::{Tangent, boxcar, terminal_velocity};
use rt_core::spectrum::{SourceKind, SpectrumSource};
use rt_core::synthetic::{PackSky, SkyContext, SyntheticParams, SyntheticSource};
use rt_observe::{Draft, Invalidation, SyncState};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::*;
use crate::packs::DownloadRequest;

const PACK: &str = "hi4pi-sky-test";
const PACK_BYTES: &[u8] = include_bytes!("../../crates/rt-core/tests/fixtures/hi4pi-test.rtpack");
/// 2026-12-08 00:00 UTC.
const DEC_8_2026: f64 = 1_796_688_000.0;
/// `SyntheticParams::default()`.
pub(super) const T_SYS_K: f64 = 150.0;
pub(super) const ETA: f64 = 0.7;

/// A temporary store and pack folder with a pack installed (the test pack unless given).
pub(super) struct Lab {
    pub(super) dir: tempfile::TempDir,
    pub(super) store: Store,
    pub(super) packs: PacksState,
    pub(super) cube: Arc<HiCube>,
    /// Name of the installed pack, from its header.
    pub(super) pack: String,
    sha256: String,
}

impl Lab {
    pub(super) fn new() -> Self {
        Self::with_pack(PACK_BYTES)
    }

    pub(super) fn with_pack(bytes: &[u8]) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path().join("observations")).unwrap();
        let packs = PacksState::open(dir.path().join("packs")).unwrap();
        let sha256: String = Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect();
        let header = HiCube::parse(bytes).unwrap().header;
        let install = DownloadRequest {
            name: header.name.clone(),
            version: header.version,
            sha256: sha256.clone(),
            size_bytes: bytes.len() as u64,
            url: String::new(),
        };
        packs.install(&install, bytes, || false).unwrap();
        let (cube, _) = packs.load_hi_cube_with_sha(&header.name).unwrap();
        Self { dir, store, packs, cube, pack: header.name, sha256 }
    }

    /// Parameters with the pack sky (η = 0.7); otherwise `SyntheticParams::default()`.
    pub(super) fn sky(&self, seed: u32) -> SyntheticParams {
        let sky = PackSky {
            name: self.pack.clone(),
            version: self.cube.header.version,
            sha256: self.sha256.clone(),
            eta: ETA,
        };
        SyntheticParams { seed, sky: Some(sky), ..SyntheticParams::default() }
    }

    /// Records `n` spectra from Denizli with a 4 m dish, the first integration starting at `start`
    /// (Unix s), and returns the observation ID.
    pub(super) fn record(&self, params: SyntheticParams, pointing: Pointing, start: i64, n: usize) -> String {
        self.record_with_dish(params, pointing, start, n, 4.0)
    }

    fn record_with_dish(
        &self,
        params: SyntheticParams,
        pointing: Pointing,
        start: i64,
        n: usize,
        dish_m: f64,
    ) -> String {
        let site = Site::default();
        let context = SkyContext {
            cube: self.cube.clone(),
            site,
            pointing,
            start_unix_s: start as f64,
            dish_diameter_m: dish_m,
            rest_hz: HI_REST_HZ,
        };
        let mut source = match params.sky {
            Some(_) => SyntheticSource::with_sky(params.clone(), context),
            None => SyntheticSource::new(params.clone()),
        }
        .unwrap();
        let hardware = Hardware { dish_diameter_m: dish_m, ..Hardware::default() };
        let setup =
            ObservationSetup { target_name: "test".into(), site, pointing, hardware, ..ObservationSetup::default() };
        let draft = Draft {
            setup,
            format: source.format(),
            source: SourceKind::Synthetic,
            synthetic: Some(params),
            app_version: "test".into(),
            started_at: OffsetDateTime::from_unix_timestamp(start).unwrap(),
            rest_frequency_hz: Some(HI_REST_HZ),
        };
        let mut writer = self.store.begin(draft).unwrap();
        for _ in 0..n {
            writer.append(&source.next_spectrum().unwrap()).unwrap();
        }
        writer.finish().unwrap().id
    }

    /// Processes a request given as the UI's JSON and saves `processing.json`.
    pub(super) fn run(&self, request: &Value) -> Result<ProcessResponse, String> {
        let request: ProcessRequest = serde_json::from_value(request.clone()).unwrap();
        process_and_save(&self.store, &self.packs, request).map_err(|e| match e {
            CommandError::Message(m) => m,
            CommandError::Fields(f) => panic!("unexpected field errors {f:?}"),
        })
    }
}

pub(super) fn tracking(l_deg: f64, b_deg: f64) -> Pointing {
    let target = TargetCoordinate { frame: TargetFrame::Galactic, lon_deg: l_deg, lat_deg: b_deg };
    Pointing { mode: MountMode::Tracking, azimuth_deg: 0.0, elevation_deg: 0.0, target: Some(target) }
}

/// First transit of (l, b) over Denizli after 2026-12-08 00:00 UTC (Unix s).
pub(super) fn transit(l_deg: f64, b_deg: f64) -> f64 {
    let e = galactic_to_equatorial(Galactic { l_deg, b_deg });
    (next_transit(e, &Site::default(), julian_date(DEC_8_2026)).jd - 2_440_587.5) * 86400.0
}

/// The UI defaults with the given line window.
pub(super) fn params(window: Value) -> Value {
    json!({
        "maskK": 5.0, "maskWindow": 61, "baselineDegree": 1, "lineWindowKms": window, "eta": ETA, "r0Kpc": 8.5,
        "v0Kms": 220.0, "tangentSmoothingKms": 2.5
    })
}

/// Grid velocities and T_B of the covered points inside the line window.
fn in_window(r: &Processed) -> Vec<(f64, f64)> {
    let (lo, hi) = r.line_window_kms;
    (0..r.t_b.len())
        .map(|j| (r.velocity.v0_kms + j as f64 * r.velocity.dv_kms, j))
        .filter(|(v, j)| r.velocity.values[*j] > 0.0 && (lo..=hi).contains(v))
        .map(|(v, j)| (v, r.t_b[j]))
        .collect()
}

/// The terminal velocity by the same method on the noise-free model, as the data went through it: η·T_B
/// sampled on the result's grid and coverage; its own threshold crossing (the run's boxcar, line window and
/// threshold, the spec's "same threshold") anchors the window of the edge fit. Err: the note.
pub(super) fn noise_free_v_t(
    r: &Processed,
    model: &Profile,
    smoothing_kms: f64,
    threshold_k: f64,
) -> Result<f64, String> {
    let covered: Vec<usize> = (0..r.t_b.len()).filter(|&j| r.velocity.values[j] > 0.0).collect();
    let v: Vec<f64> = (0..r.t_b.len()).map(|j| r.velocity.v0_kms + j as f64 * r.velocity.dv_kms).collect();
    let t_b: Vec<f64> = v.iter().map(|v| model.at(*v) / ETA).collect();
    let smoothed = boxcar(&t_b, &r.velocity.values, r.velocity.dv_kms, smoothing_kms);
    let column = |values: &[f64]| covered.iter().map(|&j| values[j]).collect::<Vec<f64>>();
    terminal_velocity(&column(&v), &column(&t_b), &column(&smoothed), r.line_window_kms, threshold_k)
        .map(|(_, fit)| fit.v_t_kms)
}

fn centroid(points: impl Iterator<Item = (f64, f64)>) -> f64 {
    let (vt, t) = points.fold((0.0, 0.0), |(vt, t), (v, x)| (vt + v * x, t + x));
    vt / t
}

/// The acceptance test of the spec scaled to 5 minutes: tracking (30°, 0°) with a reference at
/// (110°, 60°), where the test pack has at most 1.3 K, calibrated by the fit to the pack.
#[test]
fn tracking_with_a_sky_reference_against_the_acceptance_criteria() {
    let lab = Lab::new();
    let n = 300;
    let start = transit(30.0, 0.0).round() as i64 - n as i64 / 2;
    let on = lab.record(lab.sky(11), tracking(30.0, 0.0), start, n);
    let off = lab.record(lab.sky(12), tracking(110.0, 60.0), start + n as i64, n);
    let request = json!({
        "id": on,
        "onRanges": [[0, n]],
        "target": null,
        "reference": { "kind": "sky", "id": off, "ranges": [[0, n]] },
        "calibration": { "kind": "fit" },
        "pack": PACK,
        "params": params(Value::Null),
    });
    let out = lab.run(&request).unwrap();
    let r = &out.result;
    let model = out.model_k.as_ref().unwrap();

    let t_sys_error = r.t_sys_k / T_SYS_K - 1.0;
    assert!(t_sys_error.abs() < 0.05, "T_sys {} K", r.t_sys_k);

    // Residual against the noise-free model inside the line window, on the T_B scale.
    let window = in_window(r);
    let rms = (window.iter().map(|(v, t)| (t - model.at(*v) / ETA).powi(2)).sum::<f64>() / window.len() as f64).sqrt();
    assert!(rms < 1.5 * r.expected_rms_k, "residual rms {rms} K, expected {} K", r.expected_rms_k);
    // The response carries the same residual and the model on the grid for the screen.
    assert!((out.residual_rms_k.unwrap() - rms).abs() < 1e-9, "{:?} vs {rms}", out.residual_rms_k);
    let on_grid = out.model_t_b_on_grid.as_ref().unwrap();
    assert_eq!(on_grid.len(), r.t_b.len());
    // Defined where data were averaged and the pack has velocities; the pack's range is narrower than the band.
    let v = |j: usize| r.velocity.v0_kms + j as f64 * r.velocity.dv_kms;
    assert!(
        (0..r.t_b.len()).all(|j| on_grid[j].is_some() == (r.velocity.values[j] > 0.0 && model.get(v(j)).is_some()))
    );
    assert!((0..r.t_b.len()).any(|j| r.velocity.values[j] > 0.0 && on_grid[j].is_none()));

    // v_t against the same method (2.5 km/s boxcar, window, threshold, edge fit) on the noise-free model.
    let tangent = r.tangent.unwrap();
    assert_eq!(tangent.smoothing_kms, 2.5);
    let noise_free = noise_free_v_t(r, model, tangent.smoothing_kms, tangent.threshold_k).unwrap();
    assert!((tangent.v_max_kms - noise_free).abs() <= 3.0, "v_t {} vs {noise_free} km/s", tangent.v_max_kms);

    // The line lands at its LSR velocities: the profile's centroid is the model's.
    let got = centroid(window.iter().copied());
    let want = centroid(window.iter().map(|(v, _)| (*v, model.at(*v) / ETA)));
    assert!((got - want).abs() < 0.5, "centroid {got} vs {want} km/s");

    eprintln!(
        "T_sys {:.3} K ({:+.2} %); residual rms {rms:.4} K, expected {:.4} K ({:.3}x); v_t {:.3} vs {noise_free:.3} km/s; \
         threshold crossing {:.3} km/s at {:.3} K; window {:?}; centroid {got:.3} vs {want:.3} km/s",
        r.t_sys_k,
        100.0 * t_sys_error,
        r.expected_rms_k,
        rms / r.expected_rms_k,
        tangent.v_max_kms,
        tangent.threshold_v_kms,
        tangent.threshold_k,
        r.line_window_kms,
    );

    assert_eq!(out.on_ranges, [[0, n as u64]]);
    assert!((out.direction.l_deg - 30.0).abs() < 1e-9 && out.direction.b_deg.abs() < 1e-9, "{:?}", out.direction);
    let reference = out.reference_direction.unwrap();
    assert!((reference.l_deg - 110.0).abs() < 1e-9 && (reference.b_deg - 60.0).abs() < 1e-9, "{reference:?}");
    assert!(out.reference_line_k.as_ref().unwrap().values.iter().all(|t| *t < 1.0), "η·T_B at the reference");
    assert_eq!(out.beam_fwhm_deg, beam_fwhm_deg(4.0, HI_REST_HZ));
    let attribution = "HI4PI Collaboration, Ben Bekhti, N., et al. 2016, A&A 594, A116; data: Zenodo, doi:10.5281/zenodo.5500447 (CC BY 4.0)";
    let sky = SkyInfo {
        name: PACK.into(),
        version: 1,
        sha256: lab.sha256.clone(),
        effective_fwhm_deg: 10.0,
        attribution: attribution.into(),
    };
    assert_eq!(out.sky, Some(sky));
    // The test pack has a 10° beam, the dish 3.7°.
    assert_eq!(out.warnings, [COARSE_PACK_WARNING]);
    assert!(r.tangent_note.is_none());

    let file = read(&lab.store, &on).unwrap().unwrap();
    assert_eq!(file.response, out);
    assert_eq!(serde_json::to_value(&file.request).unwrap(), request);
}

/// A 40-minute drift through (30°, 0°): the target keeps the spectra whose beam centre lies within
/// HPBW/2, found here from the directions computed directly.
#[test]
fn a_target_keeps_the_drift_spectra_within_half_the_beam() {
    let lab = Lab::new();
    let site = Site::default();
    let target = galactic_to_equatorial(Galactic { l_deg: 30.0, b_deg: 0.0 });
    // On the meridian at the target's culmination; precession since J2000 moves it by a fraction of a degree.
    let pointing = Pointing { elevation_deg: 90.0 - site.latitude_deg + target.dec_deg, ..Pointing::default() };
    let (n, integration_s) = (240, 10.0);
    let start = (transit(30.0, 0.0) - n as f64 * integration_s / 2.0).round() as i64;
    let id = lab.record(SyntheticParams { integration_s, ..lab.sky(21) }, pointing, start, n);
    let on_ranges = [(0, 120), (125, n)];
    let request = json!({
        "id": id,
        "onRanges": on_ranges,
        "target": { "lDeg": 30.0, "bDeg": 0.0 },
        "reference": { "kind": "same", "ranges": [[0, 20]] },
        "calibration": { "kind": "manual", "tSysK": T_SYS_K },
        "pack": PACK,
        "params": params(Value::Null),
    });
    let out = lab.run(&request).unwrap();

    let radius = beam_fwhm_deg(4.0, HI_REST_HZ) / 2.0;
    let beam = Horizontal { az_deg: pointing.azimuth_deg, el_deg: pointing.elevation_deg };
    let near = |i: usize| {
        let jd = julian_date(start as f64 + (i as f64 + 0.5) * integration_s);
        separation_deg(to_equatorial(beam, &site, jd), target) < radius
    };
    let mut expected = Vec::new();
    for (from, to) in on_ranges {
        let mut run = None;
        for i in from..=to {
            match (run, i < to && near(i)) {
                (None, true) => run = Some(i as u64),
                (Some(first), false) => {
                    expected.push([first, i as u64]);
                    run = None;
                }
                _ => {}
            }
        }
    }
    // The target crosses the beam centre in the middle, so both ranges keep a run that ends at the gap.
    assert!(expected.len() == 2 && expected[0][1] == 120 && expected[1][0] == 125, "{expected:?}");
    assert!(expected[0][0] > 0 && expected[1][1] < n as u64, "{expected:?}");
    assert_eq!(out.on_ranges, expected);
    eprintln!("kept {expected:?} of {on_ranges:?}, mean direction {:?}", out.direction);
    assert!((out.direction.l_deg - 30.0).abs() < 0.5 && out.direction.b_deg.abs() < 0.5, "{:?}", out.direction);
    let reference = out.reference_direction.unwrap();
    assert!(
        separation_deg(galactic_to_equatorial(Galactic { l_deg: reference.l_deg, b_deg: reference.b_deg }), target)
            > radius
    );
}

/// The Δv_LSR of every spectrum is the synthetic source's: same start, same (i + ½)·t convention.
#[test]
fn lsr_corrections_follow_the_synthetic_source_convention() {
    let lab = Lab::new();
    let site = Site::default();
    let start = 1_796_700_000;
    let at = |i: usize, t: f64| julian_date(start as f64 + (i as f64 + 0.5) * t);

    let id = lab.record(lab.sky(31), tracking(30.0, 0.0), start, 20);
    let target = galactic_to_equatorial(Galactic { l_deg: 30.0, b_deg: 0.0 });
    let want: Vec<f64> = (0..20).map(|i| lsr_correction_kms(target, &site, at(i, 1.0))).collect();
    assert_eq!(Loaded::read(&lab.store, &id, "ON").unwrap().lsr_kms, want);

    let fixed = Pointing { azimuth_deg: 120.0, elevation_deg: 40.0, ..Pointing::default() };
    let id = lab.record(SyntheticParams { integration_s: 30.0, ..lab.sky(32) }, fixed, start, 20);
    let beam = Horizontal { az_deg: 120.0, el_deg: 40.0 };
    let want: Vec<f64> =
        (0..20).map(|i| lsr_correction_kms(to_equatorial(beam, &site, at(i, 30.0)), &site, at(i, 30.0))).collect();
    assert_eq!(Loaded::read(&lab.store, &id, "ON").unwrap().lsr_kms, want);
    assert!((want[19] - want[0]).abs() > 0.01, "the drift changes Δv_LSR: {want:?}");
}

#[test]
fn mismatched_recordings_and_missing_inputs_are_errors() {
    let lab = Lab::new();
    let start = 1_796_700_000;
    let plain = SyntheticParams { seed: 41, ..SyntheticParams::default() };
    let on = lab.record(plain.clone(), Pointing::default(), start, 10);
    let matching = lab.record(SyntheticParams { seed: 42, ..plain.clone() }, Pointing::default(), start + 10, 10);
    let base = json!({
        "id": on,
        "onRanges": [[0, 10]],
        "target": null,
        "reference": { "kind": "sky", "id": matching, "ranges": [[0, 10]] },
        "calibration": { "kind": "manual", "tSysK": T_SYS_K },
        "pack": null,
        "params": params(json!([-50.0, 50.0])),
    });
    let with = |key: &str, value: Value| {
        let mut request = base.clone();
        request[key] = value;
        request
    };
    assert_eq!(lab.run(&base).unwrap().warnings, [NO_PACK_REFERENCE_WARNING]);
    // A load has no line of its own.
    let load = json!({ "kind": "load", "id": matching, "ranges": [[0, 10]], "tSysLoadK": null });
    assert_eq!(lab.run(&with("reference", load)).unwrap().warnings, Vec::<String>::new());

    for (params, word) in [
        (SyntheticParams { center_frequency_hz: plain.center_frequency_hz + 1e5, ..plain.clone() }, "center frequency"),
        (SyntheticParams { channels: 1024, ..plain.clone() }, "channel count"),
        (SyntheticParams { integration_s: 2.0, ..plain.clone() }, "integration time"),
    ] {
        let other = lab.record(params, Pointing::default(), start + 10, 10);
        let m = lab.run(&with("reference", json!({ "kind": "sky", "id": other, "ranges": [[0, 10]] }))).unwrap_err();
        assert!(m.starts_with("The reference recording") && m.contains(word), "{m}");
    }
    let slow = lab.record(SyntheticParams { integration_s: 2.0, ..plain.clone() }, Pointing::default(), start, 10);
    let y_factor = json!({
        "kind": "yFactor",
        "hot": { "id": slow, "ranges": [[0, 10]] },
        "cold": { "id": matching, "ranges": [[0, 10]] },
        "tHotK": 290.0,
        "tColdK": 10.0,
    });
    let m = lab.run(&with("calibration", y_factor)).unwrap_err();
    assert!(m.starts_with("The hot load recording integrates 2 s"), "{m}");

    let m = lab.run(&with("calibration", json!({ "kind": "fit" }))).unwrap_err();
    assert_eq!(m, "Fitting to the reference model needs an installed data pack.");
    let m = lab.run(&with("params", params(Value::Null))).unwrap_err();
    assert_eq!(m, "Enter a line window: no data pack is selected to find it.");

    let tracked = lab.record(plain, tracking(30.0, 0.0), start, 10);
    let mut request = with("target", json!({ "lDeg": 30.0, "bDeg": 0.0 }));
    request["id"] = json!(tracked);
    assert_eq!(lab.run(&request).unwrap_err(), "A target selection applies to fixed (drift) recordings only.");
    // South at 45° elevation never comes near the anticentre.
    let m = lab.run(&with("target", json!({ "lDeg": 180.0, "bDeg": 0.0 }))).unwrap_err();
    assert!(m.contains("within 1.85°") && m.contains("l = 180.00°, b = 0.00°"), "{m}");

    // η is checked before it scales the model that sets the line window.
    let mut bad_eta = with("pack", json!(PACK));
    bad_eta["params"] = params(Value::Null);
    bad_eta["params"]["eta"] = json!(-0.5);
    assert_eq!(lab.run(&bad_eta).unwrap_err(), "The beam efficiency η must be greater than 0 and at most 1.");

    let m = lab.run(&with("onRanges", json!([[0, 5], [3, 8]]))).unwrap_err();
    assert_eq!(m, "The ON selection ranges 0..5 and 3..8 overlap; select each spectrum once.");
    let missing = "3f2b8c1e-7a4d-4e0b-9c55-0a1b2c3d4e5f";
    let m =
        lab.run(&with("reference", json!({ "kind": "load", "id": missing, "ranges": [[0, 1]], "tSysLoadK": null })));
    assert_eq!(m.unwrap_err(), "The reference recording cannot be read: Observation not found on this device.");
}

#[test]
fn processing_json_is_written_read_back_and_ignored_when_damaged() {
    let lab = Lab::new();
    let id = lab.record(SyntheticParams::default(), Pointing::default(), 1_796_700_000, 20);
    let mut request = json!({
        "id": id,
        "onRanges": [[0, 10]],
        "target": null,
        "reference": { "kind": "same", "ranges": [[10, 20]] },
        "calibration": { "kind": "manual", "tSysK": T_SYS_K },
        "pack": null,
        "params": params(json!([-50.0, 50.0])),
    });
    assert_eq!(read(&lab.store, &id).unwrap(), None);
    let first = lab.run(&request).unwrap();
    let file = read(&lab.store, &id).unwrap().unwrap();
    assert_eq!((file.schema_version, file.app_version.as_str()), (1, env!("CARGO_PKG_VERSION")));
    assert!(file.processed_at.ends_with('Z') && OffsetDateTime::parse(&file.processed_at, &Rfc3339).is_ok());
    assert_eq!(serde_json::to_value(&file.request).unwrap(), request);
    assert_eq!(file.response, first);
    assert!(first.reference_direction.is_some() && first.sky.is_none() && first.model_k.is_none());
    assert_eq!(first.warnings, [NO_PACK_REFERENCE_WARNING]);

    // Each run replaces the file.
    request["params"]["lineWindowKms"] = json!([-40.0, 40.0]);
    let second = lab.run(&request).unwrap();
    assert_eq!(second.result.line_window_kms, (-40.0, 40.0));
    assert_eq!(read(&lab.store, &id).unwrap().unwrap().response, second);

    let mut newer = serde_json::to_value(read(&lab.store, &id).unwrap().unwrap()).unwrap();
    newer["schemaVersion"] = json!(2);
    lab.store.write_processing(&id, newer.to_string().as_bytes()).unwrap();
    assert_eq!(read(&lab.store, &id).unwrap(), None);
    lab.store.write_processing(&id, b"{\"schemaVersion\": 1, \"request\": ").unwrap();
    assert_eq!(read(&lab.store, &id).unwrap(), None);

    assert!(matches!(read(&lab.store, "../x"), Err(CommandError::Message(m)) if m == "Invalid observation ID."));
}

#[test]
fn requests_round_trip_and_the_defaults_are_rt_core_s() {
    let ipc: Value = serde_json::from_str(include_str!("../tests/fixtures/ipc.json")).unwrap();
    let body = &ipc["process_observation"]["request"];
    let request: ProcessRequest = serde_json::from_value(body.clone()).unwrap();
    assert_eq!(&serde_json::to_value(&request).unwrap(), body);
    let d = Params::default();
    let defaults = ProcessParams {
        mask_k: d.mask_k,
        mask_window: d.mask_window as u32,
        baseline_degree: d.baseline_degree,
        line_window_kms: None,
        eta: d.eta,
        r0_kpc: d.r0_kpc,
        v0_kms: d.v0_kms,
        tangent_smoothing_kms: d.tangent_smoothing_kms,
    };
    assert_eq!(request.params, defaults);

    let ranges = vec![[0, 2]];
    for (json, want) in [
        (
            json!({ "kind": "load", "id": "x", "ranges": [[0, 2]], "tSysLoadK": 300.0 }),
            ReferenceRequest::Load { id: "x".into(), ranges: ranges.clone(), t_sys_load_k: Some(300.0) },
        ),
        (
            json!({ "kind": "load", "id": "x", "ranges": [[0, 2]], "tSysLoadK": null }),
            ReferenceRequest::Load { id: "x".into(), ranges: ranges.clone(), t_sys_load_k: None },
        ),
        (json!({ "kind": "same", "ranges": [[0, 2]] }), ReferenceRequest::Same { ranges: ranges.clone() }),
    ] {
        assert_eq!(serde_json::from_value::<ReferenceRequest>(json.clone()).unwrap(), want);
        assert_eq!(serde_json::to_value(&want).unwrap(), json);
    }
}

/// A complete file; every optional field is set so that the fixture shows its key.
fn sample_file() -> ProcessingFile {
    let grid = |values: Vec<f64>| Profile { v0_kms: -1.0, dv_kms: 0.5, values };
    let request = ProcessRequest {
        id: "33333333-3333-4333-8333-333333333333".into(),
        on_ranges: vec![[0, 600]],
        target: Some(Direction { l_deg: 30.0, b_deg: 0.0 }),
        reference: ReferenceRequest::Sky {
            id: "44444444-4444-4444-8444-444444444444".into(),
            ranges: vec![[0, 300], [400, 600]],
        },
        calibration: CalibrationRequest::YFactor {
            hot: Selection { id: "55555555-5555-4555-8555-555555555555".into(), ranges: vec![[0, 60]] },
            cold: Selection { id: "66666666-6666-4666-8666-666666666666".into(), ranges: vec![[0, 60]] },
            t_hot_k: 290.0,
            t_cold_k: 10.0,
        },
        pack: Some("hi4pi-sky".into()),
        params: ProcessParams {
            mask_k: 5.0,
            mask_window: 61,
            baseline_degree: 1,
            line_window_kms: Some([-60.0, 140.0]),
            eta: 0.7,
            r0_kpc: 8.5,
            v0_kms: 220.0,
            tangent_smoothing_kms: 2.5,
        },
    };
    let result = Processed {
        raw_mean: vec![1.5, 1.25],
        flagged_mean: vec![1.5, 1.0],
        ref_mean: vec![1.25, 1.0],
        flagged_fraction: 0.125,
        velocity: grid(vec![600.0, 600.0, 598.0]),
        a: vec![1.0, 1.25, 1.0],
        b: vec![0.5, 0.25, 0.0],
        a_baseline: vec![1.0, 1.0, 1.0],
        baseline: vec![0.5, 0.5, 0.5],
        t_b_baseline: vec![0.0, 0.0, 0.0],
        t_a: vec![0.0, 37.5, 0.0],
        t_b: vec![0.0, 53.5, 0.0],
        t_b_smoothed: vec![0.0, 26.75, 0.0],
        smoothing_span_kms: 2.5,
        t_sys_k: 150.0,
        t_rx_k: Some(140.0),
        line_window_kms: (-60.0, 140.0),
        rms_k: 0.5,
        expected_rms_k: 0.48,
        tangent: Some(Tangent {
            v_max_kms: 110.0,
            threshold_v_kms: 128.5,
            smoothing_kms: 2.5,
            rms_k: 0.25,
            threshold_k: 1.0,
            fit_window_kms: (88.5, 158.5),
            fit_amplitudes_k: [3.25, 19.0, 1.75],
            fit_rms_k: 0.125,
            r_kpc: 4.25,
            v_kms: 220.0,
        }),
        tangent_note: None,
    };
    let response = ProcessResponse {
        result,
        on_ranges: vec![[100, 400]],
        direction: Direction { l_deg: 30.0, b_deg: 0.25 },
        reference_direction: Some(Direction { l_deg: 110.0, b_deg: 60.0 }),
        beam_fwhm_deg: 3.75,
        sky: Some(SkyInfo {
            name: "hi4pi-sky".into(),
            version: 1,
            sha256: "ab".repeat(32),
            effective_fwhm_deg: 10.0,
            attribution: "HI4PI Collaboration 2016, A&A 594, A116".into(),
        }),
        model_k: Some(grid(vec![0.0, 37.0, 0.0])),
        reference_line_k: Some(grid(vec![0.0, 0.5, 0.0])),
        model_t_b_on_grid: Some(vec![Some(0.0), Some(52.75), Some(0.0)]),
        residual_rms_k: Some(0.43),
        warnings: vec![COARSE_PACK_WARNING.into()],
    };
    ProcessingFile {
        schema_version: 1,
        app_version: "0.2.1".into(),
        processed_at: "2026-12-08T12:00:00Z".into(),
        request,
        response,
    }
}

#[test]
fn the_file_serializes_as_the_shared_fixture() {
    let json = serde_json::to_value(sample_file()).unwrap();
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/processing-file.json");
    if std::env::var_os("UPDATE_FIXTURES").is_some() {
        std::fs::write(path, serde_json::to_string_pretty(&json).unwrap() + "\n").unwrap();
    }
    let fixture: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    assert_eq!(json, fixture);
    assert_eq!(serde_json::from_value::<ProcessingFile>(fixture.clone()).unwrap(), sample_file());

    // A file written before the display series existed still reads, with them empty.
    let mut older = fixture;
    for key in ["aBaseline", "tBBaseline", "tBSmoothed", "smoothingSpanKms"] {
        older["response"]["result"].as_object_mut().unwrap().remove(key);
    }
    for key in ["modelTBOnGrid", "residualRmsK"] {
        older["response"].as_object_mut().unwrap().remove(key);
    }
    older["response"]["sky"].as_object_mut().unwrap().remove("attribution");
    let response = serde_json::from_value::<ProcessingFile>(older).unwrap().response;
    let read = &response.result;
    assert!(read.a_baseline.is_empty() && read.t_b_baseline.is_empty() && read.t_b_smoothed.is_empty());
    assert_eq!((read.smoothing_span_kms, response.model_t_b_on_grid, response.residual_rms_k), (0.0, None, None));
    assert_eq!(response.sky.unwrap().attribution, "");
}

#[test]
fn a_result_with_a_non_finite_value_is_not_written() {
    let lab = Lab::new();
    let id = lab.record(SyntheticParams::default(), Pointing::default(), 1_796_700_000, 2);
    let ProcessingFile { mut request, response, .. } = sample_file();
    request.id = id.clone();
    assert_eq!(save(&lab.store, request.clone(), response.clone()), response);
    assert_eq!(read(&lab.store, &id).unwrap().unwrap().response, response);

    let breaks: [fn(&mut ProcessResponse); 4] = [
        |r| r.result.t_b[1] = f64::NAN,
        |r| r.result.t_rx_k = Some(f64::INFINITY),
        |r| r.result.tangent.as_mut().unwrap().rms_k = f64::NEG_INFINITY,
        |r| r.model_k.as_mut().unwrap().values[0] = f64::NAN,
    ];
    for broken in breaks {
        let mut bad = response.clone();
        broken(&mut bad);
        let out = save(&lab.store, request.clone(), bad);
        assert_eq!(out.warnings.last().map(String::as_str), Some(NON_FINITE));
        assert_eq!(read(&lab.store, &id).unwrap().unwrap().response, response, "the last good file stays");
    }
}

/// The model's resolution: the test pack (10°, 4° grid) is coarser than a 4 m beam (3.7°); for a
/// 1.2 m dish (12.3°) the kernel's σ is below the grid step; for a 0.5 m dish (29.5°) it smooths.
#[test]
fn the_model_resolution_is_reported() {
    let lab = Lab::new();
    for (dish_m, kernel) in [(4.0, false), (1.2, false), (0.5, true)] {
        let id = lab.record_with_dish(lab.sky(61), Pointing::default(), 1_796_700_000, 20, dish_m);
        let request = json!({
            "id": id,
            "onRanges": [[0, 10]],
            "target": null,
            "reference": { "kind": "same", "ranges": [[10, 20]] },
            "calibration": { "kind": "manual", "tSysK": T_SYS_K },
            "pack": PACK,
            "params": params(json!([-50.0, 50.0])),
        });
        let out = lab.run(&request).unwrap();
        let beam = beam_fwhm_deg(dish_m, HI_REST_HZ);
        let want: Vec<String> = match (dish_m, kernel) {
            (4.0, _) => vec![COARSE_PACK_WARNING.into()],
            (_, false) => vec![format!(
                "The data pack's grid is too coarse to smooth it to the beam; the model has the pack's resolution (10.00°) instead of the beam's ({beam:.2}°)."
            )],
            (_, true) => vec![],
        };
        assert_eq!(out.warnings, want, "{dish_m} m");
        assert_eq!(out.beam_fwhm_deg, beam);
        assert_eq!(out.sky.unwrap().effective_fwhm_deg, if kernel { beam } else { 10.0 }, "{dish_m} m");
    }
}

/// Tracking (30°, 0°) across its setting: spectra after it add no line to the model, as in the
/// synthetic source, and are counted once in the warning.
#[test]
fn spectra_below_the_horizon_add_no_line_and_are_reported() {
    let lab = Lab::new();
    let site = Site::default();
    let target = galactic_to_equatorial(Galactic { l_deg: 30.0, b_deg: 0.0 });
    let elevation = |t: f64| to_horizontal(target, &site, julian_date(t)).el_deg;
    let (mut up, mut down) = (transit(30.0, 0.0), transit(30.0, 0.0) + 43_200.0);
    while down - up > 0.01 {
        let mid = (up + down) / 2.0;
        if elevation(mid) >= 0.0 { up = mid } else { down = mid }
    }
    // Spectra of 10 s: 0 to 4 before the setting, 5 to 19 after.
    let (start, integration_s) = (up.round() as i64 - 50, 10.0);
    let below: Vec<bool> = (0..20).map(|i| elevation(start as f64 + (i as f64 + 0.5) * integration_s) < 0.0).collect();
    assert_eq!(below, (0..20).map(|i| i >= 5).collect::<Vec<_>>());
    let id = lab.record(SyntheticParams { integration_s, ..lab.sky(71) }, tracking(30.0, 0.0), start, 20);
    // ON 0..10 and reference 5..20 share 5..10: 5 + 10 spectra below the horizon.
    let request = json!({
        "id": id,
        "onRanges": [[0, 10]],
        "target": null,
        "reference": { "kind": "same", "ranges": [[5, 20]] },
        "calibration": { "kind": "manual", "tSysK": T_SYS_K },
        "pack": PACK,
        "params": params(json!([-50.0, 50.0])),
    });
    let out = lab.run(&request).unwrap();
    assert_eq!(out.warnings, ["15 spectra were taken with the target below the horizon.", COARSE_PACK_WARNING]);
    // Half the ON spectra see the line toward one direction.
    let sky = beam_profile(&lab.cube, 30.0, 0.0, beam_fwhm_deg(4.0, HI_REST_HZ)).profile;
    let model = out.model_k.unwrap();
    assert_eq!((model.v0_kms, model.dv_kms), (sky.v0_kms, sky.dv_kms));
    for (got, want) in model.values.iter().zip(&sky.values) {
        assert!((got - 0.5 * ETA * want).abs() < 1e-9, "{got} vs {}", 0.5 * ETA * want);
    }
    assert!(out.reference_line_k.unwrap().values.iter().all(|v| *v == 0.0));
}

#[test]
fn the_mean_longitude_is_circular() {
    let g = |l_deg: f64| Galactic { l_deg, b_deg: 1.0 };
    let across = mean_direction(&[g(359.5), g(0.5)]);
    assert!(across.l_deg < 360.0 && across.l_deg.min(360.0 - across.l_deg) < 1e-9, "{across:?}");
    assert!((across.b_deg - 1.0).abs() < 1e-12);
    assert!((mean_direction(&[g(350.0), g(20.0)]).l_deg - 5.0).abs() < 1e-9);
    assert!((mean_direction(&[g(10.0), g(20.0), g(30.0)]).l_deg - 20.0).abs() < 1e-9);
}

fn same_reference(
    lab: &Lab,
    id: &str,
    on: Value,
    pack: Option<&str>,
    duration: Option<f64>,
) -> Result<Vec<SpectrumRange>, String> {
    let request: SameReferenceRequest =
        serde_json::from_value(json!({ "id": id, "onRanges": on, "pack": pack, "durationS": duration })).unwrap();
    suggest_same_reference(&lab.store, &lab.packs, &request).map_err(|e| match e {
        CommandError::Message(m) => m,
        CommandError::Fields(f) => panic!("unexpected field errors {f:?}"),
    })
}

#[test]
fn outside_lists_the_gaps_between_ranges() {
    assert_eq!(outside(&[], 5), vec![0..5]);
    assert_eq!(outside(&[2..3, 0..1], 5), vec![1..2, 3..5]);
    assert_eq!(outside(&[0..2, 1..5], 5), Vec::<Range<usize>>::new());
    assert_eq!(outside(&[1..2, 3..3], 3), vec![0..1, 2..3]);
}

/// A 4-hour drift of 60 s spectra with the ON range in the middle: the default 10 minute reference is
/// the window outside it with the smallest mean W, checked against a brute-force scan of every window
/// with W computed directly for each spectrum (the command reuses a profile within 0.1 deg).
#[test]
fn the_same_recording_reference_is_the_weakest_window_outside_the_on_range() {
    let lab = Lab::new();
    let site = Site::default();
    let (n, integration_s) = (240usize, 60.0);
    let start = (transit(30.0, 0.0) - n as f64 * integration_s / 2.0).round() as i64;
    let pointing = Pointing { elevation_deg: 60.0, ..Pointing::default() };
    let id = lab.record(SyntheticParams { integration_s, ..lab.sky(31) }, pointing, start, n);
    let on = [110usize, 130];

    let got = same_reference(&lab, &id, json!([on]), Some(PACK), None).unwrap();
    assert_eq!(got.len(), 1);
    let [from, to] = got[0];
    assert_eq!(to - from, 10, "600 s of 60 s spectra");
    assert!(to <= on[0] as u64 || from >= on[1] as u64, "{got:?} overlaps the ON range");

    let beam = beam_fwhm_deg(4.0, HI_REST_HZ);
    let w: Vec<f64> = (0..n)
        .map(|i| {
            let jd = julian_date(rt_core::observation::spectrum_time_unix_s(start as f64, i as u64, integration_s));
            let e =
                to_equatorial(Horizontal { az_deg: pointing.azimuth_deg, el_deg: pointing.elevation_deg }, &site, jd);
            let g = rt_core::astro::to_galactic(e);
            velocity_integral(&beam_profile(&lab.cube, g.l_deg, g.b_deg, beam).profile)
        })
        .collect();
    let mean = |s: usize| w[s..s + 10].iter().sum::<f64>() / 10.0;
    let allowed: Vec<usize> = (0..=n - 10).filter(|&s| s + 10 <= on[0] || s >= on[1]).collect();
    let best = allowed.iter().map(|&s| mean(s)).fold(f64::INFINITY, f64::min);
    let worst = allowed.iter().map(|&s| mean(s)).fold(0.0, f64::max);
    eprintln!(
        "window {from}..{to}: mean W {:.2}, brute-force minimum {best:.2}, maximum {worst:.2} K km/s",
        mean(from as usize)
    );
    assert!(worst > 1.5 * best, "the test sky does not vary along the drift");
    assert!(mean(from as usize) <= best * 1.02, "{} vs {best}", mean(from as usize));
}

#[test]
fn the_same_recording_reference_handles_short_blocks_and_errors() {
    let lab = Lab::new();
    let id = lab.record(SyntheticParams { integration_s: 60.0, ..lab.sky(32) }, Pointing::default(), 1_796_700_000, 30);
    // No pack.
    assert_eq!(
        same_reference(&lab, &id, json!([[0, 5]]), None, None).unwrap_err(),
        "Choosing a reference by hydrogen needs an installed data pack."
    );
    // Outside blocks 0..5 (5), 8..20 (12), 25..30 (5); a 10-spectrum window fits only the second.
    let on = json!([[5, 8], [20, 25]]);
    let got = same_reference(&lab, &id, on.clone(), Some(PACK), None).unwrap();
    assert!(got[0][0] >= 8 && got[0][1] <= 20 && got[0][1] - got[0][0] == 10, "{got:?}");
    // 20 spectra do not fit anywhere: the largest block.
    assert_eq!(same_reference(&lab, &id, on, Some(PACK), Some(1200.0)).unwrap(), vec![[8, 20]]);
    // The whole recording is ON.
    assert!(same_reference(&lab, &id, json!([[0, 30]]), Some(PACK), None).unwrap_err().contains("cover the whole"));
    assert!(same_reference(&lab, &id, json!([[0, 31]]), Some(PACK), None).is_err());
    assert!(same_reference(&lab, &id, json!([[0, 5]]), Some(PACK), Some(0.0)).is_err());
}

/// A target narrows the whole-file ON range to the target selection first, so the suggestion fits
/// outside it instead of failing on an ON range that covers the recording.
#[test]
fn the_same_recording_reference_avoids_the_target_selection() {
    let lab = Lab::new();
    let target = galactic_to_equatorial(Galactic { l_deg: 30.0, b_deg: 0.0 });
    let pointing =
        Pointing { elevation_deg: 90.0 - Site::default().latitude_deg + target.dec_deg, ..Pointing::default() };
    let (n, integration_s) = (240, 10.0);
    let start = (transit(30.0, 0.0) - n as f64 * integration_s / 2.0).round() as i64;
    let id = lab.record(SyntheticParams { integration_s, ..lab.sky(22) }, pointing, start, n);
    let suggest = |target: Value| {
        let request = json!({ "id": id, "onRanges": [[0, n]], "target": target, "pack": PACK, "durationS": 300.0 });
        suggest_same_reference(&lab.store, &lab.packs, &serde_json::from_value(request).unwrap())
    };
    assert!(suggest(Value::Null).is_err(), "the whole file is ON without a target");
    let got = suggest(json!({ "lDeg": 30.0, "bDeg": 0.0 })).unwrap();
    let whole = ranges(&[[0, n as u64]]);
    let selection =
        Loaded::read(&lab.store, &id, "ON").unwrap().near(&whole, Direction { l_deg: 30.0, b_deg: 0.0 }).unwrap();
    assert_eq!(selection.len(), 1);
    let [from, to] = got[0];
    assert_eq!(to - from, 30, "300 s of 10 s spectra");
    assert!(to as usize <= selection[0].start || from as usize >= selection[0].end, "{got:?} overlaps {selection:?}");
}

#[test]
fn the_same_recording_reference_is_for_fixed_recordings_only() {
    let lab = Lab::new();
    let id = lab.record(lab.sky(33), tracking(30.0, 0.0), transit(30.0, 0.0).round() as i64, 20);
    let error = same_reference(&lab, &id, json!([[0, 5]]), Some(PACK), None).unwrap_err();
    assert_eq!(error, "A same-recording reference by hydrogen applies to fixed (drift) recordings only.");
}

#[test]
fn reference_suggest_checks_the_dish_and_the_rest_frequency() {
    let lab = Lab::new();
    let request = |dish: f64, rest: Option<f64>| SuggestRequest {
        pack: PACK.into(),
        site: Site::default(),
        unix_s: DEC_8_2026,
        target_elevation_deg: 45.0,
        dish_diameter_m: dish,
        rest_hz: rest,
    };
    let message = |r: SuggestRequest| match suggest(&lab.packs, &r) {
        Err(CommandError::Message(m)) => m,
        other => panic!("{other:?}"),
    };
    assert_eq!(message(request(0.2, None)), "Dish diameter must be between 0.3 and 100 meters.");
    assert_eq!(message(request(f64::NAN, None)), "Dish diameter must be between 0.3 and 100 meters.");
    assert_eq!(message(request(4.0, Some(1e9 * 3.0))), "Rest frequency must be 24 MHz to 2.2 GHz.");
    assert!(suggest(&lab.packs, &request(100.0, Some(24e6))).unwrap().is_some());
}

/// The rotation curve takes the stored tangent result of every processed observation, with R and V for
/// the requested constants and the recording's source; runs without a tangent, damaged files,
/// unprocessed observations and observations marked invalid add nothing.
#[test]
fn the_rotation_curve_lists_the_stored_tangents_with_the_requested_constants() {
    let lab = Lab::new();
    let record = |params: SyntheticParams| lab.record(params, Pointing::default(), 1_796_700_000, 2);
    let plain = |seed| SyntheticParams { seed, ..SyntheticParams::default() };
    let (with, without, damaged, _unprocessed) =
        (record(plain(81)), record(plain(82)), record(plain(83)), record(plain(84)));
    let (pack_sky, invalid) = (record(lab.sky(85)), record(plain(86)));
    let ProcessingFile { mut request, response, .. } = sample_file();
    for id in [&with, &pack_sky, &invalid] {
        request.id = id.clone();
        save(&lab.store, request.clone(), response.clone());
    }
    let mut no_tangent = response.clone();
    no_tangent.result.tangent = None;
    no_tangent.result.tangent_note = Some("No tangent velocity.".into());
    request.id = without;
    save(&lab.store, request, no_tangent);
    lab.store.write_processing(&damaged, b"{\"schemaVersion\": 1").unwrap();
    let invalidation = Invalidation {
        at: "2026-12-08T12:00:00.000Z".into(),
        by: "11111111-1111-4111-8111-111111111111".into(),
        reason: "Dish was not tracking.".into(),
    };
    let sync = SyncState {
        uploaded_at: "2026-12-08T11:00:00.000Z".into(),
        owner_id: invalidation.by.clone(),
        invalidation: Some(invalidation),
        server: None,
    };
    lab.store.mark_uploaded(&invalid, &sync).unwrap();

    let sin_l = 30f64.to_radians().sin();
    for (r0, v0) in [(8.5, 220.0), (8.15, 236.0)] {
        let points = tangents(&lab.store, r0, v0).unwrap();
        let want = |id: &String| {
            let meta = lab.store.get(id).unwrap().meta;
            TangentPoint {
                id: id.clone(),
                target_name: "test".into(),
                started_at: meta.started_at,
                source: SourceKind::Synthetic,
                sky: meta.synthetic.unwrap().sky,
                l_deg: 30.0,
                b_deg: 0.25,
                v_max_kms: 110.0,
                threshold_v_kms: 128.5,
                smoothing_kms: 2.5,
                threshold_k: 1.0,
                r_kpc: r0 * sin_l,
                v_kms: 110.0 + v0 * sin_l,
            }
        };
        let mut wanted = [want(&with), want(&pack_sky)];
        // Equal R: the order of the store's list, newest first, then the id.
        wanted.sort_by(|a, b| a.id.cmp(&b.id));
        let mut got = points.clone();
        got.sort_by(|a, b| a.id.cmp(&b.id));
        assert_eq!(got, wanted);
        assert_eq!(got.iter().filter(|p| p.sky.as_ref().is_some_and(|s| s.name == lab.pack)).count(), 1);
    }
    for (r0, v0) in [(0.0, 220.0), (8.5, f64::NAN), (-8.5, 220.0), (8.5, 0.0)] {
        let error = tangents(&lab.store, r0, v0).unwrap_err();
        assert!(
            matches!(error, CommandError::Message(m) if m == "R0 and V0 must be finite numbers greater than zero.")
        );
    }
}

#[test]
fn a_tangent_point_serializes_as_the_shared_fixture() {
    let point = TangentPoint {
        id: "33333333-3333-4333-8333-333333333333".into(),
        target_name: "l = 30°".into(),
        started_at: "2026-12-08T20:00:00.000Z".into(),
        source: SourceKind::Synthetic,
        sky: Some(PackSky { name: "hi4pi-sky".into(), version: 1, sha256: "ab".repeat(32), eta: 0.7 }),
        l_deg: 30.0,
        b_deg: 0.25,
        v_max_kms: 110.0,
        threshold_v_kms: 128.5,
        smoothing_kms: 2.5,
        threshold_k: 1.0,
        r_kpc: 4.25,
        v_kms: 220.0,
    };
    let json = serde_json::to_value(&point).unwrap();
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/tangent-point.json");
    if std::env::var_os("UPDATE_FIXTURES").is_some() {
        std::fs::write(path, serde_json::to_string_pretty(&json).unwrap() + "\n").unwrap();
    }
    let fixture: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    assert_eq!(json, fixture);
}
