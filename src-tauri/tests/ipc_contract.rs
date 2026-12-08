//! IPC contract between the UI and the Rust commands.
//!
//! `fixtures/ipc.json` holds one request body per command, as sent by the UI. These tests send the
//! bodies to the real commands; `src/observe/api.test.ts` checks the TypeScript wrappers against
//! the same file for command name and body. A change on either side that breaks the contract
//! fails one of the two suites.

use std::sync::mpsc;
use std::time::Duration;

use pau_radio_telescope_lib::observe::{FINISHED_EVENT, ObserveState};
use pau_radio_telescope_lib::packs::PacksState;
use pau_radio_telescope_lib::with_commands;
use serde_json::{Value, json};
use tauri::Listener;
use tauri::ipc::{CallbackFn, InvokeBody, InvokeResponseBody};
use tauri::test::{INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets};
use tauri::webview::InvokeRequest;
use tauri::{App, WebviewWindow, WebviewWindowBuilder};

const PLACEHOLDER_ID: &str = "00000000-0000-4000-8000-000000000000";

/// Origin of the app's own page, from which IPC requests reach the commands.
const LOCAL_ORIGIN: &str =
    if cfg!(any(windows, target_os = "android")) { "http://tauri.localhost" } else { "tauri://localhost" };

struct Harness {
    _dir: tempfile::TempDir,
    app: App<MockRuntime>,
    webview: WebviewWindow<MockRuntime>,
    fixtures: Value,
}

impl Harness {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let state =
            ObserveState::open(dir.path().join("observations"), dir.path().join("settings.json"), "test-device")
                .unwrap();
        let packs = PacksState::open(dir.path().join("packs")).unwrap();
        let app = with_commands(mock_builder()).manage(state).manage(packs).build(mock_context(noop_assets())).unwrap();
        let webview = WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
        let fixtures = serde_json::from_str(include_str!("fixtures/ipc.json")).unwrap();
        Self { _dir: dir, app, webview, fixtures }
    }

    fn body(&self, command: &str) -> Value {
        self.fixtures.get(command).unwrap_or_else(|| panic!("missing fixture: {command}")).clone()
    }

    /// Fixture body with the placeholder ID replaced by `id`.
    fn body_for(&self, command: &str, id: &str) -> Value {
        let mut body = self.body(command);
        assert_eq!(body["id"], PLACEHOLDER_ID);
        body["id"] = json!(id);
        body
    }

    fn raw(&self, command: &str, body: Value) -> Result<InvokeResponseBody, Value> {
        get_ipc_response(
            &self.webview,
            InvokeRequest {
                cmd: command.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: LOCAL_ORIGIN.parse().unwrap(),
                body: InvokeBody::Json(body),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.to_string(),
            },
        )
    }

    /// Request with a raw byte body and headers, as sent by `invoke(command, bytes, { headers })`.
    fn raw_body(&self, command: &str, body: Vec<u8>, headers: &[(&str, &str)]) -> Result<InvokeResponseBody, Value> {
        let mut map = tauri::http::HeaderMap::new();
        for (name, value) in headers {
            map.insert(
                tauri::http::HeaderName::from_bytes(name.as_bytes()).unwrap(),
                tauri::http::HeaderValue::from_str(value).unwrap(),
            );
        }
        get_ipc_response(
            &self.webview,
            InvokeRequest {
                cmd: command.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: LOCAL_ORIGIN.parse().unwrap(),
                body: InvokeBody::Raw(body),
                headers: map,
                invoke_key: INVOKE_KEY.to_string(),
            },
        )
    }

    fn call(&self, command: &str, body: Value) -> Result<Value, Value> {
        self.raw(command, body).map(|response| response.deserialize::<Value>().unwrap())
    }

    fn ok(&self, command: &str) -> Value {
        self.call(command, self.body(command)).unwrap_or_else(|e| panic!("{command} failed: {e}"))
    }

    fn finished_events(&self) -> mpsc::Receiver<Value> {
        let (sender, receiver) = mpsc::channel();
        self.app.listen(FINISHED_EVENT, move |event| {
            let _ = sender.send(serde_json::from_str(event.payload()).unwrap());
        });
        receiver
    }
}

