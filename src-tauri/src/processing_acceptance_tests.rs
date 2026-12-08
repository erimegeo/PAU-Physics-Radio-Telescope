//! The acceptance criteria of the HI processing (spec "Parça 3'ün bitmiş sayılma ölçütü"), end to end:
//! synthetic recordings with the pack as the sky, written to a temporary store as the app writes them,
//! processed through the command functions. Every case: 4 m dish, 1 s spectra, the default band (2048
//! channels, 2.4 MHz), the default site, the target at least 30° high, the fit to the pack model and the
//! default parameters (2.5 km/s smoothing for the threshold crossing, which noise on the raw 0.25 km/s
//! channels pushes outward). v_t is the edge fit's terminal velocity (threshold methods over-estimate it,
//! McClure-Griffiths and Dickey 2007), compared with the same method on the noise-free pack profile.
//!
//! Each case runs with the committed test pack; its `real_pack_` twin is ignored and reads the pack file
//! named by `RT_REAL_PACK` (`cargo test -p pau-radio-telescope --release --lib -- --ignored real_pack
//! --nocapture --test-threads=1`).
//! The manual T_sys and Y-factor paths are tested in rt-core (`manual_calibration_recovers_the_line`,
//! `y_factor_gives_receiver_and_system_temperature`, `y_factor_calibration_runs_through_the_pipeline`).

use rt_core::astro::{Galactic, galactic_to_equatorial, julian_date, to_horizontal};
use rt_core::observation::{Pointing, Site};
use rt_core::synthetic::SyntheticParams;
use rt_observe::SyncState;
use serde_json::{Value, json};

use super::tests::{ETA, Lab, T_SYS_K, noise_free_v_t, params, tracking, transit};
use super::*;

/// System temperature on a 50 Ω load at the ambient 290 K: the receiver temperature of the synthetic sky
/// recordings (150 K less 10 K of cold sky, the Y-factor defaults) plus the load's 290 K.
const T_SYS_LOAD_K: f64 = 430.0;
/// Spectra of 1 s in ten minutes.
const TEN_MINUTES: usize = 600;
const LONGITUDES: [f64; 5] = [20.0, 30.0, 40.0, 50.0, 60.0];

fn real_lab() -> Lab {
    let path = std::env::var("RT_REAL_PACK").expect("RT_REAL_PACK must name the real pack file");
    Lab::with_pack(&std::fs::read(path).unwrap())
}

fn elevation_deg(l_deg: f64, b_deg: f64, unix_s: f64) -> f64 {
    let target = galactic_to_equatorial(Galactic { l_deg, b_deg });
    to_horizontal(target, &Site::default(), julian_date(unix_s)).el_deg
}

/// The target is at least 30° high from `from` to `to` (s); within half a day of its transit the
/// elevation is lowest at one end of the span.
fn assert_high(l_deg: f64, from: i64, to: i64) {
    for t in [from, to] {
        let el = elevation_deg(l_deg, 0.0, t as f64);
        assert!(el >= 30.0, "l = {l_deg}°: elevation {el:.1}° at {t}");
    }
}

/// A run's numbers against the criteria.
struct Outcome {
    case: String,
    t_sys_k: f64,
    synthetic_t_sys_k: f64,
    residual_k: f64,
    expected_k: f64,
    /// Diagnostic only: √mean((T_on + T_A)²)/T_on over the residual's points. Radiometer noise scales with
    /// T_on + T_A, and `expected_k` takes T_A = 0 (outside the line window).
    line_factor: f64,
    v_t_kms: f64,
    noise_free_kms: f64,
    /// For information: the threshold crossing, and the first-quadrant terminal velocity curve of
    /// McClure-Griffiths and Dickey 2016 (ApJ 831, 124, Fig. 3), 172.5·(1 − sin l) + 20.7 km/s.
    threshold_v_kms: f64,
    published_kms: f64,
    l_deg: f64,
    r_kpc: f64,
    v_kms: f64,
}

