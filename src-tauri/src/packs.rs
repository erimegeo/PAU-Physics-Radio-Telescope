//! Data packs: versioned reference data files (the HI sky model) installed under `<app data>/packs`.
//!
//! Each pack is `<name>.rtpack` with an install record `<name>.json` ([`InstalledPack`]). A download
//! streams into `<name>.rtpack.part`, which survives a restart so the next attempt resumes it. An
//! install checks the file, puts it in place as `<name>.rtpack.partial` (a copy, for a file import) or
//! the part itself (a download), then renames it over the old pack, so a failed install never touches
//! the previous pack. Installing and removing are refused while a recording runs, because a recording
//! must not see its reference data change.

use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use rt_core::pack::{HiCube, PackError, PackHeader, read_header};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::ipc::Channel;
use tauri::{AppHandle, Runtime, State};
use tauri_plugin_dialog::DialogExt;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

use crate::observe::{CommandError, ObserveState};

const RECORDING_MESSAGE: &str = "A recording is running. Stop it before changing data packs.";

/// Install record of a pack, stored as `<name>.json` and returned by `packs_list`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledPack {
    pub name: String,
    pub version: u32,
    pub kind: String,
    pub sha256: String,
    pub size_bytes: u64,
    /// ISO 8601 UTC.
    pub installed_at: String,
    pub header: PackHeader,
}

/// A pack to download: the server's row and a signed URL of its file.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadRequest {
    pub name: String,
    pub version: u32,
    pub sha256: String,
    pub size_bytes: u64,
    pub url: String,
}

/// Bytes of a download on disk and the pack's size.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub received: u64,
    pub total: u64,
}

pub struct PacksState {
    dir: PathBuf,
    /// Serializes installs and removals.
    write: Mutex<()>,
    /// Parsed cubes by pack name, valid for the recorded SHA-256.
    cubes: Mutex<HashMap<String, (String, Arc<HiCube>)>>,
    /// Downloads in progress by pack name; `true` once cancelled.
    downloads: Mutex<HashMap<String, bool>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn fail<T>(message: impl Into<String>) -> Result<T, CommandError> {
    Err(CommandError::Message(message.into()))
}

/// Same rule as `scripts/lib/pack-header.mjs`: it also keeps the name from leaving the folder.
fn valid_name(name: &str) -> bool {
    let b = name.as_bytes();
    (1..=64).contains(&b.len())
        && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit())
        && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

fn check_name(name: &str) -> Result<(), CommandError> {
    if valid_name(name) {
        Ok(())
    } else {
        fail("The data pack name is invalid; use 1 to 64 lowercase letters, digits and hyphens.")
    }
}

#[cfg(test)]
pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

fn hex(digest: &[u8]) -> String {
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

/// Writes `bytes` to `path` and flushes them to disk.
fn write_synced(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut file = fs::File::create(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

/// Makes renames in `dir` durable. Directories cannot be opened for syncing on Windows.
fn sync_dir(dir: &Path) {
    #[cfg(unix)]
    if let Ok(file) = fs::File::open(dir) {
        let _ = file.sync_all();
    }
    #[cfg(not(unix))]
    let _ = dir;
}

fn io_error(what: &str, error: std::io::Error) -> CommandError {
    CommandError::Message(format!("{what}: {error}"))
}

fn not_a_pack(error: PackError) -> CommandError {
    CommandError::Message(format!("Not a valid data pack: {error}"))
}

/// Largest header a pack may declare; a bound so a damaged length cannot cause a huge allocation.
const MAX_HEADER_BYTES: u64 = 1 << 20;
/// Size of the buffer the pack body is streamed through.
const READ_CHUNK_BYTES: usize = 8 << 20;
/// A download reports its progress at least this often.
const PROGRESS_STEP_BYTES: u64 = 1 << 20;

/// Header bytes, header and value count of a pack file.
type PackHead = (Vec<u8>, PackHeader, usize);

/// Reads the header of an open pack file and checks the file's length against it. Returns the header
/// bytes, the header and its value count; the inner error says why the file is not a usable pack.
fn read_head(file: &mut fs::File) -> std::io::Result<Result<PackHead, PackError>> {
    let len = file.metadata()?.len();
    // The 12-byte prefix (magic and header length) tells how much more header to read; on the prefix
    // alone the parser can only reject the magic or the alignment.
    let mut head = vec![0u8; len.min(12) as usize];
    file.read_exact(&mut head)?;
    if let Err(e) = read_header(&head)
        && e != PackError::Truncated
    {
        return Ok(Err(e));
    }
    let json_len = match head.get(8..12) {
        Some(b) => u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as u64,
        None => return Ok(Err(PackError::Truncated)),
    };
    if json_len > MAX_HEADER_BYTES || len < 12 + json_len {
        return Ok(Err(PackError::Truncated));
    }
    head.resize(12 + json_len as usize, 0);
    file.read_exact(&mut head[12..])?;
    Ok(read_header(&head).and_then(|(header, offset)| {
        let count = header.count()?;
        let body = len - offset as u64;
        if body < 2 * count as u64 {
            return Err(PackError::Truncated);
        }
        if body > 2 * count as u64 {
            return Err(PackError::SizeMismatch { expected: count, found: (body / 2) as usize });
        }
        Ok((head, header, count))
    }))
}

/// Reads and checks only the header of the pack file at `path`.
fn peek_header(path: &Path) -> Result<PackHeader, CommandError> {
    let read_error = |e| io_error("The data pack could not be read", e);
    let mut file = fs::File::open(path).map_err(read_error)?;
    read_head(&mut file).map_err(read_error)?.map(|(_, header, _)| header).map_err(not_a_pack)
}

/// Header, SHA-256 and length of a pack file.
type Scanned = (PackHeader, String, u64);

/// Reads the pack file at `path` once: checks its header and length, hashes every byte and, with
/// `copy_to`, copies the file there. The inner error says why the file is not a usable pack; the
/// outer one is a read or write failure.
fn scan_pack(path: &Path, copy_to: Option<&Path>) -> Result<Result<Scanned, PackError>, CommandError> {
    let read_error = |e| io_error("The data pack could not be read", e);
    let save = |e| io_error("The data pack could not be saved", e);
    let mut file = fs::File::open(path).map_err(read_error)?;
    let (head, header, count) = match read_head(&mut file).map_err(read_error)? {
        Ok(head) => head,
        Err(e) => return Ok(Err(e)),
    };
    let mut copy = copy_to.map(fs::File::create).transpose().map_err(save)?;
    let mut hasher = Sha256::new();
    let mut size = 0u64;
    let mut buf = vec![0u8; READ_CHUNK_BYTES];
    let mut chunk: &[u8] = &head;
    while !chunk.is_empty() {
        hasher.update(chunk);
        size += chunk.len() as u64;
        if let Some(copy) = &mut copy {
            copy.write_all(chunk).map_err(save)?;
        }
        let n = file.read(&mut buf).map_err(read_error)?;
        chunk = &buf[..n];
    }
    // The file changed while it was read.
    if size != head.len() as u64 + 2 * count as u64 {
        return Ok(Err(PackError::Truncated));
    }
    if let Some(copy) = copy {
        copy.sync_all().map_err(save)?;
    }
    Ok(Ok((header, hex(&hasher.finalize()), size)))
}

/// Reads the installed pack `name` in `dir`, hashing every byte and checking it against its install
/// record. The body is streamed straight into the value vector, so memory holds one copy of the pack.
pub fn load_hi_cube(dir: &Path, name: &str) -> Result<HiCube, CommandError> {
    check_name(name)?;
    let record = read_record(dir, name)?;
    let unusable = |e: &dyn std::fmt::Display| CommandError::Message(format!("Data pack \"{name}\" is unusable: {e}"));
    let read_error = |e| io_error(&format!("Data pack \"{name}\" cannot be read"), e);
    let truncated = |e: std::io::Error| {
        if e.kind() == std::io::ErrorKind::UnexpectedEof { unusable(&PackError::Truncated) } else { read_error(e) }
    };
    let mut file = fs::File::open(dir.join(format!("{name}.rtpack"))).map_err(read_error)?;
    let (head, header, count) = read_head(&mut file).map_err(read_error)?.map_err(|e| unusable(&e))?;
    let mut hasher = Sha256::new();
    hasher.update(&head);

    let mut data = value_buffer(name, count)?;
    let mut buf = vec![0u8; READ_CHUNK_BYTES.min(2 * count)];
    while data.len() < count {
        let n = buf.len().min(2 * (count - data.len()));
        file.read_exact(&mut buf[..n]).map_err(truncated)?;
        hasher.update(&buf[..n]);
        data.extend(buf[..n].as_chunks::<2>().0.iter().map(|&c| u16::from_le_bytes(c)));
    }
    if hex(&hasher.finalize()) != record.sha256 {
        return fail(format!("Data pack \"{name}\" does not match its install record; install it again."));
    }
    HiCube::from_parts(header, data).map_err(|e| unusable(&e))
}

/// Room for the `count` values of pack `name`; an allocation that fails is an error, not an abort.
fn value_buffer(name: &str, count: usize) -> Result<Vec<u16>, CommandError> {
    let mut data = Vec::new();
    data.try_reserve_exact(count).map_err(|_| {
        let gb = 2.0 * count as f64 / 1e9;
        CommandError::Message(format!(
            "Not enough memory to load the data pack \"{name}\" ({gb:.1} GB); close other programs or use a smaller pack."
        ))
    })?;
    Ok(data)
}

fn read_record(dir: &Path, name: &str) -> Result<InstalledPack, CommandError> {
    let text = fs::read_to_string(dir.join(format!("{name}.json")))
        .map_err(|_| CommandError::Message(format!("Data pack \"{name}\" is not installed.")))?;
    serde_json::from_str(&text)
        .map_err(|e| CommandError::Message(format!("The install record of \"{name}\" is damaged: {e}")))
}

/// A transfer error, without the signed URL (it carries an access token) and with its causes.
fn download_error(error: reqwest::Error) -> CommandError {
    let error = error.without_url();
    let mut text = format!("The download failed: {error}");
    let mut cause = std::error::Error::source(&error);
    while let Some(c) = cause {
        text += &format!(": {c}");
        cause = c.source();
    }
    CommandError::Message(text)
}

fn http_client() -> Result<reqwest::Client, CommandError> {
    // reqwest is built without a crypto provider (tauri-plugin-updater's setup); install ring as the
    // updater does. It fails only when a provider is installed already.
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(30))
        // A stalled transfer fails instead of hanging; its part stays for the next attempt.
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(download_error)
}

/// Removes a download from [`PacksState`]'s list when it ends, also by an early return or a panic.
struct Registered<'a> {
    downloads: &'a Mutex<HashMap<String, bool>>,
    name: &'a str,
}

impl Drop for Registered<'_> {
    fn drop(&mut self) {
        lock(self.downloads).remove(self.name);
    }
}

impl PacksState {
    pub fn open(dir: impl Into<PathBuf>) -> std::io::Result<Self> {
        let dir = dir.into();
        fs::create_dir_all(&dir)?;
        let state = Self {
            dir,
            write: Mutex::new(()),
            cubes: Mutex::new(HashMap::new()),
            downloads: Mutex::new(HashMap::new()),
        };
        for entry in fs::read_dir(&state.dir)?.flatten() {
            let file = entry.file_name();
            let file = file.to_str().unwrap_or_default();
            if let Some(name) = file.strip_suffix(".rtpack.bak") {
                state.recover(name);
            } else if file.ends_with(".rtpack.partial") {
                let _ = fs::remove_file(entry.path());
            }
        }
        Ok(state)
    }