#[test]
fn start_stop_list_read_delete_round_trip() {
    let harness = Harness::new();
    let finished = harness.finished_events();

    assert_eq!(harness.ok("observe_list_local"), json!({ "observations": [], "unreadable": [] }));
    assert_eq!(harness.ok("observe_status"), json!({ "recording": null, "lastOutcome": null }));

    let info = harness.ok("observe_start");
    let id = info["id"].as_str().unwrap().to_string();
    assert_eq!(id.len(), 36);
    assert!(info["startedAt"].as_str().unwrap().ends_with('Z'));
    assert_eq!(info["format"]["channels"], 2048);
    assert_eq!(info["format"]["unit"], "raw");
    assert_eq!(info["source"], "synthetic");
    assert_eq!(info["plannedSpectra"], 2);
    assert_eq!(info["sizeLimitSpectra"], 6400); // 50 MiB / (2048 × 4)
    assert_eq!(info["timeScale"], 100.0);
    assert_eq!(info["setup"]["targetName"], "Cygnus, l = 80°");

    let outcome = finished.recv_timeout(Duration::from_secs(10)).expect("recording did not finish");
    assert_eq!(outcome["reason"], "durationReached");
    assert!(outcome["error"].is_null());
    assert_eq!(outcome["meta"]["id"], id);
    assert_eq!(outcome["meta"]["spectrumCount"], 2);
    assert_eq!(outcome["meta"]["targetName"], "Cygnus, l = 80°");
    assert_eq!(outcome["meta"]["synthetic"]["seed"], 7);
    assert_eq!(outcome["meta"]["appVersion"], env!("CARGO_PKG_VERSION"));

    let status = harness.ok("observe_status");
    assert!(status["recording"].is_null());
    assert_eq!(status["lastOutcome"], outcome);

    let list = harness.ok("observe_list_local");
    assert_eq!(list["observations"].as_array().unwrap().len(), 1);
    assert_eq!(list["observations"][0]["meta"], outcome["meta"]);
    assert_eq!(list["observations"][0]["sizeBytes"], 2 * 2048 * 4);
    assert!(list["observations"][0]["sync"].is_null());

    match harness.raw("observe_read_spectra", harness.body_for("observe_read_spectra", &id)).unwrap() {
        InvokeResponseBody::Raw(bytes) => assert_eq!(bytes.len(), 2 * 2048 * 4),
        InvokeResponseBody::Json(json) => panic!("expected raw bytes, got JSON: {json}"),
    }

    harness.call("observe_mark_uploaded", harness.body_for("observe_mark_uploaded", &id)).unwrap();
    let list = harness.ok("observe_list_local");
    assert_eq!(list["observations"][0]["sync"], harness.body("observe_mark_uploaded")["sync"]);

    harness.call("observe_clear_uploaded", harness.body_for("observe_clear_uploaded", &id)).unwrap();
    assert!(harness.ok("observe_list_local")["observations"][0]["sync"].is_null());

    harness.call("observe_delete_local", harness.body_for("observe_delete_local", &id)).unwrap();
    assert_eq!(harness.ok("observe_list_local")["observations"], json!([]));
}

#[test]
fn start_with_invalid_setup_returns_field_errors() {
    let harness = Harness::new();
    let mut body = harness.body("observe_start");
    body["request"]["setup"]["pointing"]["azimuthDeg"] = json!(400);
    body["request"]["synthetic"]["channels"] = json!(4);
    body["request"]["timeScale"] = json!(0);
    body["request"]["maxDurationS"] = json!(-5);

    let errors = harness.call("observe_start", body).unwrap_err();
    let fields: Vec<&str> = errors.as_array().unwrap().iter().map(|e| e["field"].as_str().unwrap()).collect();
    assert_eq!(fields, ["pointing.azimuthDeg", "synthetic.channels", "timeScale", "maxDurationS"]);
    assert!(errors[0]["message"].as_str().unwrap().contains("Azimuth"));
    assert_eq!(harness.ok("observe_list_local")["observations"], json!([]));
}

