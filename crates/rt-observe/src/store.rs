//! Local observation folder.
//!
//! Layout:
//!
//! ```text
//! <root>/<uuid>/meta.json        metadata (rt_core::observation::ObservationMeta)
//! <root>/<uuid>/spectra.f32le    little-endian 32-bit float, spectrum × channel, row by row, no header
//! <root>/<uuid>/sync.json        only if uploaded: when, and on whose behalf
//! <root>/<uuid>.partial/         observation still recording or interrupted
//! ```
//!
//! Spectra are appended to the file as they arrive. If the app closes during a recording, the folder
//! keeps the `.partial` name and is recovered with `recover_partials` on the next start.
//!
//! A running recording keeps the spectrum file locked. Recovery does not touch a locked file, so
//! a running recording is not corrupted even if a second instance of the app is opened. When the
//! process dies, the operating system releases the lock.

use std::fmt;
use std::fs::{self, File, TryLockError};
use std::io::{self, Read as _, Seek as _, SeekFrom, Write as _};
use std::path::{Path, PathBuf};

use rt_core::observation::{ObservationMeta, ObservationSetup, SCHEMA_VERSION};
use rt_core::spectrum::{MAX_PREVIEW_POINTS, RunningMean, SourceKind, SpectrumFormat, preview};
use rt_core::synthetic::SyntheticParams;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use time::format_description::well_known::Rfc3339;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

pub const META_FILE: &str = "meta.json";
pub const SPECTRA_FILE: &str = "spectra.f32le";
pub const SYNC_FILE: &str = "sync.json";

const PARTIAL_SUFFIX: &str = ".partial";

#[derive(Debug)]
pub enum StoreError {
    /// The ID is not a UUID. An external ID is rejected before it is turned into a file path.
    InvalidId,
    NotFound,
    /// Finishing was requested before any spectrum was written.
    Empty,
    /// The spectrum from the source cannot be written (wrong length or non-finite value).
    BadSpectrum(String),
    /// The observation on disk does not match its metadata.
    Corrupt(String),
    Io(io::Error),
}

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidId => write!(f, "Invalid observation ID."),
            Self::NotFound => write!(f, "Observation not found on this device."),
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

/// What is needed to start a new observation.
#[derive(Debug, Clone)]
pub struct Draft {
    pub setup: ObservationSetup,
    pub format: SpectrumFormat,
    pub source: SourceKind,
    pub synthetic: Option<SyntheticParams>,
    pub app_version: String,
    pub started_at: OffsetDateTime,
}

impl Draft {
    /// A draft whose start time is now (UTC).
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
            started_at: OffsetDateTime::now_utc(),
        }
    }
}