    /// Takes the write lock if no install or remove holds it. `observe_start` uses this to refuse
    /// a recording while a pack changes; the guard must be held until the recording has started.
    pub fn try_write(&self) -> Option<MutexGuard<'_, ()>> {
        match self.write.try_lock() {
            Ok(guard) => Some(guard),
            Err(std::sync::TryLockError::Poisoned(p)) => Some(p.into_inner()),
            Err(std::sync::TryLockError::WouldBlock) => None,
        }
    }

    /// Settles a backup left by an install that was interrupted mid-swap: when the record still
    /// describes the backup, the new pack never got its record, so the backup is put back.
    fn recover(&self, name: &str) {
        let bak = self.dir.join(format!("{name}.rtpack.bak"));
        if !bak.exists() {
            return;
        }
        let restore = match (read_record(&self.dir, name), scan_pack(&bak, None)) {
            (Ok(record), Ok(Ok((_, sha256, _)))) => sha256 == record.sha256,
            _ => false,
        };
        let _ = if restore { fs::rename(&bak, self.dir.join(format!("{name}.rtpack"))) } else { fs::remove_file(&bak) };
        sync_dir(&self.dir);
    }

    /// Installed packs, by name. A record that is damaged or whose pack file is missing is
    /// skipped and logged, so one bad file never hides the others.
    pub fn list(&self) -> Vec<InstalledPack> {
        let Ok(entries) = fs::read_dir(&self.dir) else { return Vec::new() };
        let mut packs: Vec<InstalledPack> = entries
            .flatten()
            .filter_map(|entry| {
                let path = entry.path();
                if path.extension()? != "json" {
                    return None;
                }
                let name = path.file_stem()?.to_str()?.to_string();
                let record = match read_record(&self.dir, &name) {
                    Ok(record) if record.name == name => record,
                    _ => {
                        eprintln!("Skipping the damaged data pack record {}", path.display());
                        return None;
                    }
                };
                if !self.dir.join(format!("{name}.rtpack")).is_file() {
                    eprintln!("Skipping the record of data pack \"{name}\": its pack file is missing");
                    return None;
                }
                Some(record)
            })
            .collect();
        packs.sort_by(|a, b| a.name.cmp(&b.name));
        packs
    }