impl Outcome {
    fn of(case: impl Into<String>, out: &ProcessResponse, synthetic_t_sys_k: f64) -> Self {
        let case = case.into();
        let r = &out.result;
        let tangent = r.tangent.unwrap_or_else(|| panic!("{case}: no tangent: {:?}", r.tangent_note));
        // Every ON recording here has T_sys = 150 K; the model on the grid is on the T_B scale.
        let (lo, hi) = r.line_window_kms;
        let squares: Vec<f64> = (out.model_t_b_on_grid.as_ref().unwrap().iter().enumerate())
            .filter(|(j, _)| (lo..=hi).contains(&(r.velocity.v0_kms + *j as f64 * r.velocity.dv_kms)))
            .filter_map(|(_, m)| m.map(|m| ((T_SYS_K + ETA * m) / T_SYS_K).powi(2)))
            .collect();
        let residual_k = out.residual_rms_k.unwrap_or_else(|| panic!("{case}: no residual rms against the pack"));
        let model = out.model_k.as_ref().unwrap();
        let noise_free_kms = noise_free_v_t(r, model, tangent.smoothing_kms, tangent.threshold_k)
            .unwrap_or_else(|note| panic!("{case}: no noise-free tangent: {note}"));
        Self {
            case,
            t_sys_k: r.t_sys_k,
            synthetic_t_sys_k,
            residual_k,
            expected_k: r.expected_rms_k,
            line_factor: (squares.iter().sum::<f64>() / squares.len() as f64).sqrt(),
            v_t_kms: tangent.v_max_kms,
            noise_free_kms,
            threshold_v_kms: tangent.threshold_v_kms,
            published_kms: 172.5 * (1.0 - out.direction.l_deg.to_radians().sin()) + 20.7,
            l_deg: out.direction.l_deg,
            r_kpc: tangent.r_kpc,
            v_kms: tangent.v_kms,
        }
    }

    fn ratio(&self) -> f64 {
        self.residual_k / self.expected_k
    }

    fn passes(&self) -> bool {
        self.ratio() < 1.5 && (self.v_t_kms - self.noise_free_kms).abs() <= 3.0
    }

    fn row(&self) -> String {
        format!(
            "| {} | {:.2} | {:.0} | {:.4} | {:.4} | {:.3} | {:.3} | {:.2} | {:.2} | {:+.2} | {:.2} | {:.1} | {:+.1} | {:.3} | {:.3} | {:.1} | {} |",
            self.case,
            self.t_sys_k,
            self.synthetic_t_sys_k,
            self.residual_k,
            self.expected_k,
            self.ratio(),
            self.line_factor,
            self.v_t_kms,
            self.noise_free_kms,
            self.v_t_kms - self.noise_free_kms,
            self.threshold_v_kms,
            self.published_kms,
            self.v_t_kms - self.published_kms,
            self.l_deg,
            self.r_kpc,
            self.v_kms,
            if self.passes() { "pass" } else { "FAIL" },
        )
    }
}

/// Prints every row before checking any, so a failure still reports all the numbers.
fn check(outcomes: &[Outcome]) {
    eprintln!(
        "| Case | T_sys fit (K) | synthetic (K) | residual rms (K) | expected (K) | ratio | line factor | v_t | noise-free | Δ (km/s) | threshold crossing | MG&D 2016 | v_t − MG&D | l (°) | R (kpc) | V (km/s) | |"
    );
    for outcome in outcomes {
        eprintln!("{}", outcome.row());
    }
    for o in outcomes {
        assert!(o.ratio() < 1.5, "{}: residual rms {} K is not below 1.5 × {} K", o.case, o.residual_k, o.expected_k);
        let off = o.v_t_kms - o.noise_free_kms;
        assert!(
            off.abs() <= 3.0,
            "{}: v_t {} km/s is {off:+.2} km/s from the noise-free {}",
            o.case,
            o.v_t_kms,
            o.noise_free_kms
        );
    }
}

