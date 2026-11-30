//! Contract between the UI and the Rust commands.
//!
//! `fixtures/ipc.json` holds, for each command, a sample body as the UI sends it. This test sends those
//! bodies to the real commands; `src/observe/api.test.ts` reads the same file and checks that the TypeScript
//! wrappers call with exactly this name and body. So if the two sides drift apart, a test breaks.

use std::sync::mpsc;
use std::time::Duration;

use pau_radio_telescope_lib::observe::{FINISHED_EVENT, ObserveState};
use pau_radio_telescope_lib::with_commands;
use serde_json::{Value, json};
use tauri::Listener;
use tauri::ipc::{CallbackFn, InvokeBody, InvokeResponseBody};
use tauri::test::{INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets};
use tauri::webview::InvokeRequest;
use tauri::{App, WebviewWindow, WebviewWindowBuilder};

const PLACEHOLDER_ID: &str = "00000000-0000-4000-8000-000000000000";

/// Origin of the app's own page. Requests from the local origin can reach the app commands.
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
        let app = with_commands(mock_builder()).manage(state).build(mock_context(noop_assets())).unwrap();
        let webview = WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
        let fixtures = serde_json::from_str(include_str!("fixtures/ipc.json")).unwrap();
        Self { _dir: dir, app, webview, fixtures }
    }

    fn body(&self, command: &str) -> Value {
        self.fixtures.get(command).unwrap_or_else(|| panic!("missing fixture: {command}")).clone()
    }

    /// Replaces the placeholder ID in the fixture body with a real ID.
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

    // The first spectrum is ready after 1 second; if stopped right away there is no data to save.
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
    for command in ["observe_read_spectra", "observe_delete_local", "observe_mark_uploaded", "observe_clear_uploaded"] {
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

#[test]
fn starting_an_observation_remembers_site_and_hardware() {
    let harness = Harness::new();
    let finished = harness.finished_events();
    let mut body = harness.body("observe_start");
    body["request"]["setup"]["site"]["heightM"] = json!(512);
    body["request"]["setup"]["hardware"]["sdr"] = json!("RTL-SDR Blog V4");
    harness.call("observe_start", body).unwrap();
    finished.recv_timeout(Duration::from_secs(10)).expect("recording did not finish");

    let settings = harness.ok("observe_settings_get");
    assert_eq!(settings["site"]["heightM"], 512.0);
    assert_eq!(settings["hardware"]["sdr"], "RTL-SDR Blog V4");
    assert_eq!(settings["deviceName"], "lab-mac");
}

#[test]
fn synthetic_defaults_match_the_core() {
    let harness = Harness::new();
    let defaults = harness.ok("observe_synthetic_defaults");
    assert_eq!(defaults, serde_json::to_value(rt_core::synthetic::SyntheticParams::default()).unwrap());
}