    /// Downloads `request.url` into `<name>.rtpack.part` and installs it; `None` when cancelled. A
    /// part left by an earlier attempt is resumed with a range request. A cancelled or interrupted
    /// download keeps its part; a part that is too long or is not the expected pack is deleted.
    /// `recording` is asked before the transfer and again, under the write lock, before the install.
    pub(crate) async fn download(
        &self,
        request: &DownloadRequest,
        on_progress: impl FnMut(DownloadProgress),
        recording: impl Fn() -> bool,
    ) -> Result<Option<InstalledPack>, CommandError> {
        check_name(&request.name)?;
        if recording() {
            return fail(RECORDING_MESSAGE);
        }
        match lock(&self.downloads).entry(request.name.clone()) {
            Entry::Occupied(_) => return fail("This data pack is being downloaded already."),
            Entry::Vacant(slot) => slot.insert(false),
        };
        let _registered = Registered { downloads: &self.downloads, name: &request.name };
        match self.fetch(request, on_progress).await? {
            Some(part) => self.install_file(&part, Some(request), recording).map(Some),
            None => Ok(None),
        }
    }

    /// Asks the download of pack `name` to stop after its current chunk.
    pub(crate) fn cancel_download(&self, name: &str) {
        if let Some(cancelled) = lock(&self.downloads).get_mut(name) {
            *cancelled = true;
        }
    }

    /// The transfer of [`Self::download`]; returns the complete part file, or `None` when cancelled.
    async fn fetch(
        &self,
        request: &DownloadRequest,
        mut on_progress: impl FnMut(DownloadProgress),
    ) -> Result<Option<PathBuf>, CommandError> {
        let part = self.dir.join(format!("{}.rtpack.part", request.name));
        let total = request.size_bytes;
        let save = |e| io_error("The download could not be saved", e);
        let too_long = || {
            let _ = fs::remove_file(&part);
            fail("The download is longer than the data pack and has been deleted; try again.")
        };
        let mut received = fs::metadata(&part).map_or(0, |m| m.len());
        if received > total {
            return too_long();
        }
        if received < total {
            let mut get = http_client()?.get(&request.url);
            if received > 0 {
                get = get.header(reqwest::header::RANGE, format!("bytes={received}-"));
            }
            let response = get.send().await.map_err(download_error)?;
            if response.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
                // The part does not fit the file on the server, so it can never be resumed.
                let _ = fs::remove_file(&part);
            }
            let mut response = response.error_for_status().map_err(download_error)?;
            // A server that ignores the range sends the whole file.
            let resume = response.status() == reqwest::StatusCode::PARTIAL_CONTENT;
            if !resume {
                received = 0;
            }
            // Truncated by the open options, not `set_len`: Windows opens append handles without the
            // write-data access `set_len` needs (the Test workflow runs these tests on Windows).
            let mut file = fs::OpenOptions::new()
                .create(true)
                .write(true)
                .append(resume)
                .truncate(!resume)
                .open(&part)
                .map_err(save)?;
            on_progress(DownloadProgress { received, total });
            let mut reported = received;
            while let Some(chunk) = response.chunk().await.map_err(download_error)? {
                if lock(&self.downloads).get(&request.name) == Some(&true) {
                    return Ok(None);
                }
                file.write_all(&chunk).map_err(save)?;
                received += chunk.len() as u64;
                if received > total {
                    drop(file);
                    return too_long();
                }
                if received - reported >= PROGRESS_STEP_BYTES {
                    on_progress(DownloadProgress { received, total });
                    reported = received;
                }
            }
            file.sync_all().map_err(save)?;
            if received < total {
                return fail("The download stopped early; try again to continue it.");
            }
        }
        on_progress(DownloadProgress { received, total });
        Ok(Some(part))
    }

    /// Verifies the pack file `source` and installs it. With `expected` (the server's row) `source` is
    /// a finished download: it must match the row, is moved into place and is deleted when it is not
    /// that pack; after a read or write failure it stays for the next attempt. Without `expected`
    /// `source` is a file the user chose: name and version come from its header and it is copied,
    /// never changed. `recording` is asked while the write lock is held, and recordings
    /// cannot start while that lock is held.
    pub(crate) fn install_file(
        &self,
        source: &Path,
        expected: Option<&DownloadRequest>,
        recording: impl Fn() -> bool,
    ) -> Result<InstalledPack, CommandError> {
        let name = match expected {
            Some(request) => request.name.clone(),
            None => peek_header(source)?.name,
        };
        check_name(&name)?;
        let _guard = lock(&self.write);
        if recording() {
            return fail(RECORDING_MESSAGE);
        }
        self.recover(&name);
        let partial = self.dir.join(format!("{name}.rtpack.partial"));
        let temp = self.dir.join(format!("{name}.json.tmp"));
        let result = self.install_locked(source, expected, &name, &partial, &temp);
        // Leftovers (also from an earlier crash) are never useful.
        let _ = fs::remove_file(&partial);
        let _ = fs::remove_file(&temp);
        result
    }

    fn install_locked(
        &self,
        source: &Path,
        expected: Option<&DownloadRequest>,
        name: &str,
        partial: &Path,
        temp: &Path,
    ) -> Result<InstalledPack, CommandError> {
        let staged = if expected.is_some() { source } else { partial };
        // A download that is not the expected pack would fail the same way again, so it goes.
        let rejected = |message: String| -> Result<InstalledPack, CommandError> {
            if expected.is_some() {
                let _ = fs::remove_file(source);
            }
            fail(message)
        };
        let (header, sha256, size_bytes) = match scan_pack(source, expected.is_none().then_some(partial))? {
            Ok(scanned) => scanned,
            Err(e) => return rejected(format!("Not a valid data pack: {e}")),
        };
        if let Some(request) = expected
            && (size_bytes != request.size_bytes || !sha256.eq_ignore_ascii_case(&request.sha256))
        {
            return rejected("The data pack is damaged or incomplete: its checksum does not match.".into());
        }
        let version = expected.map_or(header.version, |request| request.version);
        if header.name != name || header.version != version {
            return rejected(format!(
                "The file is \"{}\" version {}, not \"{name}\" version {version}.",
                header.name, header.version
            ));
        }
        let record = InstalledPack {
            name: header.name.clone(),
            version: header.version,
            kind: header.kind.clone(),
            sha256,
            size_bytes,
            installed_at: OffsetDateTime::now_utc().format(&Rfc3339).expect("RFC 3339 formatting"),
            header,
        };
        let save = |e| io_error("The data pack could not be saved", e);
        let pack = self.dir.join(format!("{name}.rtpack"));
        let bak = self.dir.join(format!("{name}.rtpack.bak"));
        let json = serde_json::to_vec_pretty(&record).expect("a record serializes");
        // The old pack moves aside, so any failure below can put it back with its record.
        let had_old = pack.exists();
        if had_old {
            fs::rename(&pack, &bak).map_err(save)?;
        }
        let swapped = fs::rename(staged, &pack)
            .and_then(|_| write_synced(temp, &json))
            .and_then(|_| fs::rename(temp, self.dir.join(format!("{name}.json"))));
        if let Err(error) = swapped {
            // The new file goes back where it came from: a download's part stays for the next attempt.
            let _ = fs::rename(&pack, staged);
            if had_old {
                let _ = fs::rename(&bak, &pack);
            }
            sync_dir(&self.dir);
            return Err(save(error));
        }
        let _ = fs::remove_file(&bak);
        sync_dir(&self.dir);
        lock(&self.cubes).remove(name);
        Ok(record)
    }

    fn remove(&self, name: &str, recording: impl Fn() -> bool) -> Result<(), CommandError> {
        check_name(name)?;
        let _guard = lock(&self.write);
        if recording() {
            return fail(RECORDING_MESSAGE);
        }
        // The record goes first: without it the pack no longer counts as installed.
        for file in [
            format!("{name}.json"),
            format!("{name}.rtpack"),
            format!("{name}.rtpack.partial"),
            format!("{name}.rtpack.bak"),
            format!("{name}.rtpack.part"),
        ] {
            match fs::remove_file(self.dir.join(file)) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(io_error("The data pack could not be removed", e)),
            }
        }
        lock(&self.cubes).remove(name);
        Ok(())
    }

    /// The install record of pack `name`.
    pub(crate) fn record(&self, name: &str) -> Result<InstalledPack, CommandError> {
        check_name(name)?;
        read_record(&self.dir, name)
    }

    /// The installed HI cube `name`, parsed once per installed version (for the sky model).
    pub fn load_hi_cube(&self, name: &str) -> Result<Arc<HiCube>, CommandError> {
        self.load_hi_cube_with_sha(name).map(|(cube, _)| cube)
    }

    /// [`Self::load_hi_cube`] and the SHA-256 of the pack file it was parsed from.
    pub fn load_hi_cube_with_sha(&self, name: &str) -> Result<(Arc<HiCube>, String), CommandError> {
        check_name(name)?;
        let record = read_record(&self.dir, name)?;
        if let Some((sha, cube)) = lock(&self.cubes).get(name)
            && *sha == record.sha256
        {
            return Ok((cube.clone(), record.sha256));
        }
        let cube = Arc::new(load_hi_cube(&self.dir, name)?);
        lock(&self.cubes).insert(name.to_string(), (record.sha256.clone(), cube.clone()));
        Ok((cube, record.sha256))
    }
}

