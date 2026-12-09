//! Observation commands: recording session, local observation store and settings.
//!
//! The recording logic is in `rt-observe`; this module holds the IPC commands, event emission and
//! the state of the running session. Emitted events are `observe-update`, after each spectrum and
//! at most every 100 ms, and `observe-finished`, once at the end of a recording.

use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use rt_core::constants::HI_REST_HZ;
use rt_core::observation::{ObservationMeta, ObservationSetup};
use rt_core::spectrum::{SourceKind, SpectrumFormat, SpectrumSource};
use rt_core::synthetic::{PackSky, SkyContext, SyntheticParams, SyntheticSource};
use rt_core::validation::FieldError;
use rt_observe::rtl_sdr::{MAX_CENTER_HZ, MAX_SAMPLE_RATE_HZ, MIN_CENTER_HZ, MIN_SAMPLE_RATE_HZ};
use rt_observe::{
    Draft, Event, Limits, LocalList, LocalObservation, MAX_UPLOAD_BYTES, Outcome, RowReader, RtlSdrParams,
    RtlSdrSource, Session, Settings, Store, StoreError, SyncState, Update, settings, stored_now,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Runtime, State};

pub const UPDATE_EVENT: &str = "observe-update";
pub const FINISHED_EVENT: &str = "observe-finished";

const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Minimum interval between update events sent to the UI.
const MIN_UPDATE_INTERVAL: Duration = Duration::from_millis(100);

/// Maximum time compression factor of the synthetic source.
const MAX_TIME_SCALE: f64 = 100.0;

/// Maximum planned duration of one observation in seconds (24 h).
const MAX_DURATION_S: f64 = 86_400.0;

/// Error returned by a command: per-field validation errors or a single message.
/// Serialized untagged; the UI treats an array as field errors and a string as a general error.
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
    /// `sdr` records from an RTL-SDR through rtl_sdr, using the band, channel count and
    /// integration time of `synthetic`; `synthetic` generates the spectra.
    pub source: SourceKind,
    pub synthetic: SyntheticParams,
    /// Time compression factor; 1 is real time.
    pub time_scale: f64,
    /// Planned total integration time (s); `None` records until stopped.
    pub max_duration_s: Option<f64>,
    /// Rest frequency of the line being observed (Hz); the HI line when the UI does not send one.
    #[serde(default = "default_rest_frequency_hz")]
    pub rest_frequency_hz: f64,
}

fn default_rest_frequency_hz() -> f64 {
    HI_REST_HZ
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
    /// Number of spectra in the planned duration.
    pub planned_spectra: Option<u64>,
    /// Number of spectra that fit within `MAX_UPLOAD_BYTES`.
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
    /// Rows of the running or last recording; kept after it ends (in memory only) until the next start.
    rows: Mutex<Option<RowReader>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl ObserveState {
    /// Opens the observation store and recovers interrupted recordings.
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
            rows: Mutex::new(None),
        })
    }

    pub(crate) fn store(&self) -> &Store {
        &self.store
    }

    fn settings(&self) -> Settings {
        settings::load(&self.settings_path, &self.default_device_name)
    }

    /// Joins a session that has ended on its own; a running session is left in place.
    fn reap_finished(&self, active: &mut Option<Active>) {
        if active.as_ref().is_some_and(|a| a.session.is_finished())
            && let Some(done) = active.take()
        {
            done.session.wait();
        }
    }

    /// Whether a recording is running; data packs must not change meanwhile.
    pub fn is_recording(&self) -> bool {
        let mut active = lock(&self.active);
        self.reap_finished(&mut active);
        active.is_some()
    }

    /// Stops a running recording and saves the collected data. Called on window close.
    pub fn shutdown(&self) {
        if let Some(active) = lock(&self.active).take() {
            active.session.stop();
        }
    }
}