/// Marker showing that the observation was uploaded to the server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncState {
    pub uploaded_at: String,
    pub owner_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalObservation {
    pub meta: ObservationMeta,
    pub sync: Option<SyncState>,
    /// Size of the spectrum file, bytes.
    pub size_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalList {
    /// Newest observation first.
    pub observations: Vec<LocalObservation>,
    /// Names of observation folders that could not be read.
    pub unreadable: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct Store {
    root: PathBuf,
}

/// Formats the time as RFC 3339, in UTC, with millisecond precision.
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

/// Writes the file under a temporary name first, then renames it; no half-written file is left.
pub(crate) fn write_atomic(path: &Path, contents: &[u8]) -> io::Result<()> {
    let temporary = path.with_extension("tmp");
    fs::write(&temporary, contents)?;
    fs::rename(&temporary, path)
}

fn write_meta(dir: &Path, meta: &ObservationMeta) -> Result<(), StoreError> {
    let json = serde_json::to_vec_pretty(meta).map_err(|e| StoreError::Corrupt(e.to_string()))?;
    write_atomic(&dir.join(META_FILE), &json)?;
    Ok(())
}

fn read_meta(dir: &Path) -> Result<ObservationMeta, StoreError> {
    let bytes = fs::read(dir.join(META_FILE))?;
    serde_json::from_slice(&bytes).map_err(|e| StoreError::Corrupt(format!("could not read metadata ({e})")))
}

fn lock_error(error: TryLockError) -> StoreError {
    match error {
        TryLockError::WouldBlock => StoreError::Io(io::Error::other("spectrum file is in use by another recording")),
        TryLockError::Error(error) => StoreError::Io(error),
    }
}

fn is_uuid(text: &str) -> bool {
    // `parse_str` also accepts braced and hyphenless forms; only the standard 36-character form
    // is used as a folder name.
    text.len() == 36 && Uuid::parse_str(text).is_ok()
}

impl Store {
    /// Creates the root folder if it does not exist.
    pub fn open(root: impl Into<PathBuf>) -> Result<Self, StoreError> {
        let root = root.into();
        fs::create_dir_all(&root)?;
        Ok(Self { root })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Validates the ID and returns the path of the observation folder. Does not check that the folder exists.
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

    /// Opens a new observation. The folder keeps the `.partial` name until `finish` is called.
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
        };
        // The draft metadata is written right away so recovery knows the format if the recording is interrupted.
        write_meta(&partial_dir, &meta)?;
        let file = File::create(partial_dir.join(SPECTRA_FILE))?;
        // The lock is held as long as the writer lives; recovery recognizes this folder as a running recording.
        file.try_lock().map_err(lock_error)?;

        Ok(Writer {
            final_dir: self.root.join(&id),
            partial_dir,
            file,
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

    /// Bytes of the spectrum file. Returns `Corrupt` if the size or hash does not match the metadata.
    pub fn read_spectra(&self, id: &str) -> Result<Vec<u8>, StoreError> {
        let dir = self.existing_dir(id)?;
        let meta = read_meta(&dir)?;
        let bytes = fs::read(dir.join(SPECTRA_FILE))?;

        let expected = meta.spectrum_count * meta.format.bytes_per_spectrum();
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

    pub fn delete(&self, id: &str) -> Result<(), StoreError> {
        let dir = self.existing_dir(id)?;
        fs::remove_dir_all(dir)?;
        Ok(())
    }

    pub fn mark_uploaded(&self, id: &str, sync: &SyncState) -> Result<(), StoreError> {
        let dir = self.existing_dir(id)?;
        let json = serde_json::to_vec_pretty(sync).map_err(|e| StoreError::Corrupt(e.to_string()))?;
        write_atomic(&dir.join(SYNC_FILE), &json)?;
        Ok(())
    }

    /// Removes the uploaded marker. Does not fail if there is no marker.
    pub fn clear_uploaded(&self, id: &str) -> Result<(), StoreError> {
        let dir = self.existing_dir(id)?;
        match fs::remove_file(dir.join(SYNC_FILE)) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.into()),
        }
    }

    /// Completes interrupted recordings and returns the IDs of the recovered observations.
    ///
    /// A folder with at least one complete spectrum is turned into a finished observation marked
    /// `interrupted`; a folder with no spectra is deleted. A folder whose metadata cannot be read or
    /// whose recording is still running (file locked) is left untouched.
    pub fn recover_partials(&self) -> Vec<String> {
        let mut recovered = Vec::new();
        let Ok(entries) = fs::read_dir(&self.root) else {
            return recovered;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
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

    /// Recovers a single partial folder. `true` if an observation was created; `false` if the folder
    /// was deleted because it was empty or skipped because its recording is still running.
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
            // File is locked: a recording is running right now (in another instance of the app). Leave it alone.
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

        // Truncate the leftover of a half-written last spectrum.
        let kept = count * per_spectrum;
        if kept != length {
            file.set_len(kept)?;
        }

        let mut bytes = Vec::with_capacity(kept as usize);
        file.seek(SeekFrom::Start(0))?;
        file.read_to_end(&mut bytes)?;
        // Close the file before renaming the folder (Windows does not move a folder with an open file).
        drop(file);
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

/// Writer for a running observation. If dropped without calling `finish`, the folder stays `.partial`.
#[derive(Debug)]
pub struct Writer {
    partial_dir: PathBuf,
    final_dir: PathBuf,
    file: File,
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

    /// Start time of the observation, RFC 3339 (UTC).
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

    /// Appends the spectrum to the file. On an invalid spectrum the file and the counter do not change.
    pub fn append(&mut self, spectrum: &[f32]) -> Result<(), StoreError> {
        let channels = self.meta.format.channels as usize;
        if spectrum.len() != channels {
            return Err(StoreError::BadSpectrum(format!("Expected {} channels, got {}.", channels, spectrum.len())));
        }
        if let Some(index) = spectrum.iter().position(|value| !value.is_finite()) {
            return Err(StoreError::BadSpectrum(format!("Channel {index} has a non-finite value.")));
        }

        let bytes = le_bytes(spectrum);
        self.file.write_all(&bytes)?;
        self.hasher.update(&bytes);
        self.mean.add(spectrum);
        self.bytes_written += bytes.len() as u64;
        Ok(())
    }

    /// Closes the observation: completes the metadata and moves the folder to its final name.
    /// If there are no spectra, deletes the folder and returns `Empty`.
    pub fn finish(mut self) -> Result<ObservationMeta, StoreError> {
        let count = self.mean.count();
        if count == 0 {
            drop(self.file);
            fs::remove_dir_all(&self.partial_dir)?;
            return Err(StoreError::Empty);
        }

        self.file.sync_all()?;
        self.meta.spectrum_count = count;
        self.meta.ended_at = format_time(end_time(self.started_at, count, self.meta.format.integration_s));
        self.meta.spectra_sha256 = hex(&self.hasher.finalize());
        self.meta.preview = preview(&self.mean.mean(), MAX_PREVIEW_POINTS);
        write_meta(&self.partial_dir, &self.meta)?;
        drop(self.file);
        fs::rename(&self.partial_dir, &self.final_dir)?;
        Ok(self.meta)
    }

    /// Deletes the observation without saving it.
    pub fn discard(self) {
        drop(self.file);
        let _ = fs::remove_dir_all(&self.partial_dir);
    }
}

#[cfg(test)]
#[path = "store_tests.rs"]
pub(crate) mod tests;