/// Installs `bytes` as if they had been downloaded for `request`.
#[cfg(test)]
impl PacksState {
    pub(crate) fn install(
        &self,
        request: &DownloadRequest,
        bytes: &[u8],
        recording: impl Fn() -> bool,
    ) -> Result<InstalledPack, CommandError> {
        let source = self.dir.with_file_name("downloaded.rtpack");
        fs::write(&source, bytes).unwrap();
        self.install_file(&source, Some(request), recording)
    }
}

#[tauri::command]
pub fn packs_list(state: State<'_, PacksState>) -> Vec<InstalledPack> {
    state.list()
}

/// Downloads and installs a pack, resuming an interrupted download; `None` when it was cancelled. See
/// [`PacksState::download`]. Progress goes to `on_progress` once the server answers, at least every
/// MiB and at the end.
#[tauri::command]
pub async fn packs_download(
    state: State<'_, PacksState>,
    observe: State<'_, ObserveState>,
    request: DownloadRequest,
    on_progress: Channel<DownloadProgress>,
) -> Result<Option<InstalledPack>, CommandError> {
    let report = |progress| {
        let _ = on_progress.send(progress);
    };
    state.download(&request, report, || observe.is_recording()).await
}

/// Stops the download of pack `name`; its part stays for the next attempt.
#[tauri::command]
pub fn packs_download_cancel(state: State<'_, PacksState>, name: String) {
    state.cancel_download(&name);
}

/// Installs the pack file `path`, or one chosen in a file dialog when `path` is `None`. Returns
/// `None` when the dialog is cancelled.
#[tauri::command]
pub async fn packs_install_file<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PacksState>,
    observe: State<'_, ObserveState>,
    path: Option<String>,
) -> Result<Option<InstalledPack>, CommandError> {
    let path = match path {
        Some(path) => PathBuf::from(path),
        None => match app.dialog().file().add_filter("Data pack", &["rtpack"]).blocking_pick_file() {
            Some(file) => {
                file.into_path().map_err(|e| CommandError::Message(format!("This file cannot be used: {e}")))?
            }
            None => return Ok(None),
        },
    };
    state.install_file(&path, None, || observe.is_recording()).map(Some)
}

