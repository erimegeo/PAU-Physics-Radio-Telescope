//! Local observation store.
//!
//! ```text
//! <root>/<uuid>/meta.json        metadata (rt_core::observation::ObservationMeta)
//! <root>/<uuid>/spectra.f32le    float32 little-endian, row-major [spectrum][channel], no header
//! <root>/<uuid>/flags.u8         interference mask, row-major [spectrum][byte], channel k is byte k/8, bit k mod 8
//!                                (LSB first); local only, absent in schema 1 and downloaded observations
//! <root>/<uuid>/sync.json        upload record (time, owner, optional invalidation); present only after upload
//! <root>/<uuid>/processing.json  last processing run (request and result); local only, written by the app
//! <root>/<uuid>.partial/         recording in progress or interrupted
//! <root>/<uuid>.import/          download being verified; renamed to `<uuid>/` or removed
//! ```
//!
//! Spectra are appended as they arrive. A recording interrupted by an exit keeps the `.partial`
//! suffix and is completed by `recover_partials` at the next start.
//!
//! The spectrum file of a running recording holds an exclusive lock and recovery skips locked
//! files, so a second instance of the app cannot disturb an active recording. The operating
//! system releases the lock when the process exits.

use std::fmt;
use std::fs::{self, File, TryLockError};
use std::io::{self, Read as _, Seek as _, SeekFrom, Write as _};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use rt_core::observation::{MAX_NOTES, MAX_TARGET_NAME, ObservationMeta, ObservationSetup, RfiSummary, SCHEMA_VERSION};
use rt_core::spectrum::{Integration, MAX_PREVIEW_POINTS, RunningMean, SourceKind, SpectrumFormat, preview};
use rt_core::synthetic::SyntheticParams;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use time::format_description::well_known::Rfc3339;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

pub const META_FILE: &str = "meta.json";
pub const SPECTRA_FILE: &str = "spectra.f32le";
/// Interference mask file; never uploaded, so it does not count toward `MAX_UPLOAD_BYTES`.
pub const FLAGS_FILE: &str = "flags.u8";
pub const SYNC_FILE: &str = "sync.json";
/// Last processing run of the observation; never uploaded.
pub const PROCESSING_FILE: &str = "processing.json";

const PARTIAL_SUFFIX: &str = ".partial";
const IMPORT_SUFFIX: &str = ".import";

#[derive(Debug)]
pub enum StoreError {
    /// ID is not a hyphenated UUID; checked before any ID is used in a file path.
    InvalidId,
    NotFound,
    /// An observation with this ID is already stored.
    Exists,
    /// Name or notes exceed their character limit.
    InvalidText(String),
    /// Finish requested with no spectrum written.
    Empty,
    /// Spectrum rejected: wrong length or non-finite value.
    BadSpectrum(String),
    /// Files on disk inconsistent with the metadata.
    Corrupt(String),
    Io(io::Error),
}

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidId => write!(f, "Invalid observation ID."),
            Self::NotFound => write!(f, "Observation not found on this device."),
            Self::Exists => write!(f, "Observation already exists on this computer."),
            Self::InvalidText(reason) => write!(f, "{reason}"),
            Self::Empty => write!(f, "No spectra were collected; the observation was not saved."),
            Self::BadSpectrum(reason) => write!(f, "The source returned an invalid spectrum: {reason}"),
            Self::Corrupt(reason) => write!(f, "Observation file is corrupt: {reason}"),
            Self::Io(error) => write!(f, "File operation failed: {error}"),
        }
    }
}

impl std::error::Error for StoreError {}

impl From<io::Error> for StoreError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

/// Parameters required to open a new observation.
#[derive(Debug, Clone)]
pub struct Draft {
    pub setup: ObservationSetup,
    pub format: SpectrumFormat,
    pub source: SourceKind,
    pub synthetic: Option<SyntheticParams>,
    pub app_version: String,
    pub started_at: OffsetDateTime,
    /// Rest frequency of the observed line (Hz); `None` until the start request supplies it.
    pub rest_frequency_hz: Option<f64>,
}