/// Neither the run nor the same method on the noise-free pack profile finds an edge: both fits end at the
/// edge of their windows. The noise-free search uses the default 2.5 km/s and the 1 K floor of the
/// threshold (3σ of every run here is below 1 K).
fn no_edge_in_either(out: &ProcessResponse, l: f64) {
    let r = &out.result;
    let note = r.tangent_note.as_deref().unwrap_or_else(|| panic!("l = {l}°: a tangent {:?}", r.tangent));
    let noise_free = noise_free_v_t(r, out.model_k.as_ref().unwrap(), 2.5, 1.0).unwrap_err();
    eprintln!("(a) l = {l}°: {note} Noise-free: {noise_free}");
    let reason = "the edge fit ended at the edge of its window";
    assert!(note.contains(reason) && noise_free.contains(reason), "l = {l}°: {note} / noise-free: {noise_free}");
}

fn no_spectra_below_the_horizon(out: &ProcessResponse) {
    assert!(!out.warnings.iter().any(|w| w.contains("below the horizon")), "{:?}", out.warnings);
}

/// Ten minutes tracking (l, 0°) up to its transit, then ten minutes tracking the reference direction the
/// pack suggests for the start; returns the IDs of both recordings.
fn target_and_sky_reference(lab: &Lab, l_deg: f64, seed: u32) -> (String, String) {
    let start = transit(l_deg, 0.0).round() as i64 - TEN_MINUTES as i64;
    assert_high(l_deg, start, start + 2 * TEN_MINUTES as i64);
    let on = lab.record(lab.sky(seed), tracking(l_deg, 0.0), start, TEN_MINUTES);
    let request = SuggestRequest {
        pack: lab.pack.clone(),
        site: Site::default(),
        unix_s: start as f64,
        target_elevation_deg: elevation_deg(l_deg, 0.0, start as f64),
        dish_diameter_m: 4.0,
        rest_hz: None,
    };
    let s = suggest(&lab.packs, &request).unwrap().expect("a reference direction");
    eprintln!(
        "l = {l_deg}°: reference at az {:.0}°, el {:.0}° (l = {:.1}°, b = {:.1}°), W = {:.1} K km/s",
        s.az_deg, s.el_deg, s.l_deg, s.b_deg, s.w_k_kms
    );
    let off = lab.record(lab.sky(seed + 1), tracking(s.l_deg, s.b_deg), start + TEN_MINUTES as i64, TEN_MINUTES);
    (on, off)
}

fn fit(lab: &Lab, on: &str, reference: Value) -> ProcessResponse {
    let out = lab
        .run(&json!({
            "id": on,
            "onRanges": [[0, TEN_MINUTES]],
            "target": null,
            "reference": reference,
            "calibration": { "kind": "fit" },
            "pack": lab.pack,
            "params": params(Value::Null),
        }))
        .unwrap();
    no_spectra_below_the_horizon(&out);
    out
}

fn sky(id: &str) -> Value {
    json!({ "kind": "sky", "id": id, "ranges": [[0, TEN_MINUTES]] })
}

/// (a) l = 20° to 60°, tracking, each with a sky reference in the suggested direction; the rotation curve
/// then has a point for each. `no_edge`: longitudes where the pack's own noise-free profile has no edge
/// inside the fit window, and the run must agree (the 10° test pack at 60°: its wing is smeared over more
/// than the 40 km/s below the threshold crossing, so the best v_t sits at the window's lower end).
fn tracking_with_sky_references(lab: &Lab, no_edge: &[f64]) {
    let mut outcomes = Vec::new();
    let mut ids = Vec::new();
    for (k, l) in LONGITUDES.into_iter().enumerate() {
        let (on, off) = target_and_sky_reference(lab, l, 100 + 10 * k as u32);
        let out = fit(lab, &on, sky(&off));
        assert_eq!(out.direction.l_deg.round(), l);
        if no_edge.contains(&l) {
            no_edge_in_either(&out, l);
            continue;
        }
        outcomes.push(Outcome::of(format!("(a) l = {l}°"), &out, T_SYS_K));
        ids.push((on, l));
    }
    check(&outcomes);

    for (r0, v0) in [(8.5, 220.0), (8.15, 236.0)] {
        let points = tangents(&lab.store, r0, v0).unwrap();
        assert_eq!(points.len(), LONGITUDES.len() - no_edge.len(), "one point for each target with an edge");
        for (id, l) in &ids {
            let p = points.iter().find(|p| &p.id == id).unwrap();
            let sin_l = l.to_radians().sin();
            assert!((p.r_kpc - r0 * sin_l).abs() < 1e-9, "R {} for l = {l}°", p.r_kpc);
            assert!((p.v_kms - (p.v_max_kms + v0 * sin_l)).abs() < 1e-9, "V {} for l = {l}°", p.v_kms);
        }
    }
}

