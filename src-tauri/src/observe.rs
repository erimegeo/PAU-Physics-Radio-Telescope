//! Observation commands: recording session, local observation folder and settings.
//!
//! The real work is in the `rt-observe` crate; this file only holds the command bridge, event
//! emission and the state of the running session. Events: `observe-update` (after each new spectrum,
//! at most once every 100 ms) and `observe-finished` (once, when the recording ends).

use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use rt_core::observation::ObservationSetup;
use rt_core::spectrum::{SourceKind, SpectrumFormat, SpectrumSource};
use rt_core::synthetic::{SyntheticParams, SyntheticSource};
use rt_core::validation::FieldError;
use rt_observe::{
    Draft, Event, Limits, LocalList, MAX_UPLOAD_BYTES, Outcome, Session, Settings, Store, StoreError, SyncState,
    Update, settings,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Runtime, State};

pub const UPDATE_EVENT: &str = "observe-update";
pub const FINISHED_EVENT: &str = "observe-finished";

const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Updates are sent to the UI at most this often.
const MIN_UPDATE_INTERVAL: Duration = Duration::from_millis(100);

/// Maximum factor by which the synthetic source can speed up time.
const MAX_TIME_SCALE: f64 = 100.0;

/// Longest planned duration of a single observation, seconds (24 hours).
const MAX_DURATION_S: f64 = 86_400.0;

/// Command error: either per-field validation errors or a single message.
/// The UI shows an array as field errors and a string as a general error.
#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum CommandError {
    Fields(Vec<FieldError>),
    Message(String),
}