/// The current UTC time cut to the millisecond precision `meta.json` stores, so a start time
/// used before recording (the synthetic sky) equals the one read back later.
pub fn stored_now() -> OffsetDateTime {
    let now = OffsetDateTime::now_utc();
    now.replace_nanosecond(u32::from(now.millisecond()) * 1_000_000).unwrap_or(now)
}

impl Draft {
    /// Draft with the start time set to the current UTC time (to the millisecond).
    pub fn starting_now(
        setup: ObservationSetup,
        format: SpectrumFormat,
        source: SourceKind,
        synthetic: Option<SyntheticParams>,
        app_version: &str,
    ) -> Self {
        Self {
            setup,
            format,
            source,
            synthetic,
            app_version: app_version.to_string(),
            started_at: stored_now(),
            rest_frequency_hz: None,
        }
    }
}

/// Upload record of an observation (contents of `sync.json`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncState {
    pub uploaded_at: String,
    pub owner_id: String,
    /// Set when the observation was invalidated in the cloud; the data stay in place.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub invalidation: Option<Invalidation>,
    /// Origin of the server holding the upload (e.g. `https://rt-api.example.org`). Absent in files
    /// written before the field existed; such a mark refers to the configured server.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server: Option<String>,
}

/// Invalidation record of an uploaded observation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Invalidation {
    /// ISO 8601 timestamp as returned by the cloud.
    pub at: String,
    /// UUID of the invalidating user.
    pub by: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalObservation {
    pub meta: ObservationMeta,
    pub sync: Option<SyncState>,
    /// Size of the spectrum file (bytes).
    pub size_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalList {
    /// Sorted by start time, newest first.
    pub observations: Vec<LocalObservation>,
    /// Folder names of observations that could not be read.
    pub unreadable: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct Store {
    root: PathBuf,
}

/// RFC 3339 timestamp in UTC, truncated to milliseconds.
fn format_time(time: OffsetDateTime) -> String {
    let millis = time.replace_nanosecond(u32::from(time.millisecond()) * 1_000_000).unwrap_or(time);
    millis.to_offset(time::UtcOffset::UTC).format(&Rfc3339).unwrap_or_default()
}

fn parse_time(text: &str) -> Option<OffsetDateTime> {
    OffsetDateTime::parse(text, &Rfc3339).ok()
}

fn end_time(started_at: OffsetDateTime, count: u64, integration_s: f64) -> OffsetDateTime {
    started_at + Duration::seconds_f64(count as f64 * integration_s)
}

fn hex(digest: &[u8]) -> String {
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn le_bytes(spectrum: &[f32]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(spectrum.len() * 4);
    for value in spectrum {
        bytes.extend_from_slice(&value.to_le_bytes());
    }
    bytes
}

/// Written to a temporary file and renamed, so an interrupted write never leaves a partial file. The
/// temporary name is unique per write, so two writers of the same file never write into one another's.
pub(crate) fn write_atomic(path: &Path, contents: &[u8]) -> io::Result<()> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(format!(".{}-{}.tmp", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    let temporary = path.with_file_name(name);
    let written = fs::write(&temporary, contents).and_then(|()| fs::rename(&temporary, path));
    if written.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    written
}

fn write_meta(dir: &Path, meta: &ObservationMeta) -> Result<(), StoreError> {
    let json = serde_json::to_vec_pretty(meta).map_err(|e| StoreError::Corrupt(e.to_string()))?;
    write_atomic(&dir.join(META_FILE), &json)?;
    Ok(())
}

fn write_sync(dir: &Path, sync: &SyncState) -> Result<(), StoreError> {
    let json = serde_json::to_vec_pretty(sync).map_err(|e| StoreError::Corrupt(e.to_string()))?;
    write_atomic(&dir.join(SYNC_FILE), &json)?;
    Ok(())
}

fn read_meta(dir: &Path) -> Result<ObservationMeta, StoreError> {
    let bytes = fs::read(dir.join(META_FILE))?;
    serde_json::from_slice(&bytes).map_err(|e| StoreError::Corrupt(format!("could not read metadata ({e})")))
}

/// Size of the spectrum file implied by the metadata [bytes]; `Corrupt` if it exceeds `u64`.
fn expected_bytes(meta: &ObservationMeta) -> Result<u64, StoreError> {
    meta.spectrum_count
        .checked_mul(meta.format.bytes_per_spectrum())
        .ok_or_else(|| StoreError::Corrupt("spectrum count in the metadata is out of range".into()))
}

fn lock_error(error: TryLockError) -> StoreError {
    match error {
        TryLockError::WouldBlock => StoreError::Io(io::Error::other("spectrum file is in use by another recording")),
        TryLockError::Error(error) => StoreError::Io(error),
    }
}

fn is_uuid(text: &str) -> bool {
    // `parse_str` also accepts the braced and simple forms; folder names use only the
    // 36-character hyphenated form.
    text.len() == 36 && Uuid::parse_str(text).is_ok()
}

impl Store {
    /// Opens the store at `root`, creating the directory if necessary.
    pub fn open(root: impl Into<PathBuf>) -> Result<Self, StoreError> {
        let root = root.into();
        fs::create_dir_all(&root)?;
        Ok(Self { root })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Folder path for a validated ID; existence is not checked.
    fn dir(&self, id: &str) -> Result<PathBuf, StoreError> {
        if !is_uuid(id) {
            return Err(StoreError::InvalidId);
        }
        Ok(self.root.join(id))
    }

    fn existing_dir(&self, id: &str) -> Result<PathBuf, StoreError> {
        let dir = self.dir(id)?;
        if dir.is_dir() { Ok(dir) } else { Err(StoreError::NotFound) }
    }

    /// Opens a new observation in `<uuid>.partial/`; the suffix is removed by `Writer::finish`.
    pub fn begin(&self, draft: Draft) -> Result<Writer, StoreError> {
        let id = Uuid::new_v4().to_string();
        let partial_dir = self.root.join(format!("{id}{PARTIAL_SUFFIX}"));
        fs::create_dir(&partial_dir)?;

        let started = format_time(draft.started_at);
        let meta = ObservationMeta {
            schema_version: SCHEMA_VERSION,
            id: id.clone(),
            started_at: started.clone(),
            ended_at: started,
            target_name: draft.setup.target_name,
            notes: draft.setup.notes,
            site: draft.setup.site,
            pointing: draft.setup.pointing,
            format: draft.format,
            spectrum_count: 0,
            source: draft.source,
            synthetic: draft.synthetic,
            hardware: draft.setup.hardware,
            device_name: draft.setup.device_name,
            app_version: draft.app_version,
            spectra_file: SPECTRA_FILE.to_string(),
            spectra_sha256: String::new(),
            preview: Vec::new(),
            interrupted: false,
            rest_frequency_hz: draft.rest_frequency_hz,
            max_hold: None,
            rfi: None,
            reference: draft.setup.reference,
        };
        // Draft metadata is written first, so that recovery knows the spectrum format.
        write_meta(&partial_dir, &meta)?;
        let file = File::create(partial_dir.join(SPECTRA_FILE))?;
        // Held for the lifetime of the writer; marks the folder as an active recording for recovery.
        file.try_lock().map_err(lock_error)?;
        let flags_file = File::create(partial_dir.join(FLAGS_FILE))?;

        Ok(Writer {
            final_dir: self.root.join(&id),
            partial_dir,
            file,
            flags_file,
            max_hold: Vec::new(),
            rfi: None,
            hasher: Sha256::new(),
            mean: RunningMean::new(draft.format.channels as usize),
            started_at: draft.started_at,
            bytes_written: 0,
            meta,
        })
    }

    pub fn list(&self) -> Result<LocalList, StoreError> {
        let mut observations = Vec::new();
        let mut unreadable = Vec::new();

        for entry in fs::read_dir(&self.root)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if !entry.path().is_dir() || !is_uuid(&name) {
                continue;
            }
            match self.load(&entry.path()) {
                Ok(observation) if parse_time(&observation.meta.started_at).is_some() => observations.push(observation),
                _ => unreadable.push(name),
            }
        }

        observations.sort_by_key(|observation| std::cmp::Reverse(parse_time(&observation.meta.started_at)));
        unreadable.sort();
        Ok(LocalList { observations, unreadable })
    }

    fn load(&self, dir: &Path) -> Result<LocalObservation, StoreError> {
        let meta = read_meta(dir)?;
        let size_bytes = fs::metadata(dir.join(SPECTRA_FILE))?.len();
        let sync = match fs::read(dir.join(SYNC_FILE)) {
            Ok(bytes) => serde_json::from_slice(&bytes).ok(),
            Err(_) => None,
        };
        Ok(LocalObservation { meta, sync, size_bytes })
    }

    pub fn get(&self, id: &str) -> Result<LocalObservation, StoreError> {
        let dir = self.existing_dir(id)?;
        self.load(&dir)
    }

    /// Contents of the spectrum file, checked against the size and SHA-256 digest in the metadata
    /// (`Corrupt` on mismatch).
    pub fn read_spectra(&self, id: &str) -> Result<Vec<u8>, StoreError> {
        let dir = self.existing_dir(id)?;
        let meta = read_meta(&dir)?;
        let bytes = fs::read(dir.join(SPECTRA_FILE))?;

        let expected = expected_bytes(&meta)?;
        if bytes.len() as u64 != expected {
            return Err(StoreError::Corrupt(format!(
                "file is {} bytes, metadata says it should be {expected} bytes",
                bytes.len()
            )));
        }
        if hex(&Sha256::digest(&bytes)) != meta.spectra_sha256 {
            return Err(StoreError::Corrupt("file hash does not match the hash in the metadata".into()));
        }
        Ok(bytes)
    }

    /// Contents of the interference mask, `ceil(channels / 8)` bytes per spectrum; `None` if the
    /// observation has none (schema 1, downloaded).
    pub fn read_flags(&self, id: &str) -> Result<Option<Vec<u8>>, StoreError> {
        let dir = self.existing_dir(id)?;
        let bytes = match fs::read(dir.join(FLAGS_FILE)) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        let meta = read_meta(&dir)?;
        let expected = meta.spectrum_count.saturating_mul(u64::from(meta.format.channels.div_ceil(8)));
        if bytes.len() as u64 != expected {
            return Err(StoreError::Corrupt(format!(
                "flag file is {} bytes, metadata says it should be {expected} bytes",
                bytes.len()
            )));
        }
        Ok(Some(bytes))
    }

    /// Stores a downloaded observation. The spectra are checked against the size and SHA-256 digest in
    /// `meta` and staged in `<id>.import/`, so a failed import leaves no `<id>/` folder.
    /// `sync` is written as given, including any invalidation.
    pub fn import(
        &self,
        meta: &ObservationMeta,
        bytes: &[u8],
        sync: &SyncState,
    ) -> Result<LocalObservation, StoreError> {
        let final_dir = self.dir(&meta.id)?;
        if final_dir.exists() {
            return Err(StoreError::Exists);
        }
        let expected = expected_bytes(meta)?;
        if bytes.len() as u64 != expected {
            return Err(StoreError::Corrupt(format!(
                "download is {} bytes, metadata says it should be {expected} bytes",
                bytes.len()
            )));
        }
        if hex(&Sha256::digest(bytes)) != meta.spectra_sha256 {
            return Err(StoreError::Corrupt("download hash does not match the hash in the metadata".into()));
        }

        let staging = self.root.join(format!("{}{IMPORT_SUFFIX}", meta.id));
        // A staging folder left by an interrupted import is replaced.
        if staging.exists() {
            fs::remove_dir_all(&staging)?;
        }
        let result = Self::stage(&staging, meta, bytes, sync).and_then(|()| {
            fs::rename(&staging, &final_dir)?;
            self.load(&final_dir)
        });
        if result.is_err() {
            let _ = fs::remove_dir_all(&staging);
        }
        result
    }

    fn stage(dir: &Path, meta: &ObservationMeta, bytes: &[u8], sync: &SyncState) -> Result<(), StoreError> {
        fs::create_dir(dir)?;
        write_meta(dir, meta)?;
        let file = File::create(dir.join(SPECTRA_FILE))?;
        (&file).write_all(bytes)?;
        file.sync_all()?;
        // Closed before the rename; Windows cannot move a directory containing an open file.
        drop(file);
        write_sync(dir, sync)
    }

    /// Replaces the target name and notes in `meta.json`; every other field is kept. The limits
    /// are those of `ObservationSetup`, counted in characters.
    pub fn update_text(&self, id: &str, target_name: &str, notes: &str) -> Result<ObservationMeta, StoreError> {
        if target_name.chars().count() > MAX_TARGET_NAME {
            return Err(StoreError::InvalidText(format!("Target name can be at most {MAX_TARGET_NAME} characters.")));
        }
        if notes.chars().count() > MAX_NOTES {
            return Err(StoreError::InvalidText(format!("Notes can be at most {MAX_NOTES} characters.")));
        }
        let dir = self.existing_dir(id)?;
        let mut meta = read_meta(&dir)?;
        meta.target_name = target_name.to_string();
        meta.notes = notes.to_string();
        write_meta(&dir, &meta)?;
        Ok(meta)
    }

    pub fn delete(&self, id: &str) -> Result<(), StoreError> {
        let dir = self.existing_dir(id)?;
        fs::remove_dir_all(dir)?;
        Ok(())
    }

    pub fn mark_uploaded(&self, id: &str, sync: &SyncState) -> Result<(), StoreError> {
        write_sync(&self.existing_dir(id)?, sync)
    }

    /// Removes `sync.json`; a missing file is not an error.
    pub fn clear_uploaded(&self, id: &str) -> Result<(), StoreError> {
        let dir = self.existing_dir(id)?;
        match fs::remove_file(dir.join(SYNC_FILE)) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.into()),
        }
    }

    /// Replaces `processing.json` of an observation with `json`, atomically.
    pub fn write_processing(&self, id: &str, json: &[u8]) -> Result<(), StoreError> {
        write_atomic(&self.existing_dir(id)?.join(PROCESSING_FILE), json)?;
        Ok(())
    }

    /// Contents of `processing.json`; `None` if the observation has not been processed.
    pub fn read_processing(&self, id: &str) -> Result<Option<Vec<u8>>, StoreError> {
        match fs::read(self.existing_dir(id)?.join(PROCESSING_FILE)) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    /// Completes interrupted recordings; returns the IDs of the recovered observations.
    ///
    /// A `.partial` folder with at least one complete spectrum becomes a finished observation
    /// flagged `interrupted`; one without a complete spectrum is deleted. Folders with unreadable
    /// metadata, or whose spectrum file is locked by a running recording, are left as they are.
    /// `.import` folders left by an interrupted download are removed.
    pub fn recover_partials(&self) -> Vec<String> {
        let mut recovered = Vec::new();
        let Ok(entries) = fs::read_dir(&self.root) else {
            return recovered;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if let Some(id) = name.strip_suffix(IMPORT_SUFFIX) {
                if is_uuid(id) && entry.path().is_dir() {
                    let _ = fs::remove_dir_all(entry.path());
                }
                continue;
            }
            let Some(id) = name.strip_suffix(PARTIAL_SUFFIX) else {
                continue;
            };
            if !is_uuid(id) || !entry.path().is_dir() {
                continue;
            }
            if let Ok(true) = self.recover(&entry.path(), id) {
                recovered.push(id.to_string());
            }
        }
        recovered.sort();
        recovered
    }

    /// Recovers one `.partial` folder. Returns `true` if an observation was created, `false` if the
    /// folder was empty (deleted) or belongs to a running recording (skipped).
    fn recover(&self, partial_dir: &Path, id: &str) -> Result<bool, StoreError> {
        let mut meta = read_meta(partial_dir)?;
        let per_spectrum = meta.format.bytes_per_spectrum();
        if meta.id != id || per_spectrum == 0 {
            return Err(StoreError::Corrupt("draft metadata does not match the folder".into()));
        }
        let started_at =
            parse_time(&meta.started_at).ok_or_else(|| StoreError::Corrupt("could not read start time".into()))?;

        let mut file = match fs::OpenOptions::new().read(true).write(true).open(partial_dir.join(SPECTRA_FILE)) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                fs::remove_dir_all(partial_dir)?;
                return Ok(false);
            }
            Err(error) => return Err(error.into()),
        };
        match file.try_lock() {
            Ok(()) => {}
            // Locked by a running recording in another instance of the app.
            Err(TryLockError::WouldBlock) => return Ok(false),
            Err(TryLockError::Error(error)) => return Err(error.into()),
        }

        let length = file.metadata()?.len();
        let count = length / per_spectrum;
        if count == 0 {
            drop(file);
            fs::remove_dir_all(partial_dir)?;
            return Ok(false);
        }

        // Drop an incomplete trailing spectrum.
        let kept = count * per_spectrum;
        if kept != length {
            file.set_len(kept)?;
        }

        let mut bytes = Vec::with_capacity(kept as usize);
        file.seek(SeekFrom::Start(0))?;
        file.read_to_end(&mut bytes)?;
        // Closed before the rename; Windows cannot move a directory containing an open file.
        drop(file);
        // Flags are written before their spectrum, so after a crash they are never shorter.
        let flags_kept = count * u64::from(meta.format.channels.div_ceil(8));
        let flags_path = partial_dir.join(FLAGS_FILE);
        match fs::OpenOptions::new().write(true).open(&flags_path) {
            // A shorter mask would be zero-padded, which reads as "unflagged": drop it instead.
            Ok(flags) if flags.metadata()?.len() < flags_kept => {
                drop(flags);
                fs::remove_file(&flags_path)?;
            }
            Ok(flags) => flags.set_len(flags_kept)?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        let channels = meta.format.channels as usize;
        let mut mean = RunningMean::new(channels);
        let mut spectrum = vec![0.0_f32; channels];
        for row in bytes.chunks_exact(per_spectrum as usize) {
            let (values, _) = row.as_chunks::<4>();
            for (value, raw) in spectrum.iter_mut().zip(values) {
                *value = f32::from_le_bytes(*raw);
            }
            mean.add(&spectrum);
        }

        meta.spectrum_count = count;
        meta.ended_at = format_time(end_time(started_at, count, meta.format.integration_s));
        meta.spectra_sha256 = hex(&Sha256::digest(&bytes));
        meta.preview = preview(&mean.mean(), MAX_PREVIEW_POINTS);
        meta.interrupted = true;
        write_meta(partial_dir, &meta)?;
        fs::rename(partial_dir, self.root.join(id))?;
        Ok(true)
    }
}

/// Writer of a running observation. Dropped without `finish`, the folder keeps its `.partial` suffix.
#[derive(Debug)]
pub struct Writer {
    partial_dir: PathBuf,
    final_dir: PathBuf,
    file: File,
    flags_file: File,
    max_hold: Vec<f32>,
    rfi: Option<RfiSummary>,
    hasher: Sha256,
    mean: RunningMean,
    started_at: OffsetDateTime,
    bytes_written: u64,
    meta: ObservationMeta,
}

impl Writer {
    pub fn id(&self) -> &str {
        &self.meta.id
    }

    /// Start time of the observation (RFC 3339, UTC).
    pub fn started_at(&self) -> &str {
        &self.meta.started_at
    }

    pub fn count(&self) -> u64 {
        self.mean.count()
    }

    pub fn bytes_written(&self) -> u64 {
        self.bytes_written
    }

    /// Mean of the spectra written so far.
    pub fn mean(&self) -> Vec<f32> {
        self.mean.mean()
    }

    /// Interference summary stored in the metadata by `finish`.
    pub fn set_rfi(&mut self, rfi: RfiSummary) {
        self.rfi = Some(rfi);
    }

    /// Appends one integration: the mean to the spectrum file, the flags to the mask file. An
    /// invalid integration is rejected and leaves the files and the count unchanged.
    pub fn append(&mut self, integration: &Integration) -> Result<(), StoreError> {
        let spectrum = integration.mean.as_slice();
        let channels = self.meta.format.channels as usize;
        if spectrum.len() != channels {
            return Err(StoreError::BadSpectrum(format!("Expected {} channels, got {}.", channels, spectrum.len())));
        }
        if integration.max_hold.len() != channels {
            return Err(StoreError::BadSpectrum(format!(
                "Expected {} max-hold channels, got {}.",
                channels,
                integration.max_hold.len()
            )));
        }
        if integration.flags.len() != channels.div_ceil(8) {
            return Err(StoreError::BadSpectrum(format!(
                "Expected {} flag bytes, got {}.",
                channels.div_ceil(8),
                integration.flags.len()
            )));
        }
        if let Some(index) = spectrum.iter().position(|value| !value.is_finite()) {
            return Err(StoreError::BadSpectrum(format!("Channel {index} has a non-finite value.")));
        }

        let bytes = le_bytes(spectrum);
        // Flags first: after a crash the mask is never shorter than the spectra, so recovery truncates it.
        self.flags_file.write_all(&integration.flags)?;
        self.file.write_all(&bytes)?;
        self.hasher.update(&bytes);
        self.mean.add(spectrum);
        self.bytes_written += bytes.len() as u64;
        self.max_hold.clone_from(&integration.max_hold);
        Ok(())
    }

    /// Completes the metadata and renames the folder to its final name. With no spectrum written,
    /// the folder is deleted and `Empty` is returned.
    pub fn finish(mut self) -> Result<ObservationMeta, StoreError> {
        let count = self.mean.count();
        if count == 0 {
            drop(self.file);
            drop(self.flags_file);
            fs::remove_dir_all(&self.partial_dir)?;
            return Err(StoreError::Empty);
        }

        self.file.sync_all()?;
        // A failed spectrum write can leave the mask one spectrum longer.
        self.flags_file.set_len(count * u64::from(self.meta.format.channels.div_ceil(8)))?;
        self.flags_file.sync_all()?;
        self.meta.max_hold = Some(std::mem::take(&mut self.max_hold));
        self.meta.rfi = self.rfi.take();
        self.meta.spectrum_count = count;
        self.meta.ended_at = format_time(end_time(self.started_at, count, self.meta.format.integration_s));
        self.meta.spectra_sha256 = hex(&self.hasher.finalize());
        self.meta.preview = preview(&self.mean.mean(), MAX_PREVIEW_POINTS);
        write_meta(&self.partial_dir, &self.meta)?;
        drop(self.file);
        drop(self.flags_file);
        fs::rename(&self.partial_dir, &self.final_dir)?;
        Ok(self.meta)
    }

    /// Deletes the observation folder without saving.
    pub fn discard(self) {
        drop(self.file);
        drop(self.flags_file);
        let _ = fs::remove_dir_all(&self.partial_dir);
    }
}

#[cfg(test)]
#[path = "store_tests.rs"]
pub(crate) mod tests;