fn validate_request(request: &StartRequest) -> Vec<FieldError> {
    let mut errors = request.setup.validate();
    errors.extend(request.synthetic.validate());
    if !(request.rest_frequency_hz.is_finite() && request.rest_frequency_hz > 0.0) {
        errors.push(FieldError::new("restFrequencyHz", "Rest frequency must be greater than zero."));
    }
    match request.source {
        SourceKind::Synthetic => {}
        SourceKind::Sdr => {
            // Integration time and channel count are already checked by `synthetic.validate()`.
            let band = &request.synthetic;
            if !(MIN_CENTER_HZ..=MAX_CENTER_HZ).contains(&band.center_frequency_hz) {
                errors.push(FieldError::new(
                    "synthetic.centerFrequencyHz",
                    "With the RTL-SDR, center frequency must be 24 MHz to 2.2 GHz.",
                ));
            }
            if !(MIN_SAMPLE_RATE_HZ..=MAX_SAMPLE_RATE_HZ).contains(&band.sample_rate_hz) {
                errors.push(FieldError::new(
                    "synthetic.sampleRateHz",
                    "With the RTL-SDR, sample rate must be 1 to 2.8 MHz.",
                ));
            }
            if !band.channels.is_power_of_two() {
                errors.push(FieldError::new(
                    "synthetic.channels",
                    "With the RTL-SDR, channel count must be a power of two.",
                ));
            }
        }
        SourceKind::File => errors.push(FieldError::new("source", "Recording from a file is not supported.")),
    }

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

/// Tuner gain from the hardware form ("29", "29 dB"); anything else, such as an empty field or
/// "auto", leaves the tuner on automatic gain.
fn gain_db(text: &str) -> Option<f64> {
    text.trim().trim_end_matches("dB").trim().replace(',', ".").parse().ok().filter(|gain: &f64| gain.is_finite())
}

/// Number of spectra in the planned duration T, ⌈T/t⌉ and at least one. The 1e-9 margin keeps
/// rounding error in T/t from adding a spectrum.
fn planned_spectra(duration_s: f64, integration_s: f64) -> u64 {
    ((duration_s / integration_s) - 1e-9).ceil().max(1.0) as u64
}

/// Forwards session events to the UI. Updates are rate-limited to `MIN_UPDATE_INTERVAL`; a
/// held-back update is flushed before `observe-finished`.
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

/// The synthetic source of a request: the built-in components, or the HI sky of the installed pack.
fn synthetic_source(
    packs: &crate::packs::PacksState,
    request: &StartRequest,
    start_unix_s: f64,
) -> Result<Box<dyn SpectrumSource>, CommandError> {
    let params = request.synthetic.clone();
    let Some(PackSky { name, version, sha256, .. }) = params.sky.clone() else {
        return Ok(Box::new(SyntheticSource::new(params).map_err(CommandError::Fields)?));
    };
    let record = packs.record(&name)?;
    if record.version != version || record.sha256 != sha256 {
        return Err(CommandError::Message("The selected data pack has changed; choose it again.".into()));
    }
    let context = SkyContext {
        cube: packs.load_hi_cube(&name)?,
        site: request.setup.site,
        pointing: request.setup.pointing,
        start_unix_s,
        dish_diameter_m: request.setup.hardware.dish_diameter_m,
        rest_hz: request.rest_frequency_hz,
    };
    Ok(Box::new(SyntheticSource::with_sky(params, context).map_err(CommandError::Fields)?))
}

/// Runs off the main thread (`async`): loading a pack of several gigabytes must not freeze the window.
/// Nothing here needs the main thread: the RTL-SDR is a child process and the session its own thread.
#[tauri::command(async)]
pub fn observe_start<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, ObserveState>,
    packs: State<'_, crate::packs::PacksState>,
    request: StartRequest,
) -> Result<StartInfo, CommandError> {
    // Held until the recording has started: a pack must not change under it.
    let Some(_packs_idle) = packs.try_write() else {
        return Err(CommandError::Message("A data pack is being installed; try again when it finishes.".into()));
    };
    let mut active = lock(&state.active);
    state.reap_finished(&mut active);
    if active.is_some() {
        return Err(CommandError::Message("A recording is already running. Stop it first.".into()));
    }

    let errors = validate_request(&request);
    if !errors.is_empty() {
        return Err(CommandError::Fields(errors));
    }

    let hardware = request.source == SourceKind::Sdr;
    // One instant for the draft and the sky, already cut to what meta.json stores.
    let started_at = stored_now();
    let source: Box<dyn SpectrumSource> = if hardware {
        let band = &request.synthetic;
        Box::new(
            RtlSdrSource::start(RtlSdrParams {
                center_frequency_hz: band.center_frequency_hz,
                sample_rate_hz: band.sample_rate_hz,
                channels: band.channels,
                integration_s: band.integration_s,
                gain_db: gain_db(&request.setup.hardware.gain),
            })
            .map_err(CommandError::Message)?,
        )
    } else {
        synthetic_source(&packs, &request, started_at.unix_timestamp_nanos() as f64 / 1e9)?
    };
    let format = source.format();
    let kind = source.kind();
    let time_scale = if hardware { 1.0 } else { request.time_scale };
    let planned = request.max_duration_s.map(|duration| planned_spectra(duration, format.integration_s));
    // A hardware source blocks for its own integration time, so the session must not wait as well (0).
    let wait_scale = if hardware { 0.0 } else { time_scale };
    let limits = Limits { time_scale: wait_scale, max_spectra: planned, max_bytes: MAX_UPLOAD_BYTES };
    let synthetic = (!hardware).then(|| request.synthetic.clone());
    let mut draft = Draft::starting_now(request.setup.clone(), format, kind, synthetic, APP_VERSION);
    draft.started_at = started_at;
    draft.rest_frequency_hz = Some(request.rest_frequency_hz);

    *lock(&state.last_outcome) = None;
    let forwarder = Forwarder {
        app,
        last_outcome: Arc::clone(&state.last_outcome),
        throttle: Mutex::new(Throttle { last_sent: None, pending: None }),
    };
    let session = Session::start(&state.store, source, draft, limits, move |event| forwarder.handle(event))?;
    *lock(&state.rows) = Some(session.row_reader());

    // The settings are not written here: each page saves its own fields (`observeSettingsUpdate` in the UI),
    // so a start cannot put back a dish the Dish page has changed since.

    let info = StartInfo {
        id: session.id().to_string(),
        started_at: session.started_at().to_string(),
        format,
        source: kind,
        setup: request.setup,
        time_scale,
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

/// Spectrum file as raw bytes, received by the UI as an `ArrayBuffer`.
#[tauri::command]
pub fn observe_read_spectra(state: State<'_, ObserveState>, id: String) -> Result<tauri::ipc::Response, CommandError> {
    Ok(tauri::ipc::Response::new(state.store.read_spectra(&id)?))
}

/// Waterfall rows of the running or last recording from index `from` on, as little-endian binary;
/// the rows of a stopped recording stay until the next start. Empty before the first recording.
/// Layout: `from` u64, `count` u32, `bins` u32, then `values` f32 (count × bins), `band_power` f32,
/// `flagged` u16 and `burst` u8 (count each). The 16-byte header keeps every block aligned.
#[tauri::command]
pub fn observe_live_rows(state: State<'_, ObserveState>, from: u64) -> tauri::ipc::Response {
    let Some(batch) = lock(&state.rows).as_ref().map(|rows| rows.rows(from)) else {
        return tauri::ipc::Response::new(Vec::new());
    };
    let mut bytes = Vec::with_capacity(16 + batch.values.len() * 4 + batch.band_power.len() * 7);
    bytes.extend(batch.from.to_le_bytes());
    bytes.extend((batch.band_power.len() as u32).to_le_bytes());
    bytes.extend(batch.bins.to_le_bytes());
    bytes.extend(batch.values.iter().flat_map(|v| v.to_le_bytes()));
    bytes.extend(batch.band_power.iter().flat_map(|v| v.to_le_bytes()));
    bytes.extend(batch.flagged.iter().flat_map(|v| v.to_le_bytes()));
    bytes.extend(&batch.burst);
    tauri::ipc::Response::new(bytes)
}

/// Interference mask file as raw bytes; empty when the observation has none (schema 1).
#[tauri::command]
pub fn observe_read_flags(state: State<'_, ObserveState>, id: String) -> Result<tauri::ipc::Response, CommandError> {
    Ok(tauri::ipc::Response::new(state.store.read_flags(&id)?.unwrap_or_default()))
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

/// Header carrying the percent-encoded JSON `{ meta, sync }` of an import.
const IMPORT_HEADER: &str = "x-import";

#[derive(Deserialize)]
struct ImportHeader {
    meta: ObservationMeta,
    sync: SyncState,
}

fn import_header(request: &tauri::ipc::Request<'_>) -> Result<ImportHeader, CommandError> {
    let value = request
        .headers()
        .get(IMPORT_HEADER)
        .ok_or_else(|| CommandError::Message(format!("Import request is missing the {IMPORT_HEADER} header.")))?;
    let decoded = percent_encoding::percent_decode(value.as_bytes()).decode_utf8().map_err(|_| {
        CommandError::Message(format!("The {IMPORT_HEADER} header is not valid percent-encoded UTF-8."))
    })?;
    serde_json::from_str(&decoded).map_err(|error| {
        CommandError::Message(format!("The {IMPORT_HEADER} header does not hold a valid import record: {error}"))
    })
}

/// Stores a downloaded observation. The body is the spectrum file as raw bytes; the metadata and
/// sync record are in the `x-import` header, since a raw body leaves no room for arguments.
#[tauri::command]
pub fn observe_import(
    state: State<'_, ObserveState>,
    request: tauri::ipc::Request<'_>,
) -> Result<LocalObservation, CommandError> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(CommandError::Message("Import expects the spectra as a raw request body.".into()));
    };
    let ImportHeader { meta, sync } = import_header(&request)?;
    Ok(state.store.import(&meta, bytes, &sync)?)
}

#[tauri::command]
pub fn observe_update_text(
    state: State<'_, ObserveState>,
    id: String,
    target_name: String,
    notes: String,
) -> Result<ObservationMeta, CommandError> {
    Ok(state.store.update_text(&id, &target_name, &notes)?)
}

#[cfg(test)]
mod tests {
    use rt_observe::Store;
    use time::OffsetDateTime;
    use time::format_description::well_known::Rfc3339;

    use super::*;
    use crate::packs::PacksState;

    const PACK: &[u8] = include_bytes!("../../crates/rt-core/tests/fixtures/hi4pi-test.rtpack");

    fn installed() -> (tempfile::TempDir, PacksState, PackSky) {
        let dir = tempfile::tempdir().unwrap();
        let packs = PacksState::open(dir.path().join("packs")).unwrap();
        let sha256 = crate::packs::sha256_hex(PACK);
        let request = crate::packs::DownloadRequest {
            name: "hi4pi-sky-test".into(),
            version: 1,
            sha256: sha256.clone(),
            size_bytes: PACK.len() as u64,
            url: String::new(),
        };
        packs.install(&request, PACK, || false).unwrap();
        (dir, packs, PackSky { name: "hi4pi-sky-test".into(), version: 1, sha256, eta: 0.7 })
    }

    fn request(sky: Option<PackSky>) -> StartRequest {
        StartRequest {
            setup: ObservationSetup::default(),
            source: SourceKind::Synthetic,
            synthetic: SyntheticParams { sky, ..SyntheticParams::default() },
            time_scale: 1.0,
            max_duration_s: None,
            rest_frequency_hz: HI_REST_HZ,
        }
    }

    fn refusal(result: Result<Box<dyn SpectrumSource>, CommandError>) -> String {
        match result.err().expect("refused") {
            CommandError::Message(m) => m,
            CommandError::Fields(f) => format!("{f:?}"),
        }
    }

    #[test]
    fn a_pack_sky_starts_and_none_stays_built_in() {
        let (_dir, packs, sky) = installed();
        assert!(synthetic_source(&packs, &request(Some(sky)), 1.8e9).is_ok());
        assert!(synthetic_source(&packs, &request(None), 1.8e9).is_ok());
    }

    #[test]
    fn a_changed_or_missing_pack_is_refused() {
        let (_dir, packs, sky) = installed();
        let changed = "The selected data pack has changed; choose it again.";
        let wrong_version = PackSky { version: 2, ..sky.clone() };
        assert_eq!(refusal(synthetic_source(&packs, &request(Some(wrong_version)), 0.0)), changed);
        let wrong_sha = PackSky { sha256: "0".repeat(64), ..sky.clone() };
        assert_eq!(refusal(synthetic_source(&packs, &request(Some(wrong_sha)), 0.0)), changed);
        let missing = PackSky { name: "hi4pi-sky".into(), ..sky };
        assert_eq!(
            refusal(synthetic_source(&packs, &request(Some(missing)), 0.0)),
            "Data pack \"hi4pi-sky\" is not installed."
        );
    }

    #[test]
    fn the_source_start_time_equals_the_stored_one() {
        let (_dir, _packs, sky) = installed();
        let started = stored_now();
        let start_unix_s = started.unix_timestamp_nanos() as f64 / 1e9;
        let mut draft = Draft::starting_now(
            ObservationSetup::default(),
            SyntheticSource::new(SyntheticParams::default()).unwrap().format(),
            SourceKind::Synthetic,
            Some(request(Some(sky.clone())).synthetic),
            "test",
        );
        draft.started_at = started;
        let store_dir = tempfile::tempdir().unwrap();
        let store = Store::open(store_dir.path()).unwrap();
        let writer = store.begin(draft).unwrap();
        let stored = OffsetDateTime::parse(writer.started_at(), &Rfc3339).unwrap();
        assert_eq!(stored.unix_timestamp_nanos() as f64 / 1e9, start_unix_s);
    }
}