impl From<StoreError> for CommandError {
    fn from(error: StoreError) -> Self {
        Self::Message(error.to_string())
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartRequest {
    pub setup: ObservationSetup,
    pub synthetic: SyntheticParams,
    /// How many times faster time runs; 1 is real time.
    pub time_scale: f64,
    /// Planned total integration time, seconds. If empty, runs until the user stops it.
    pub max_duration_s: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartInfo {
    pub id: String,
    pub started_at: String,
    pub format: SpectrumFormat,
    pub source: SourceKind,
    pub setup: ObservationSetup,
    pub time_scale: f64,
    /// Number of spectra corresponding to the planned duration.
    pub planned_spectra: Option<u64>,
    /// Number of spectra at which the file reaches the largest uploadable size.
    pub size_limit_spectra: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recording {
    pub info: StartInfo,
    pub latest: Option<Update>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub recording: Option<Recording>,
    pub last_outcome: Option<Outcome>,
}

struct Active {
    session: Session,
    info: StartInfo,
}

pub struct ObserveState {
    store: Store,
    settings_path: PathBuf,
    default_device_name: String,
    active: Mutex<Option<Active>>,
    last_outcome: Arc<Mutex<Option<Outcome>>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl ObserveState {
    /// Opens the observation folder and recovers interrupted recordings.
    pub fn open(
        observations_dir: impl Into<PathBuf>,
        settings_path: impl Into<PathBuf>,
        default_device_name: &str,
    ) -> Result<Self, StoreError> {
        let store = Store::open(observations_dir)?;
        store.recover_partials();
        Ok(Self {
            store,
            settings_path: settings_path.into(),
            default_device_name: default_device_name.to_string(),
            active: Mutex::new(None),
            last_outcome: Arc::new(Mutex::new(None)),
        })
    }

    fn settings(&self) -> Settings {
        settings::load(&self.settings_path, &self.default_device_name)
    }

    /// Closes a session that ended by itself; leaves a running session alone.
    fn reap_finished(&self, active: &mut Option<Active>) {
        if active.as_ref().is_some_and(|a| a.session.is_finished())
            && let Some(done) = active.take()
        {
            done.session.wait();
        }
    }

    /// Closes the running recording. Called when the app closes; collected data is saved.
    pub fn shutdown(&self) {
        if let Some(active) = lock(&self.active).take() {
            active.session.stop();
        }
    }
}

fn validate_request(request: &StartRequest) -> Vec<FieldError> {
    let mut errors = request.setup.validate();
    errors.extend(request.synthetic.validate());

    if !(request.time_scale.is_finite() && (1.0..=MAX_TIME_SCALE).contains(&request.time_scale)) {
        errors.push(FieldError::new("timeScale", "Speed-up must be between 1x and 100x."));
    }
    if let Some(duration) = request.max_duration_s {
        if !(duration.is_finite() && duration > 0.0 && duration <= MAX_DURATION_S) {
            errors.push(FieldError::new(
                "maxDurationS",
                "Total duration must be greater than zero and at most 24 hours.",
            ));
        } else if duration < request.synthetic.integration_s {
            errors.push(FieldError::new(
                "maxDurationS",
                "Total duration must be at least the integration time of one spectrum.",
            ));
        }
    }
    errors
}

/// Number of spectra that fit in the planned duration. Floating-point residue of the division must not add a spectrum.
fn planned_spectra(duration_s: f64, integration_s: f64) -> u64 {
    ((duration_s / integration_s) - 1e-9).ceil().max(1.0) as u64
}

/// Forwards updates to the UI with throttling; when the recording ends it also sends the pending last update.
struct Forwarder<R: Runtime> {
    app: AppHandle<R>,
    last_outcome: Arc<Mutex<Option<Outcome>>>,
    throttle: Mutex<Throttle>,
}

struct Throttle {
    last_sent: Option<Instant>,
    pending: Option<Update>,
}

impl<R: Runtime> Forwarder<R> {
    fn handle(&self, event: Event) {
        match event {
            Event::Update(update) => {
                let mut throttle = lock(&self.throttle);
                let due = throttle.last_sent.is_none_or(|sent| sent.elapsed() >= MIN_UPDATE_INTERVAL);
                if due {
                    throttle.last_sent = Some(Instant::now());
                    throttle.pending = None;
                    let _ = self.app.emit(UPDATE_EVENT, &update);
                } else {
                    throttle.pending = Some(update);
                }
            }
            Event::Finished(outcome) => {
                if let Some(update) = lock(&self.throttle).pending.take() {
                    let _ = self.app.emit(UPDATE_EVENT, &update);
                }
                *lock(&self.last_outcome) = Some((*outcome).clone());
                let _ = self.app.emit(FINISHED_EVENT, &*outcome);
            }
        }
    }
}

#[tauri::command]
pub fn observe_settings_get(state: State<'_, ObserveState>) -> Settings {
    state.settings()
}

#[tauri::command]
pub fn observe_settings_set(state: State<'_, ObserveState>, settings: Settings) -> Result<(), CommandError> {
    let errors = settings.validate();
    if !errors.is_empty() {
        return Err(CommandError::Fields(errors));
    }
    settings::save(&state.settings_path, &settings)
        .map_err(|e| CommandError::Message(format!("Could not save settings: {e}")))
}

#[tauri::command]
pub fn observe_synthetic_defaults() -> SyntheticParams {
    SyntheticParams::default()
}

#[tauri::command]
pub fn observe_start<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, ObserveState>,
    request: StartRequest,
) -> Result<StartInfo, CommandError> {
    let mut active = lock(&state.active);
    state.reap_finished(&mut active);
    if active.is_some() {
        return Err(CommandError::Message("A recording is already running. Stop it first.".into()));
    }

    let errors = validate_request(&request);
    if !errors.is_empty() {
        return Err(CommandError::Fields(errors));
    }

    let source = SyntheticSource::new(request.synthetic.clone()).map_err(CommandError::Fields)?;
    let format = source.format();
    let planned = request.max_duration_s.map(|duration| planned_spectra(duration, format.integration_s));
    let limits = Limits { time_scale: request.time_scale, max_spectra: planned, max_bytes: MAX_UPLOAD_BYTES };
    let draft =
        Draft::starting_now(request.setup.clone(), format, source.kind(), Some(request.synthetic.clone()), APP_VERSION);

    *lock(&state.last_outcome) = None;
    let forwarder = Forwarder {
        app,
        last_outcome: Arc::clone(&state.last_outcome),
        throttle: Mutex::new(Throttle { last_sent: None, pending: None }),
    };
    let session = Session::start(&state.store, Box::new(source), draft, limits, move |event| forwarder.handle(event))?;

    // Site, hardware and device name become the defaults for the next observation.
    let remembered = Settings {
        site: request.setup.site,
        hardware: request.setup.hardware.clone(),
        device_name: request.setup.device_name.clone(),
    };
    let _ = settings::save(&state.settings_path, &remembered);

    let info = StartInfo {
        id: session.id().to_string(),
        started_at: session.started_at().to_string(),
        format,
        source: SourceKind::Synthetic,
        setup: request.setup,
        time_scale: request.time_scale,
        planned_spectra: planned,
        size_limit_spectra: MAX_UPLOAD_BYTES / format.bytes_per_spectrum(),
    };
    *active = Some(Active { session, info: info.clone() });
    Ok(info)
}

#[tauri::command]
pub fn observe_stop(state: State<'_, ObserveState>) -> Result<Outcome, CommandError> {
    let Some(active) = lock(&state.active).take() else {
        return Err(CommandError::Message("No recording is running.".into()));
    };
    Ok(active.session.stop())
}

#[tauri::command]
pub fn observe_status(state: State<'_, ObserveState>) -> Status {
    let mut active = lock(&state.active);
    state.reap_finished(&mut active);
    let recording = active.as_ref().map(|a| Recording { info: a.info.clone(), latest: a.session.latest() });
    Status { recording, last_outcome: lock(&state.last_outcome).clone() }
}

#[tauri::command]
pub fn observe_list_local(state: State<'_, ObserveState>) -> Result<LocalList, CommandError> {
    Ok(state.store.list()?)
}

/// Returns the spectrum file as raw bytes (an `ArrayBuffer` in the UI).
#[tauri::command]
pub fn observe_read_spectra(state: State<'_, ObserveState>, id: String) -> Result<tauri::ipc::Response, CommandError> {
    Ok(tauri::ipc::Response::new(state.store.read_spectra(&id)?))
}

#[tauri::command]
pub fn observe_delete_local(state: State<'_, ObserveState>, id: String) -> Result<(), CommandError> {
    Ok(state.store.delete(&id)?)
}

#[tauri::command]
pub fn observe_mark_uploaded(state: State<'_, ObserveState>, id: String, sync: SyncState) -> Result<(), CommandError> {
    Ok(state.store.mark_uploaded(&id, &sync)?)
}

#[tauri::command]
pub fn observe_clear_uploaded(state: State<'_, ObserveState>, id: String) -> Result<(), CommandError> {
    Ok(state.store.clear_uploaded(&id)?)
}