/// (b) l = 30°, tracking, with a recording on a 50 Ω load as the reference.
fn tracking_with_a_load_reference(lab: &Lab) {
    let l = 30.0;
    let start = transit(l, 0.0).round() as i64 - TEN_MINUTES as i64;
    assert_high(l, start, start + TEN_MINUTES as i64);
    let on = lab.record(lab.sky(200), tracking(l, 0.0), start, TEN_MINUTES);
    // The same band and gain shape with no line: no components and no pack sky.
    let load = SyntheticParams {
        seed: 201,
        system_temperature_k: T_SYS_LOAD_K,
        components: Vec::new(),
        sky: None,
        ..SyntheticParams::default()
    };
    let load = lab.record(load, Pointing::default(), start + TEN_MINUTES as i64, TEN_MINUTES);
    let reference = json!({ "kind": "load", "id": load, "ranges": [[0, TEN_MINUTES]], "tSysLoadK": T_SYS_LOAD_K });
    let out = fit(lab, &on, reference);
    assert_eq!(out.reference_direction, None);
    assert!(out.reference_line_k.is_none());
    // The fit finds the scale of P_on/P_load, the system temperature on the load.
    check(&[Outcome::of("(b) l = 30°, 50 Ω load", &out, T_SYS_LOAD_K)]);
}

/// (c) l = 30°, fixed pointing where the target culminates, 60 minutes of drift; the ON spectra are those
/// within half the beam of the target and the reference is the window the pack suggests in the same recording.
fn drift_with_a_same_recording_reference(lab: &Lab) {
    let (l, n) = (30.0, 6 * TEN_MINUTES);
    let culmination = transit(l, 0.0);
    let beam = to_horizontal(
        galactic_to_equatorial(Galactic { l_deg: l, b_deg: 0.0 }),
        &Site::default(),
        julian_date(culmination),
    );
    let pointing = Pointing { azimuth_deg: beam.az_deg, elevation_deg: beam.el_deg, ..Pointing::default() };
    let start = culmination.round() as i64 - n as i64 / 2;
    assert_high(l, start, start + n as i64);
    let id = lab.record(lab.sky(300), pointing, start, n);
    let target = json!({ "lDeg": l, "bDeg": 0.0 });
    let suggestion = json!({ "id": id, "onRanges": [[0, n]], "target": target, "pack": lab.pack });
    let reference =
        suggest_same_reference(&lab.store, &lab.packs, &serde_json::from_value(suggestion).unwrap()).unwrap();
    assert!(reference.len() == 1 && reference[0][1] - reference[0][0] == TEN_MINUTES as u64, "{reference:?}");
    let out = lab
        .run(&json!({
            "id": id,
            "onRanges": [[0, n]],
            "target": target,
            "reference": { "kind": "same", "ranges": reference },
            "calibration": { "kind": "fit" },
            "pack": lab.pack,
            "params": params(Value::Null),
        }))
        .unwrap();
    let on: u64 = out.on_ranges.iter().map(|[from, to]| to - from).sum();
    // The drift changes Δv_LSR across the ON spectra, so they are regridded with different sub-channel
    // shifts and the interpolation averages neighbouring channels' noise (a residual below `expected`).
    let lsr = Loaded::read(&lab.store, &id, "ON").unwrap().lsr_kms;
    let on_lsr: Vec<f64> =
        out.on_ranges.iter().flat_map(|[from, to]| lsr[*from as usize..*to as usize].to_vec()).collect();
    let spread =
        on_lsr.iter().fold(f64::NEG_INFINITY, |a, b| a.max(*b)) - on_lsr.iter().fold(f64::INFINITY, |a, b| a.min(*b));
    eprintln!("(c): ON spectra {:?} ({on} s), Δv_LSR spread {spread:.2} km/s, reference {reference:?}", out.on_ranges);
    assert!(out.on_ranges.iter().all(|[from, to]| *to <= reference[0][0] || *from >= reference[0][1]));
    check(&[Outcome::of("(c) l = 30°, 60 min drift", &out, T_SYS_K)]);
}