#[test]
fn second_start_is_refused_and_stop_ends_the_first() {
    let harness = Harness::new();
    let mut body = harness.body("observe_start");
    body["request"]["timeScale"] = json!(1);
    body["request"]["maxDurationS"] = Value::Null;

    let info = harness.call("observe_start", body.clone()).unwrap();
    assert!(info["plannedSpectra"].is_null());

    let refused = harness.call("observe_start", body).unwrap_err();
    assert!(refused.as_str().unwrap().contains("A recording is already running"));

    let status = harness.ok("observe_status");
    assert_eq!(status["recording"]["info"]["id"], info["id"]);
    assert!(status["recording"]["latest"].is_null());

    // First spectrum due after 1 s; an immediate stop leaves nothing to save.
    let outcome = harness.ok("observe_stop");
    assert_eq!(outcome["reason"], "requested");
    assert!(outcome["meta"].is_null());
    assert!(outcome["error"].as_str().unwrap().contains("No spectra were collected"));

    assert!(harness.call("observe_stop", json!({})).unwrap_err().as_str().unwrap().contains("No recording is running"));
    assert!(harness.ok("observe_status")["recording"].is_null());
}

#[test]
fn invalid_id_is_refused() {
    let harness = Harness::new();
    for command in [
        "observe_read_spectra",
        "observe_read_flags",
        "observe_delete_local",
        "observe_mark_uploaded",
        "observe_clear_uploaded",
        "observe_update_text",
        "processing_get",
    ] {
        let error = harness.raw(command, harness.body_for(command, "../x")).err().unwrap();
        assert_eq!(error, "Invalid observation ID.", "{command}");
        let error = harness.raw(command, harness.body(command)).err().unwrap();
        assert_eq!(error, "Observation not found on this device.", "{command}");
    }
}

#[test]
fn settings_round_trip() {
    let harness = Harness::new();
    let defaults = harness.ok("observe_settings_get");
    assert_eq!(defaults["deviceName"], "test-device");
    assert_eq!(defaults["site"]["latitudeDeg"], 37.78);

    harness.ok("observe_settings_set");
    assert_eq!(harness.ok("observe_settings_get"), harness.body("observe_settings_set")["settings"]);

    let mut invalid = harness.body("observe_settings_set");
    invalid["settings"]["site"]["latitudeDeg"] = json!(123);
    let errors = harness.call("observe_settings_set", invalid).unwrap_err();
    assert_eq!(errors[0]["field"], "site.latitudeDeg");
}

/// The pages save their own settings fields (`observeSettingsUpdate`); a start must not write back the
/// dish it was sent over one saved on the Dish page since.
#[test]
fn starting_an_observation_leaves_the_settings_alone() {
    let harness = Harness::new();
    let finished = harness.finished_events();
    let before = harness.ok("observe_settings_get");
    let mut body = harness.body("observe_start");
    body["request"]["setup"]["site"]["heightM"] = json!(512);
    body["request"]["setup"]["hardware"]["dishDiameterM"] = json!(7.5);
    harness.call("observe_start", body).unwrap();
    finished.recv_timeout(Duration::from_secs(10)).expect("recording did not finish");

    assert_eq!(harness.ok("observe_settings_get"), before);
}

#[test]
fn app_platform_reports_the_updater_key() {
    let harness = Harness::new();
    let key = harness.ok("app_platform");
    let key = key.as_str().expect("the platform key is a string");
    assert!(key.ends_with(&format!("-{}", std::env::consts::ARCH)), "unexpected key {key}");
    assert!(!key.starts_with("macos"));
}

#[test]
fn synthetic_defaults_match_the_core() {
    let harness = Harness::new();
    let defaults = harness.ok("observe_synthetic_defaults");
    assert_eq!(defaults, serde_json::to_value(rt_core::synthetic::SyntheticParams::default()).unwrap());
}

/// SHA-256 of 1 MiB of zero bytes.
const ZEROS_1_MIB_SHA256: &str = "30e14955ebf1352266dc2ff8067e68104607e750abb9d3b36582b8af909fcb58";
const ONE_MIB: usize = 1024 * 1024;

/// Metadata of a recorded observation, adapted to describe 1 MiB of zeros under a new ID.
fn one_mib_meta(harness: &Harness, finished: &mpsc::Receiver<Value>) -> Value {
    harness.ok("observe_start");
    let outcome = finished.recv_timeout(Duration::from_secs(10)).expect("recording did not finish");
    let mut meta = outcome["meta"].clone();
    meta["id"] = json!("22222222-2222-4222-8222-222222222222");
    meta["spectrumCount"] = json!(ONE_MIB / (2048 * 4));
    meta["spectraSha256"] = json!(ZEROS_1_MIB_SHA256);
    meta
}