#[tauri::command(async)]
pub fn packs_remove(
    state: State<'_, PacksState>,
    observe: State<'_, ObserveState>,
    name: String,
) -> Result<(), CommandError> {
    state.remove(&name, || observe.is_recording())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rt_core::pack::{PackGrid, PackResolution, PackSource, PackVelocity, write_pack};

    fn header(name: &str, version: u32) -> PackHeader {
        PackHeader {
            name: name.into(),
            version,
            kind: "hi-cube".into(),
            created_at: "2026-12-08T00:00:00Z".into(),
            source: PackSource {
                name: "test".into(),
                url: String::new(),
                doi: String::new(),
                md5: String::new(),
                license: String::new(),
                attribution: String::new(),
            },
            grid: PackGrid {
                frame: "galactic".into(),
                l0_deg: 0.0,
                dl_deg: 120.0,
                nl: 3,
                b0_deg: -4.0,
                db_deg: 4.0,
                nb: 2,
            },
            velocity: PackVelocity {
                v0_kms: -10.0,
                dv_kms: 5.0,
                nv: 4,
                frame: "LSRK".into(),
                convention: "radio".into(),
            },
            unit: "K".into(),
            dtype: "float16".into(),
            resolution: PackResolution {
                fwhm_deg: 10.0,
                source_beam_fwhm_deg: 1.5,
                kernel_fwhm_deg: 9.9,
                velocity_bin: 2,
            },
        }
    }

    fn pack(name: &str, version: u32) -> (Vec<u8>, DownloadRequest) {
        let bytes = write_pack(&header(name, version), &[1.0; 24]).unwrap();
        let request = download_request(&bytes, name, version, "");
        (bytes, request)
    }

    fn state() -> (tempfile::TempDir, PacksState) {
        let dir = tempfile::tempdir().unwrap();
        let state = PacksState::open(dir.path().join("packs")).unwrap();
        (dir, state)
    }

    fn message(error: CommandError) -> String {
        match error {
            CommandError::Message(m) => m,
            CommandError::Fields(_) => panic!("unexpected field errors"),
        }
    }

    fn files(state: &PacksState) -> Vec<String> {
        let mut names: Vec<String> =
            fs::read_dir(&state.dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }

    #[test]
    fn installs_a_pack_and_lists_it() {
        let (_dir, state) = state();
        let (bytes, request) = pack("hi4pi-sky", 1);
        let record = state.install(&request, &bytes, || false).unwrap();
        assert_eq!((record.name.as_str(), record.version, record.kind.as_str()), ("hi4pi-sky", 1, "hi-cube"));
        assert_eq!(record.sha256, request.sha256);
        assert_eq!(record.size_bytes, bytes.len() as u64);
        assert!(record.installed_at.ends_with('Z'));
        assert_eq!(files(&state), ["hi4pi-sky.json", "hi4pi-sky.rtpack"]);
        assert_eq!(state.list(), vec![record]);
    }

    #[test]
    fn reinstall_with_a_higher_version_replaces_the_pack() {
        let (_dir, state) = state();
        let (b1, r1) = pack("hi4pi-sky", 1);
        state.install(&r1, &b1, || false).unwrap();
        let first = state.load_hi_cube("hi4pi-sky").unwrap();
        let (b2, r2) = pack("hi4pi-sky", 2);
        state.install(&r2, &b2, || false).unwrap();
        let list = state.list();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].version, 2);
        assert_eq!(state.load_hi_cube("hi4pi-sky").unwrap().header.version, 2);
        assert_eq!(first.header.version, 1);
    }

    #[test]
    fn checksum_mismatch_keeps_the_old_pack_and_removes_the_partial() {
        let (_dir, state) = state();
        let (b1, r1) = pack("hi4pi-sky", 1);
        let old = state.install(&r1, &b1, || false).unwrap();
        fs::write(state.dir.join("hi4pi-sky.rtpack.partial"), b"stale").unwrap();
        let (b2, mut r2) = pack("hi4pi-sky", 2);
        r2.sha256 = "0".repeat(64);
        let error = message(state.install(&r2, &b2, || false).unwrap_err());
        assert!(error.contains("checksum"), "{error}");
        assert_eq!(files(&state), ["hi4pi-sky.json", "hi4pi-sky.rtpack"]);
        assert_eq!(state.list(), vec![old]);
        assert_eq!(fs::read(state.dir.join("hi4pi-sky.rtpack")).unwrap(), b1);
    }

    #[test]
    fn a_truncated_file_with_a_matching_checksum_is_refused() {
        let (_dir, state) = state();
        let (bytes, _) = pack("hi4pi-sky", 1);
        let cut = &bytes[..bytes.len() - 2];
        let request = download_request(cut, "hi4pi-sky", 1, "");
        assert!(message(state.install(&request, cut, || false).unwrap_err()).contains("Not a valid data pack"));
        assert!(files(&state).is_empty());
    }

    #[test]
    fn header_name_and_version_must_match_the_request() {
        let (_dir, state) = state();
        let (bytes, request) = pack("hi4pi-sky", 1);
        let wrong_version = DownloadRequest { version: 2, ..request.clone() };
        assert!(message(state.install(&wrong_version, &bytes, || false).unwrap_err()).contains("version 1"));
        let wrong_name = DownloadRequest { name: "other".into(), ..request.clone() };
        assert!(message(state.install(&wrong_name, &bytes, || false).unwrap_err()).contains("\"hi4pi-sky\""));
        assert!(files(&state).is_empty());
    }

    #[test]
    fn bad_names_are_refused() {
        let (_dir, state) = state();
        let (bytes, request) = pack("hi4pi-sky", 1);
        for name in ["", "../evil", "a/b", "Upper", "-lead", "a.b", &"a".repeat(65)] {
            let r = DownloadRequest { name: name.into(), ..request.clone() };
            assert!(message(state.install(&r, &bytes, || false).unwrap_err()).contains("invalid"), "{name}");
            assert!(state.remove(name, || false).is_err(), "{name}");
            assert!(state.load_hi_cube(name).is_err(), "{name}");
        }
        assert!(files(&state).is_empty());
    }

    #[test]
    fn install_and_remove_are_refused_while_recording() {
        let (_dir, state) = state();
        let (bytes, request) = pack("hi4pi-sky", 1);
        assert!(message(state.install(&request, &bytes, || true).unwrap_err()).contains("recording"));
        assert!(files(&state).is_empty());
        state.install(&request, &bytes, || false).unwrap();
        assert!(message(state.remove("hi4pi-sky", || true).unwrap_err()).contains("recording"));
        assert_eq!(state.list().len(), 1);
    }

    #[test]
    fn remove_deletes_the_pack_and_its_record() {
        let (_dir, state) = state();
        let (bytes, request) = pack("hi4pi-sky", 1);
        state.install(&request, &bytes, || false).unwrap();
        state.load_hi_cube("hi4pi-sky").unwrap();
        state.remove("hi4pi-sky", || false).unwrap();
        assert!(files(&state).is_empty());
        assert!(state.list().is_empty());
        assert!(state.load_hi_cube("hi4pi-sky").is_err());
        state.remove("hi4pi-sky", || false).unwrap(); // already gone: not an error
    }

    #[test]
    fn list_skips_damaged_records_and_records_without_a_pack() {
        let (_dir, state) = state();
        let (bytes, request) = pack("hi4pi-sky", 1);
        state.install(&request, &bytes, || false).unwrap();
        fs::write(state.dir.join("broken.json"), b"{not json").unwrap();
        let (b2, r2) = pack("gone", 1);
        state.install(&r2, &b2, || false).unwrap();
        fs::remove_file(state.dir.join("gone.rtpack")).unwrap();
        let names: Vec<String> = state.list().into_iter().map(|p| p.name).collect();
        assert_eq!(names, ["hi4pi-sky"]);
    }

    #[test]
    fn the_cube_is_cached_until_the_pack_changes() {
        let (_dir, state) = state();
        let (bytes, request) = pack("hi4pi-sky", 1);
        state.install(&request, &bytes, || false).unwrap();
        let a = state.load_hi_cube("hi4pi-sky").unwrap();
        assert!(Arc::ptr_eq(&a, &state.load_hi_cube("hi4pi-sky").unwrap()));
        let (b2, r2) = pack("hi4pi-sky", 2);
        state.install(&r2, &b2, || false).unwrap();
        assert!(!Arc::ptr_eq(&a, &state.load_hi_cube("hi4pi-sky").unwrap()));
    }

    #[test]
    fn load_refuses_a_pack_that_differs_from_its_record() {
        let (_dir, state) = state();
        let (bytes, request) = pack("hi4pi-sky", 1);
        state.install(&request, &bytes, || false).unwrap();
        let (other, _) = pack("hi4pi-sky", 2);
        fs::write(state.dir.join("hi4pi-sky.rtpack"), other).unwrap();
        assert!(message(load_hi_cube(&state.dir, "hi4pi-sky").unwrap_err()).contains("install record"));
    }

    fn install_for_load(state: &PacksState) -> Vec<u8> {
        let (bytes, request) = pack("hi4pi-sky", 1);
        state.install(&request, &bytes, || false).unwrap();
        bytes
    }

    #[test]
    fn streamed_load_equals_parse() {
        let (_dir, state) = state();
        let bytes = install_for_load(&state);
        assert_eq!(load_hi_cube(&state.dir, "hi4pi-sky").unwrap(), HiCube::parse(&bytes).unwrap());
    }

    #[test]
    fn load_refuses_a_flipped_last_byte() {
        let (_dir, state) = state();
        let mut bytes = install_for_load(&state);
        *bytes.last_mut().unwrap() ^= 1;
        fs::write(state.dir.join("hi4pi-sky.rtpack"), bytes).unwrap();
        assert!(message(load_hi_cube(&state.dir, "hi4pi-sky").unwrap_err()).contains("install record"));
    }

    #[test]
    fn load_refuses_a_file_one_byte_short_or_long() {
        let (_dir, state) = state();
        let mut bytes = install_for_load(&state);
        bytes.pop();
        fs::write(state.dir.join("hi4pi-sky.rtpack"), &bytes).unwrap();
        assert!(message(load_hi_cube(&state.dir, "hi4pi-sky").unwrap_err()).contains("truncated"));
        bytes.extend([0, 0]);
        fs::write(state.dir.join("hi4pi-sky.rtpack"), &bytes).unwrap();
        assert!(message(load_hi_cube(&state.dir, "hi4pi-sky").unwrap_err()).contains("size"));
    }

    #[test]
    fn a_pack_too_large_for_memory_is_an_error_not_an_abort() {
        let error = message(value_buffer("hi4pi-sky-full", usize::MAX).unwrap_err());
        assert!(error.starts_with("Not enough memory to load the data pack \"hi4pi-sky-full\""), "{error}");
        assert_eq!(value_buffer("hi4pi-sky", 3).unwrap().capacity(), 3);
    }

    #[test]
    fn the_committed_test_pack_installs() {
        let (_dir, state) = state();
        let bytes = include_bytes!("../../crates/rt-core/tests/fixtures/hi4pi-test.rtpack");
        let request = download_request(bytes, "hi4pi-sky-test", 1, "");
        let record = state.install(&request, bytes, || false).unwrap();
        assert_eq!(record.header.grid.nl, 90);
    }

    #[test]
    fn a_failed_record_write_leaves_the_old_pack_and_record_intact() {
        let (_dir, state) = state();
        let (b1, r1) = pack("hi4pi-sky", 1);
        let old = state.install(&r1, &b1, || false).unwrap();
        let record_text = fs::read(state.dir.join("hi4pi-sky.json")).unwrap();
        // A directory in the way makes the record write fail after the pack has been swapped.
        fs::create_dir(state.dir.join("hi4pi-sky.json.tmp")).unwrap();
        let (b2, r2) = pack("hi4pi-sky", 2);
        assert!(message(state.install(&r2, &b2, || false).unwrap_err()).contains("could not be saved"));
        fs::remove_dir(state.dir.join("hi4pi-sky.json.tmp")).unwrap();
        assert_eq!(files(&state), ["hi4pi-sky.json", "hi4pi-sky.rtpack"]);
        assert_eq!(fs::read(state.dir.join("hi4pi-sky.json")).unwrap(), record_text);
        assert_eq!(state.list(), vec![old]);
        assert_eq!(state.load_hi_cube("hi4pi-sky").unwrap().header.version, 1);
    }

    #[test]
    fn a_failed_first_install_leaves_nothing() {
        let (_dir, state) = state();
        fs::create_dir(state.dir.join("hi4pi-sky.json.tmp")).unwrap();
        let (bytes, request) = pack("hi4pi-sky", 1);
        assert!(state.install(&request, &bytes, || false).is_err());
        fs::remove_dir(state.dir.join("hi4pi-sky.json.tmp")).unwrap();
        assert!(files(&state).is_empty());
    }

    #[test]
    fn startup_restores_a_backup_left_by_an_interrupted_swap() {
        let (_dir, state) = state();
        let (b1, r1) = pack("hi4pi-sky", 1);
        state.install(&r1, &b1, || false).unwrap();
        // Crash after the new pack went in and before its record: the backup matches the record.
        let (b2, _) = pack("hi4pi-sky", 2);
        fs::rename(state.dir.join("hi4pi-sky.rtpack"), state.dir.join("hi4pi-sky.rtpack.bak")).unwrap();
        fs::write(state.dir.join("hi4pi-sky.rtpack"), b2).unwrap();
        let reopened = PacksState::open(&state.dir).unwrap();
        assert_eq!(files(&reopened), ["hi4pi-sky.json", "hi4pi-sky.rtpack"]);
        assert_eq!(reopened.load_hi_cube("hi4pi-sky").unwrap().header.version, 1);
        // A backup that no longer matches the record (crash after the record) is dropped.
        fs::write(reopened.dir.join("hi4pi-sky.rtpack.bak"), b"old").unwrap();
        let reopened = PacksState::open(&reopened.dir).unwrap();
        assert_eq!(files(&reopened), ["hi4pi-sky.json", "hi4pi-sky.rtpack"]);
    }

    #[test]
    fn stale_partial_files_are_removed_on_open_and_on_remove() {
        let (_dir, state) = state();
        let (bytes, request) = pack("hi4pi-sky", 1);
        state.install(&request, &bytes, || false).unwrap();
        fs::write(state.dir.join("other.rtpack.partial"), b"junk").unwrap();
        // A download's part survives a restart, so the next attempt can resume it.
        fs::write(state.dir.join("hi4pi-sky.rtpack.part"), b"half").unwrap();
        let reopened = PacksState::open(&state.dir).unwrap();
        assert_eq!(files(&reopened), ["hi4pi-sky.json", "hi4pi-sky.rtpack", "hi4pi-sky.rtpack.part"]);
        fs::write(reopened.dir.join("hi4pi-sky.rtpack.partial"), b"junk").unwrap();
        fs::write(reopened.dir.join("hi4pi-sky.rtpack.bak"), b"junk").unwrap();
        reopened.remove("hi4pi-sky", || false).unwrap();
        assert!(files(&reopened).is_empty());
    }

    #[test]
    fn a_stale_record_temp_is_removed_by_the_next_install() {
        let (_dir, state) = state();
        fs::write(state.dir.join("hi4pi-sky.json.tmp"), b"junk").unwrap();
        let (bytes, request) = pack("hi4pi-sky", 1);
        state.install(&request, &bytes, || false).unwrap();
        assert_eq!(files(&state), ["hi4pi-sky.json", "hi4pi-sky.rtpack"]);
    }

    #[test]
    fn recording_is_checked_under_the_write_lock() {
        let (_dir, state) = state();
        let (bytes, request) = pack("hi4pi-sky", 1);
        let held = state.try_write().expect("lock is free");
        assert!(state.try_write().is_none());
        drop(held);
        // The check runs while the lock is held, so a recording cannot start in between.
        let held_during_install = std::cell::Cell::new(false);
        state
            .install(&request, &bytes, || {
                held_during_install.set(state.try_write().is_none());
                false
            })
            .unwrap();
        assert!(held_during_install.get());
        held_during_install.set(false);
        state
            .remove("hi4pi-sky", || {
                held_during_install.set(state.try_write().is_none());
                false
            })
            .unwrap();
        assert!(held_during_install.get());
    }

    /// Serves `body` over HTTP on a local port, one connection at a time. A `Range: bytes=<n>-`
    /// request gets the rest of the body with 206 when `ranges` is set; otherwise the whole body comes
    /// with 200. Returns the URL and the Range header of every request.
    fn serve(body: Vec<u8>, ranges: bool) -> (String, Arc<Mutex<Vec<Option<String>>>>) {
        use std::io::BufRead;
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/pack.rtpack", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let mut range = None;
                for line in std::io::BufReader::new(stream.try_clone().unwrap()).lines() {
                    let line = line.unwrap();
                    if line.is_empty() {
                        break;
                    }
                    if let Some(value) = line.to_ascii_lowercase().strip_prefix("range: ") {
                        range = Some(value.to_string());
                    }
                }
                lock(&log).push(range.clone());
                let start = range
                    .filter(|_| ranges)
                    .and_then(|r| r.strip_prefix("bytes=")?.strip_suffix('-')?.parse::<usize>().ok());
                let from = start.unwrap_or(0);
                let status = if start.is_some() { "206 Partial Content" } else { "200 OK" };
                let mut head =
                    format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n", body.len() - from);
                if start.is_some() {
                    head += &format!("Content-Range: bytes {from}-{}/{}\r\n", body.len() - 1, body.len());
                }
                // The client may hang up early (a cancelled download).
                let _ =
                    stream.write_all(format!("{head}\r\n").as_bytes()).and_then(|()| stream.write_all(&body[from..]));
            }
        });
        (url, seen)
    }

    fn download_request(bytes: &[u8], name: &str, version: u32, url: &str) -> DownloadRequest {
        DownloadRequest {
            name: name.into(),
            version,
            sha256: sha256_hex(bytes),
            size_bytes: bytes.len() as u64,
            url: url.into(),
        }
    }

    /// A pack of about 2.4 MB, so that a download reports progress more than once.
    fn big_pack() -> Vec<u8> {
        let mut h = header("hi4pi-sky", 1);
        h.velocity.nv = 200_000;
        write_pack(&h, &vec![1.0; 3 * 2 * 200_000]).unwrap()
    }

    fn download(state: &PacksState, request: &DownloadRequest) -> Result<InstalledPack, CommandError> {
        tauri::async_runtime::block_on(state.download(request, |_| {}, || false)).map(|p| p.expect("not cancelled"))
    }

    fn part(state: &PacksState) -> PathBuf {
        state.dir.join("hi4pi-sky.rtpack.part")
    }

    #[test]
    fn downloads_and_installs_a_pack() {
        let (_dir, state) = state();
        let bytes = big_pack();
        let (url, seen) = serve(bytes.clone(), true);
        let request = download_request(&bytes, "hi4pi-sky", 1, &url);
        let mut progress = Vec::new();
        let record =
            tauri::async_runtime::block_on(state.download(&request, |p| progress.push(p), || false)).unwrap().unwrap();
        assert_eq!((record.sha256.as_str(), record.size_bytes), (request.sha256.as_str(), request.size_bytes));
        assert_eq!(files(&state), ["hi4pi-sky.json", "hi4pi-sky.rtpack"]);
        assert_eq!(fs::read(state.dir.join("hi4pi-sky.rtpack")).unwrap(), bytes);
        assert_eq!(*lock(&seen), [None]);
        // At least every MiB and at the end.
        let total = bytes.len() as u64;
        assert!(progress.len() >= 2, "{progress:?}");
        // Right after the response headers, so the page shows a percentage at once.
        assert_eq!(progress[0], DownloadProgress { received: 0, total });
        assert!(progress.iter().all(|p| p.total == total && p.received <= total));
        assert_eq!(progress.last(), Some(&DownloadProgress { received: total, total }));
    }

    #[test]
    fn resumes_from_a_partial_file() {
        let (_dir, state) = state();
        let (bytes, _) = pack("hi4pi-sky", 1);
        let half = bytes.len() / 2;
        fs::write(part(&state), &bytes[..half]).unwrap();
        let (url, seen) = serve(bytes.clone(), true);
        let request = download_request(&bytes, "hi4pi-sky", 1, &url);
        let mut progress = Vec::new();
        tauri::async_runtime::block_on(state.download(&request, |p| progress.push(p), || false)).unwrap();
        assert_eq!(*lock(&seen), [Some(format!("bytes={half}-"))]);
        assert_eq!(progress[0], DownloadProgress { received: half as u64, total: bytes.len() as u64 });
        assert_eq!(fs::read(state.dir.join("hi4pi-sky.rtpack")).unwrap(), bytes);
        assert_eq!(files(&state), ["hi4pi-sky.json", "hi4pi-sky.rtpack"]);
    }

    #[test]
    fn restarts_when_the_server_ignores_range() {
        let (_dir, state) = state();
        let (bytes, _) = pack("hi4pi-sky", 1);
        let half = bytes.len() / 2;
        fs::write(part(&state), &bytes[..half]).unwrap();
        let (url, seen) = serve(bytes.clone(), false);
        download(&state, &download_request(&bytes, "hi4pi-sky", 1, &url)).unwrap();
        assert_eq!(*lock(&seen), [Some(format!("bytes={half}-"))]);
        assert_eq!(fs::read(state.dir.join("hi4pi-sky.rtpack")).unwrap(), bytes);
    }

    #[test]
    fn deletes_the_part_on_sha_mismatch_and_keeps_the_old_pack() {
        let (_dir, state) = state();
        let (b1, _) = pack("hi4pi-sky", 1);
        let (url, _) = serve(b1.clone(), true);
        let old = download(&state, &download_request(&b1, "hi4pi-sky", 1, &url)).unwrap();
        let (b2, _) = pack("hi4pi-sky", 2);
        let (url, _) = serve(b2.clone(), true);
        let mut request = download_request(&b2, "hi4pi-sky", 2, &url);
        request.sha256 = "0".repeat(64);
        assert!(message(download(&state, &request).unwrap_err()).contains("checksum"));
        assert_eq!(files(&state), ["hi4pi-sky.json", "hi4pi-sky.rtpack"]);
        assert_eq!(fs::read(state.dir.join("hi4pi-sky.rtpack")).unwrap(), b1);
        assert_eq!(state.list(), vec![old.clone()]);
        // A part longer than the pack cannot be resumed either.
        fs::write(part(&state), vec![0; b2.len() + 1]).unwrap();
        assert!(
            message(download(&state, &download_request(&b2, "hi4pi-sky", 2, &url)).unwrap_err()).contains("longer")
        );
        assert_eq!(state.list(), vec![old]);
        assert_eq!(files(&state), ["hi4pi-sky.json", "hi4pi-sky.rtpack"]);
    }

    #[test]
    fn cancel_keeps_the_part() {
        let (_dir, state) = state();
        let bytes = big_pack();
        let (url, seen) = serve(bytes.clone(), true);
        let request = download_request(&bytes, "hi4pi-sky", 1, &url);
        // Cancelled once some bytes are on disk.
        let cancel = |p: DownloadProgress| {
            if p.received > 0 {
                state.cancel_download("hi4pi-sky");
            }
        };
        assert_eq!(tauri::async_runtime::block_on(state.download(&request, cancel, || false)).unwrap(), None);
        let kept = fs::metadata(part(&state)).unwrap().len();
        assert!(kept > 0 && kept < bytes.len() as u64, "{kept}");
        assert_eq!(files(&state), ["hi4pi-sky.rtpack.part"]);
        // The next attempt is not cancelled and continues from the part.
        download(&state, &request).unwrap();
        assert_eq!(lock(&seen)[1], Some(format!("bytes={kept}-")));
        assert_eq!(fs::read(state.dir.join("hi4pi-sky.rtpack")).unwrap(), bytes);
    }

    #[test]
    fn keeps_a_finished_part_when_the_install_fails_for_another_reason() {
        let (_dir, state) = state();
        let (bytes, _) = pack("hi4pi-sky", 1);
        let (url, seen) = serve(bytes.clone(), true);
        let request = download_request(&bytes, "hi4pi-sky", 1, &url);
        // A directory in the way makes the record write fail after the file passed its checks.
        fs::create_dir(state.dir.join("hi4pi-sky.json.tmp")).unwrap();
        assert!(message(download(&state, &request).unwrap_err()).contains("could not be saved"));
        fs::remove_dir(state.dir.join("hi4pi-sky.json.tmp")).unwrap();
        assert_eq!(fs::read(part(&state)).unwrap(), bytes);
        // The next attempt installs the part without fetching it again.
        download(&state, &request).unwrap();
        assert_eq!(lock(&seen).len(), 1);
        assert_eq!(files(&state), ["hi4pi-sky.json", "hi4pi-sky.rtpack"]);
    }

    #[test]
    fn a_download_that_panics_is_not_left_registered() {
        let (_dir, state) = state();
        let (bytes, _) = pack("hi4pi-sky", 1);
        let (url, _) = serve(bytes.clone(), true);
        let request = download_request(&bytes, "hi4pi-sky", 1, &url);
        let run = || tauri::async_runtime::block_on(state.download(&request, |_| panic!("progress"), || false));
        assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(run)).is_err());
        assert!(lock(&state.downloads).is_empty());
        download(&state, &request).unwrap();
    }

    #[test]
    fn refuses_while_recording() {
        let (_dir, state) = state();
        let (bytes, _) = pack("hi4pi-sky", 1);
        let (url, seen) = serve(bytes.clone(), true);
        let request = download_request(&bytes, "hi4pi-sky", 1, &url);
        let error = tauri::async_runtime::block_on(state.download(&request, |_| {}, || true)).unwrap_err();
        assert!(message(error).contains("recording"));
        assert!(lock(&seen).is_empty());
        assert!(files(&state).is_empty());
        // A recording that starts during the download stops the install; the downloaded part stays.
        let calls = std::cell::Cell::new(0);
        let recording = || {
            calls.set(calls.get() + 1);
            calls.get() > 1
        };
        let error = tauri::async_runtime::block_on(state.download(&request, |_| {}, recording)).unwrap_err();
        assert!(message(error).contains("recording"));
        assert_eq!(fs::read(part(&state)).unwrap(), bytes);
        let source = state.dir.with_file_name("hi4pi-sky.rtpack");
        fs::write(&source, &bytes).unwrap();
        assert!(message(state.install_file(&source, None, || true).unwrap_err()).contains("recording"));
        assert_eq!(files(&state), ["hi4pi-sky.rtpack.part"]);
    }

    #[test]
    fn installs_from_a_file_path() {
        let (_dir, state) = state();
        let bytes = include_bytes!("../../crates/rt-core/tests/fixtures/hi4pi-test.rtpack");
        let source = state.dir.with_file_name("chosen.rtpack");
        fs::write(&source, bytes).unwrap();
        let record = state.install_file(&source, None, || false).unwrap();
        assert_eq!((record.name.as_str(), record.version), ("hi4pi-sky-test", 1));
        assert_eq!((record.sha256, record.size_bytes), (sha256_hex(bytes), bytes.len() as u64));
        assert_eq!(files(&state), ["hi4pi-sky-test.json", "hi4pi-sky-test.rtpack"]);
        assert_eq!(fs::read(&source).unwrap(), bytes, "the chosen file is copied, not moved");
        assert_eq!(state.list().len(), 1);
        // A file that is not a pack is refused and leaves nothing behind.
        fs::write(&source, b"%PDF-1.7 not a pack at all").unwrap();
        assert!(message(state.install_file(&source, None, || false).unwrap_err()).contains("not a data pack"));
        assert!(message(state.install_file(&state.dir.join("missing"), None, || false).unwrap_err()).contains("read"));
        assert_eq!(files(&state), ["hi4pi-sky-test.json", "hi4pi-sky-test.rtpack"]);
    }

    #[test]
    fn the_record_serializes_as_the_shared_fixture() {
        let record = InstalledPack {
            name: "hi4pi-sky".into(),
            version: 1,
            kind: "hi-cube".into(),
            sha256: "ab".repeat(32),
            size_bytes: 1234,
            installed_at: "2026-12-08T12:00:00Z".into(),
            header: header("hi4pi-sky", 1),
        };
        let json = serde_json::to_value(&record).unwrap();
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/installed-pack.json");
        if std::env::var_os("UPDATE_FIXTURES").is_some() {
            fs::write(path, serde_json::to_string_pretty(&json).unwrap() + "\n").unwrap();
        }
        let fixture: serde_json::Value = serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(json, fixture);
        assert_eq!(serde_json::from_value::<InstalledPack>(fixture).unwrap(), record);
    }
}