/// (d) An observation written by an older app (schema 1: no rest frequency, no `flags.u8`) and one
/// downloaded from the server (no rest frequency, no `flags.u8`, a sync record) process like any other.
fn old_and_downloaded_observations(lab: &Lab) {
    let (recorded, off) = target_and_sky_reference(lab, 30.0, 400);
    let local = lab.store.get(&recorded).unwrap().meta;
    let bytes = lab.store.read_spectra(&recorded).unwrap();
    let sync = SyncState {
        uploaded_at: "2026-12-08T12:00:00.000Z".into(),
        owner_id: "11111111-1111-4111-8111-111111111111".into(),
        invalidation: None,
        server: None,
    };
    // A download carries the server's columns only, as `metaFromRow` in the interface builds it.
    let downloaded = ObservationMeta {
        id: "22222222-2222-4222-8222-222222222222".into(),
        rest_frequency_hz: None,
        max_hold: None,
        rfi: None,
        reference: false,
        ..local.clone()
    };
    lab.store.import(&downloaded, &bytes, &sync).unwrap();
    let old =
        ObservationMeta { id: "33333333-3333-4333-8333-333333333333".into(), schema_version: 1, ..downloaded.clone() };
    lab.store.import(&old, &bytes, &sync).unwrap();
    lab.store.clear_uploaded(&old.id).unwrap();
    // meta.json as schema 1 wrote it: without the keys schema 2 added.
    let mut json = serde_json::to_value(&old).unwrap();
    for key in ["restFrequencyHz", "maxHold", "rfi", "reference"] {
        json.as_object_mut().unwrap().remove(key);
    }
    json["hardware"].as_object_mut().unwrap().remove("dishDiameterM");
    for key in ["rfi", "sky"] {
        json["synthetic"].as_object_mut().unwrap().remove(key);
    }
    let path = lab.dir.path().join("observations").join(&old.id).join("meta.json");
    std::fs::write(path, serde_json::to_vec_pretty(&json).unwrap()).unwrap();

    let mut outcomes = Vec::new();
    for (case, id) in [("(d) downloaded", &downloaded.id), ("(d) schema 1", &old.id)] {
        let meta = lab.store.get(id).unwrap().meta;
        assert_eq!((meta.rest_frequency_hz, lab.store.read_flags(id).unwrap()), (None, None), "{case}");
        let out = fit(lab, id, sky(&off));
        assert_eq!(read(&lab.store, id).unwrap().unwrap().response, out, "{case}: processing.json");
        outcomes.push(Outcome::of(case, &out, T_SYS_K));
    }
    assert_eq!(lab.store.get(&old.id).unwrap().meta.schema_version, 1);
    check(&outcomes);
}

#[test]
fn a_tracking_with_sky_references() {
    tracking_with_sky_references(&Lab::new(), &[60.0]);
}

#[test]
fn b_tracking_with_a_load_reference() {
    tracking_with_a_load_reference(&Lab::new());
}

#[test]
fn c_drift_with_a_same_recording_reference() {
    drift_with_a_same_recording_reference(&Lab::new());
}

#[test]
fn d_old_and_downloaded_observations() {
    old_and_downloaded_observations(&Lab::new());
}

#[test]
#[ignore = "needs the real pack in RT_REAL_PACK"]
fn real_pack_a_tracking_with_sky_references() {
    tracking_with_sky_references(&real_lab(), &[]);
}

#[test]
#[ignore = "needs the real pack in RT_REAL_PACK"]
fn real_pack_b_tracking_with_a_load_reference() {
    tracking_with_a_load_reference(&real_lab());
}

#[test]
#[ignore = "needs the real pack in RT_REAL_PACK"]
fn real_pack_c_drift_with_a_same_recording_reference() {
    drift_with_a_same_recording_reference(&real_lab());
}

#[test]
#[ignore = "needs the real pack in RT_REAL_PACK"]
fn real_pack_d_old_and_downloaded_observations() {
    old_and_downloaded_observations(&real_lab());
}