fn import_header(meta: &Value, sync: &Value) -> String {
    let json = json!({ "meta": meta, "sync": sync }).to_string();
    // Same encoding as `encodeURIComponent`: everything outside the unreserved set is escaped.
    json.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[test]
fn observe_import_accepts_raw_body_and_rejects_json() {
    let harness = Harness::new();
    let finished = harness.finished_events();
    let meta = one_mib_meta(&harness, &finished);
    let sync = json!({
        "uploadedAt": "2026-11-27T20:00:00.000Z",
        "ownerId": "11111111-1111-4111-8111-111111111111",
        "invalidation": { "at": "2026-11-28T08:00:00.000Z", "by": "11111111-1111-4111-8111-111111111111", "reason": "bad pointing" },
        "server": "https://rt-api.example.org"
    });
    let header = import_header(&meta, &sync);

    let imported = harness
        .raw_body("observe_import", vec![0; ONE_MIB], &[("x-import", &header)])
        .map(|response| response.deserialize::<Value>().unwrap())
        .unwrap();
    assert_eq!(imported["meta"]["id"], meta["id"]);
    assert_eq!(imported["sizeBytes"], ONE_MIB);
    assert_eq!(imported["sync"], sync);

    // A second import of the same ID is refused.
    let again = harness.raw_body("observe_import", vec![0; ONE_MIB], &[("x-import", &header)]).err().unwrap();
    assert_eq!(again, "Observation already exists on this computer.");

    // A JSON body is refused, with or without the header.
    let error = harness.raw("observe_import", json!({ "meta": meta, "sync": sync })).err().unwrap();
    assert!(error.as_str().unwrap().contains("raw"), "{error}");

    // Missing and undecodable headers are reported.
    let error = harness.raw_body("observe_import", vec![0; 16], &[]).err().unwrap();
    assert!(error.as_str().unwrap().contains("x-import"), "{error}");
    let error = harness.raw_body("observe_import", vec![0; 16], &[("x-import", "%FF%FE")]).err().unwrap();
    assert!(error.as_str().unwrap().contains("percent-encoded UTF-8"), "{error}");
    // A decodable header that is not an import record carries the parser's message.
    let error = harness.raw_body("observe_import", vec![0; 16], &[("x-import", "%7Bnot-json")]).err().unwrap();
    let message = error.as_str().unwrap();
    assert!(message.contains("x-import") && message.contains("valid import record: key must be a string"), "{error}");
}

fn pack_header(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[test]
fn packs_install_list_remove_round_trip() {
    use sha2::{Digest, Sha256};
    let harness = Harness::new();
    assert_eq!(harness.ok("packs_list"), json!([]));

    let bytes = include_bytes!("../../crates/rt-core/tests/fixtures/hi4pi-test.rtpack").to_vec();
    let sha256: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    let request = json!({ "name": "hi4pi-sky-test", "version": 1, "sha256": sha256 }).to_string();
    let header = pack_header(&request);

    let record = harness
        .raw_body("packs_install", bytes.clone(), &[("x-pack", &header)])
        .map(|response| response.deserialize::<Value>().unwrap())
        .unwrap();
    assert_eq!(record["name"], "hi4pi-sky-test");
    assert_eq!(record["version"], 1);
    assert_eq!(record["kind"], "hi-cube");
    assert_eq!(record["sha256"], sha256);
    assert_eq!(record["sizeBytes"], bytes.len());
    assert!(record["installedAt"].as_str().unwrap().ends_with('Z'));
    assert_eq!(record["header"]["grid"]["nl"], 90);
    assert_eq!(harness.ok("packs_list"), json!([record]));

    // JSON body, missing header, bad checksum.
    let error = harness.raw("packs_install", json!({})).err().unwrap();
    assert!(error.as_str().unwrap().contains("raw"), "{error}");
    let error = harness.raw_body("packs_install", bytes.clone(), &[]).err().unwrap();
    assert!(error.as_str().unwrap().contains("x-pack"), "{error}");
    let wrong = pack_header(&json!({ "name": "hi4pi-sky-test", "version": 1, "sha256": "0".repeat(64) }).to_string());
    let error = harness.raw_body("packs_install", bytes, &[("x-pack", &wrong)]).err().unwrap();
    assert!(error.as_str().unwrap().contains("checksum"), "{error}");
    assert_eq!(harness.ok("packs_list").as_array().unwrap().len(), 1);

    // The fixture removes "hi4pi-sky", which is not installed: no error, the other pack stays.
    assert_eq!(harness.ok("packs_remove"), Value::Null);
    assert_eq!(harness.ok("packs_list").as_array().unwrap().len(), 1);
    harness.call("packs_remove", json!({ "name": "hi4pi-sky-test" })).unwrap();
    assert_eq!(harness.ok("packs_list"), json!([]));
}

#[test]
fn recording_is_refused_while_a_pack_is_being_installed() {
    use tauri::Manager;
    let harness = Harness::new();
    let packs = harness.app.state::<PacksState>();
    let busy = packs.try_write().unwrap();
    let error = harness.call("observe_start", harness.body("observe_start")).unwrap_err();
    assert!(error.as_str().unwrap().contains("data pack is being installed"), "{error}");
    drop(busy);
    harness.ok("observe_start");
}

#[test]
fn packs_install_is_refused_while_recording() {
    let harness = Harness::new();
    let finished = harness.finished_events();
    let mut body = harness.body("observe_start");
    body["request"]["maxDurationS"] = Value::Null; // runs until stopped
    harness.call("observe_start", body).unwrap();
    let header = pack_header(&json!({ "name": "hi4pi-sky-test", "version": 1, "sha256": "0" }).to_string());
    let error = harness.raw_body("packs_install", vec![0; 8], &[("x-pack", &header)]).err().unwrap();
    assert!(error.as_str().unwrap().contains("recording"), "{error}");
    let error = harness.call("packs_remove", json!({ "name": "hi4pi-sky" })).unwrap_err();
    assert!(error.as_str().unwrap().contains("recording"), "{error}");
    harness.ok("observe_stop");
    let _ = finished.recv_timeout(Duration::from_secs(10));
}

#[test]
fn update_text_changes_only_name_and_notes() {
    let harness = Harness::new();
    let finished = harness.finished_events();
    harness.ok("observe_start");
    let outcome = finished.recv_timeout(Duration::from_secs(10)).expect("recording did not finish");
    let id = outcome["meta"]["id"].as_str().unwrap().to_string();

    let meta = harness.call("observe_update_text", harness.body_for("observe_update_text", &id)).unwrap();
    assert_eq!(meta["targetName"], "Cygnus X");
    assert_eq!(meta["notes"], "edited in the cloud");
    let mut expected = outcome["meta"].clone();
    expected["targetName"] = json!("Cygnus X");
    expected["notes"] = json!("edited in the cloud");
    assert_eq!(meta, expected);

    let mut body = harness.body_for("observe_update_text", &id);
    body["targetName"] = json!("x".repeat(500));
    let error = harness.call("observe_update_text", body).unwrap_err();
    assert!(error.as_str().unwrap().contains("Target name"), "{error}");
}

fn raw_bytes(response: InvokeResponseBody) -> Vec<u8> {
    match response {
        InvokeResponseBody::Raw(bytes) => bytes,
        InvokeResponseBody::Json(json) => panic!("expected raw bytes, got JSON: {json}"),
    }
}

#[test]
fn live_rows_and_flags_are_binary() {
    let harness = Harness::new();
    assert!(raw_bytes(harness.raw("observe_live_rows", harness.body("observe_live_rows")).unwrap()).is_empty());

    let mut body = harness.body("observe_start");
    body["request"]["timeScale"] = json!(100);
    body["request"]["maxDurationS"] = Value::Null;
    let id = harness.call("observe_start", body).unwrap()["id"].as_str().unwrap().to_string();
    let rows = loop {
        let bytes = raw_bytes(harness.raw("observe_live_rows", json!({ "from": 0 })).unwrap());
        if bytes.len() > 16 {
            break bytes;
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let from = u64::from_le_bytes(rows[0..8].try_into().unwrap());
    let count = u32::from_le_bytes(rows[8..12].try_into().unwrap()) as usize;
    let bins = u32::from_le_bytes(rows[12..16].try_into().unwrap()) as usize;
    assert_eq!((from, bins), (0, 1024));
    assert_eq!(rows.len(), 16 + count * (bins * 4 + 4 + 2 + 1));
    assert!(count > 0);
    // Sections at the offsets `decodeRowBatch` uses: values, band power, flagged, burst.
    let values_end = 16 + count * bins * 4;
    let power_end = values_end + count * 4;
    let flagged_end = power_end + count * 2;
    let f32s = |b: &[u8]| b.chunks(4).map(|c| f32::from_le_bytes(c.try_into().unwrap())).collect::<Vec<_>>();
    let values = f32s(&rows[16..values_end]);
    let band_power = f32s(&rows[values_end..power_end]);
    assert!(values.iter().chain(&band_power).all(|v| v.is_finite() && *v > 0.0));
    // Band power is the mean over all channels and each bin the mean of an equal channel group
    // (2048 channels, 1024 bins), so it equals the mean of its row; swapped sections break this.
    for (row, power) in values.chunks(bins).zip(&band_power) {
        let mean = row.iter().map(|v| f64::from(*v)).sum::<f64>() / bins as f64;
        assert!((mean - f64::from(*power)).abs() <= 1e-3 * f64::from(*power), "row mean {mean} vs band power {power}");
    }
    // Flagged counts are small u16 values (at most the 2048 channels), so a swap with the f32
    // band power or the u8 burst bytes would break one of these checks.
    let flagged: Vec<u16> = rows[power_end..flagged_end].chunks(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    assert!(flagged.iter().all(|f| *f <= 2048));
    assert!(rows[flagged_end..].iter().all(|b| *b <= 1));

    // Past the end: a header with no rows.
    let past = raw_bytes(harness.raw("observe_live_rows", json!({ "from": 1_000_000 })).unwrap());
    assert_eq!(past.len(), 16);
    assert_eq!(u32::from_le_bytes(past[8..12].try_into().unwrap()), 0);

    let outcome = harness.ok("observe_stop");
    assert_eq!(outcome["meta"]["id"], id);
    let spectra = outcome["meta"]["spectrumCount"].as_u64().unwrap() as usize;
    let flags = raw_bytes(harness.raw("observe_read_flags", harness.body_for("observe_read_flags", &id)).unwrap());
    assert_eq!(flags.len(), spectra * 2048 / 8);
    // After the stop the rows stay readable, all of them: row count equals spectrum count.
    let after = raw_bytes(harness.raw("observe_live_rows", json!({ "from": 0 })).unwrap());
    let count = u32::from_le_bytes(after[8..12].try_into().unwrap()) as usize;
    assert_eq!(count, spectra);
    assert_eq!(after.len(), 16 + count * (bins * 4 + 4 + 2 + 1));
}

#[test]
fn read_flags_is_empty_without_a_flag_file() {
    let harness = Harness::new();
    let finished = harness.finished_events();
    harness.ok("observe_start");
    let outcome = finished.recv_timeout(Duration::from_secs(10)).expect("recording did not finish");
    let id = outcome["meta"]["id"].as_str().unwrap();
    std::fs::remove_file(harness._dir.path().join("observations").join(id).join("flags.u8")).unwrap();
    assert!(
        raw_bytes(harness.raw("observe_read_flags", harness.body_for("observe_read_flags", id)).unwrap()).is_empty()
    );
}

#[test]
fn start_request_validates_rest_and_sdr_frequency() {
    let harness = Harness::new();
    let mut body = harness.body("observe_start");
    body["request"]["restFrequencyHz"] = json!(0);
    body["request"]["source"] = json!("sdr");
    body["request"]["synthetic"]["centerFrequencyHz"] = json!(10_000_000);
    let errors = harness.call("observe_start", body).unwrap_err();
    let fields: Vec<&str> = errors.as_array().unwrap().iter().map(|e| e["field"].as_str().unwrap()).collect();
    assert_eq!(fields, ["restFrequencyHz", "synthetic.centerFrequencyHz"]);
}

#[test]
fn start_without_rest_frequency_defaults_to_hi_and_stores_it() {
    let harness = Harness::new();
    let finished = harness.finished_events();
    let mut body = harness.body("observe_start");
    body["request"].as_object_mut().unwrap().remove("restFrequencyHz");
    harness.call("observe_start", body).unwrap();
    let outcome = finished.recv_timeout(Duration::from_secs(10)).expect("recording did not finish");
    assert_eq!(outcome["meta"]["restFrequencyHz"], rt_core::constants::HI_REST_HZ);
}

#[test]
fn astro_pointing_answers_and_rejects_malformed_input() {
    let harness = Harness::new();
    let info = harness.ok("astro_pointing");
    assert!(info["lstDeg"].as_f64().unwrap() >= 0.0);
    assert!(info["current"]["lDeg"].is_number() && info["current"]["decDeg"].is_number());
    assert!(info["current"]["azDeg"].is_number());

    let mut body = harness.body("astro_pointing");
    body["request"]["elevationDeg"] = json!(95);
    let errors = harness.call("astro_pointing", body).unwrap_err();
    assert_eq!(errors[0]["field"], "elevationDeg");
}

#[test]
fn process_observation_saves_the_run_and_processing_get_reads_it() {
    let harness = Harness::new();
    let finished = harness.finished_events();
    // The fixture body deserializes and reaches the store, where its placeholder ON ID is missing.
    let error = harness.call("process_observation", harness.body("process_observation")).unwrap_err();
    assert_eq!(error, "The ON recording cannot be read: Observation not found on this device.");
    // The UI sends rt-core's defaults; `src/processing/api.test.ts` pins its constant to the same body.
    let d = rt_core::processing::Params::default();
    let defaults = json!({
        "maskK": d.mask_k, "maskWindow": d.mask_window, "baselineDegree": d.baseline_degree, "lineWindowKms": null,
        "eta": d.eta, "r0Kpc": d.r0_kpc, "v0Kms": d.v0_kms, "tangentSmoothingKms": d.tangent_smoothing_kms
    });
    assert_eq!(harness.body("process_observation")["request"]["params"], defaults);

    harness.ok("observe_start");
    let outcome = finished.recv_timeout(Duration::from_secs(10)).expect("recording did not finish");
    let id = outcome["meta"]["id"].as_str().unwrap();
    assert_eq!(harness.call("processing_get", json!({ "id": id })).unwrap(), Value::Null);

    let mut body = harness.body("process_observation");
    let request = &mut body["request"];
    request["id"] = json!(id);
    request["onRanges"] = json!([[0, 1]]);
    request["reference"] = json!({ "kind": "same", "ranges": [[1, 2]] });
    request["calibration"] = json!({ "kind": "manual", "tSysK": 150.0 });
    request["pack"] = Value::Null;
    request["params"]["lineWindowKms"] = json!([-50.0, 50.0]);
    let response = harness.call("process_observation", body.clone()).unwrap();
    assert_eq!(response["result"]["tSysK"], 150.0);
    assert_eq!(response["result"]["lineWindowKms"], json!([-50.0, 50.0]));
    assert_eq!(response["onRanges"], json!([[0, 1]]));
    // Without a pack there is no model on the grid and no residual; the boxcar span is always there.
    assert_eq!((&response["modelTBOnGrid"], &response["residualRmsK"]), (&Value::Null, &Value::Null));
    assert!(response["result"]["smoothingSpanKms"].as_f64().unwrap() > 0.0);

    let file = harness.call("processing_get", json!({ "id": id })).unwrap();
    assert_eq!(file["schemaVersion"], 1);
    assert_eq!(file["request"], body["request"]);
    assert_eq!(file["response"], response);
}

/// Installs the committed test pack, named "hi4pi-sky-test" in its header.
fn install_test_pack(harness: &Harness) {
    use sha2::{Digest, Sha256};
    let bytes = include_bytes!("../../crates/rt-core/tests/fixtures/hi4pi-test.rtpack").to_vec();
    let sha256: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    let header = pack_header(&json!({ "name": "hi4pi-sky-test", "version": 1, "sha256": sha256 }).to_string());
    harness.raw_body("packs_install", bytes, &[("x-pack", &header)]).unwrap();
}

#[test]
fn reference_suggest_answers_with_a_direction_or_a_message() {
    let harness = Harness::new();
    let error = harness.call("reference_suggest", harness.body("reference_suggest")).unwrap_err();
    assert_eq!(error, "Data pack \"hi4pi-sky\" is not installed.");

    install_test_pack(&harness);
    let mut body = harness.body("reference_suggest");
    body["request"]["pack"] = json!("hi4pi-sky-test");
    let s = harness.call("reference_suggest", body).unwrap();
    for key in ["azDeg", "elDeg", "lDeg", "bDeg", "wKKms", "nHiCm2"] {
        assert!(s[key].is_number(), "{key} in {s}");
    }
    assert!((35.0..=55.0).contains(&s["elDeg"].as_f64().unwrap()));
    let n_hi = s["nHiCm2"].as_f64().unwrap();
    assert!((n_hi / (1.823e18 * s["wKKms"].as_f64().unwrap()) - 1.0).abs() < 1e-12);

    // The rest frequency is optional; a target below the horizon has no candidates.
    let mut body = harness.body("reference_suggest");
    body["request"]["pack"] = json!("hi4pi-sky-test");
    body["request"].as_object_mut().unwrap().remove("restHz");
    assert_eq!(harness.call("reference_suggest", body.clone()).unwrap(), s);
    body["request"]["targetElevationDeg"] = json!(-30);
    assert_eq!(harness.call("reference_suggest", body.clone()).unwrap(), Value::Null);
    body["request"]["dishDiameterM"] = json!(0);
    assert!(harness.call("reference_suggest", body).is_err());
}

#[test]
fn processing_suggest_same_reference_answers_with_one_range() {
    let harness = Harness::new();
    let finished = harness.finished_events();
    let missing = harness.call("processing_suggest_same_reference", harness.body("processing_suggest_same_reference"));
    assert_eq!(missing.unwrap_err(), "The ON recording cannot be read: Observation not found on this device.");

    harness.ok("observe_start");
    let outcome = finished.recv_timeout(Duration::from_secs(10)).expect("recording did not finish");
    let id = outcome["meta"]["id"].as_str().unwrap();
    install_test_pack(&harness);

    // The fixture's target narrows the ON ranges first; the beam at el 45° never comes near (30°, 0°).
    let mut body = harness.body("processing_suggest_same_reference");
    body["request"]["id"] = json!(id);
    body["request"]["onRanges"] = json!([[0, 1]]);
    body["request"]["pack"] = json!("hi4pi-sky-test");
    let far = harness.call("processing_suggest_same_reference", body.clone()).unwrap_err();
    assert!(far.as_str().unwrap().starts_with("No selected ON spectrum points within"), "{far}");

    // Two 1 s spectra, the first ON: the 600 s window does not fit, so the largest outside block.
    body["request"]["target"] = Value::Null;
    assert_eq!(harness.call("processing_suggest_same_reference", body.clone()).unwrap(), json!([[1, 2]]));
    body["request"].as_object_mut().unwrap().remove("target");
    assert_eq!(harness.call("processing_suggest_same_reference", body.clone()).unwrap(), json!([[1, 2]]));
    body["request"]["pack"] = Value::Null;
    let error = harness.call("processing_suggest_same_reference", body).unwrap_err();
    assert_eq!(error, "Choosing a reference by hydrogen needs an installed data pack.");
}

#[test]
fn processing_tangents_lists_the_rotation_curve_or_refuses_the_constants() {
    let harness = Harness::new();
    // No observation has a tangent result yet (the points themselves: processing_cmd_tests.rs).
    assert_eq!(harness.ok("processing_tangents"), json!([]));
    let error = harness.call("processing_tangents", json!({ "r0Kpc": 0, "v0Kms": 220 })).unwrap_err();
    assert_eq!(error, "R0 and V0 must be finite numbers greater than zero.");
}

#[test]
fn the_reference_flag_is_stored_in_meta() {
    let harness = Harness::new();
    let finished = harness.finished_events();
    let mut body = harness.body("observe_start");
    assert_eq!(body["request"]["setup"]["reference"], false);
    body["request"]["setup"]["reference"] = json!(true);
    harness.call("observe_start", body).unwrap();
    let outcome = finished.recv_timeout(Duration::from_secs(10)).expect("recording did not finish");
    assert_eq!(outcome["meta"]["reference"], true);

    // A request without the field (older UI) records a normal observation.
    let mut body = harness.body("observe_start");
    body["request"]["setup"].as_object_mut().unwrap().remove("reference");
    harness.call("observe_start", body).unwrap();
    let outcome = finished.recv_timeout(Duration::from_secs(10)).expect("recording did not finish");
    assert_eq!(outcome["meta"]["reference"], false);
}
