//! Data packs: versioned reference data files (the HI sky model) installed under `<app data>/packs`.
//!
//! Each pack is `<name>.rtpack` with an install record `<name>.json` ([`InstalledPack`]). An install
//! writes `<name>.rtpack.partial`, verifies it, then renames it over the old pack, so a failed
//! install never touches the previous pack. Installing and removing are refused while a recording
//! runs, because a recording must not see its reference data change.

use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use rt_core::pack::{HiCube, PackError, PackHeader, read_header};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::State;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

use crate::observe::{CommandError, ObserveState};

/// Header carrying the percent-encoded JSON `{ name, version, sha256 }` of an install.
const PACK_HEADER: &str = "x-pack";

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

#[derive(Debug, Deserialize)]
pub(crate) struct InstallRequest {
    pub(crate) name: String,
    pub(crate) version: u32,
    pub(crate) sha256: String,
}

pub struct PacksState {
    dir: PathBuf,
    /// Serializes installs and removals.
    write: Mutex<()>,
    /// Parsed cubes by pack name, valid for the recorded SHA-256.
    cubes: Mutex<HashMap<String, (String, Arc<HiCube>)>>,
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

/// Largest header a pack may declare; a bound so a damaged length cannot cause a huge allocation.
const MAX_HEADER_BYTES: usize = 1 << 20;
/// Size of the buffer the pack body is streamed through.
const READ_CHUNK_BYTES: usize = 8 << 20;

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
    let file_len = file.metadata().map_err(read_error)?.len();
    let mut hasher = Sha256::new();

    // The 12-byte prefix (magic and header length) tells how much more header to read.
    let mut head = vec![0u8; 12];
    file.read_exact(&mut head).map_err(truncated)?;
    let json_len = u32::from_le_bytes([head[8], head[9], head[10], head[11]]) as usize;
    if json_len > MAX_HEADER_BYTES {
        return Err(unusable(&PackError::Truncated));
    }
    head.resize(12 + json_len, 0);
    file.read_exact(&mut head[12..]).map_err(truncated)?;
    let (header, offset) = read_header(&head).map_err(|e| unusable(&e))?;
    hasher.update(&head);

    let count = header.count().map_err(|e| unusable(&e))?;
    let expected_len = offset as u64 + 2 * count as u64;
    if file_len < expected_len {
        return Err(unusable(&PackError::Truncated));
    }
    if file_len > expected_len {
        let found = (file_len - offset as u64) as usize / 2;
        return Err(unusable(&PackError::SizeMismatch { expected: count, found }));
    }

    let mut data = Vec::with_capacity(count);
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

fn read_record(dir: &Path, name: &str) -> Result<InstalledPack, CommandError> {
    let text = fs::read_to_string(dir.join(format!("{name}.json")))
        .map_err(|_| CommandError::Message(format!("Data pack \"{name}\" is not installed.")))?;
    serde_json::from_str(&text)
        .map_err(|e| CommandError::Message(format!("The install record of \"{name}\" is damaged: {e}")))
}

impl PacksState {
    pub fn open(dir: impl Into<PathBuf>) -> std::io::Result<Self> {
        let dir = dir.into();
        fs::create_dir_all(&dir)?;
        let state = Self { dir, write: Mutex::new(()), cubes: Mutex::new(HashMap::new()) };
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
        let restore = match (read_record(&self.dir, name), fs::read(&bak)) {
            (Ok(record), Ok(bytes)) => sha256_hex(&bytes) == record.sha256,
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

    /// Verifies and installs a pack. `recording` says whether a recording runs; it is asked while
    /// the write lock is held, and recordings cannot start while that lock is held.
    pub(crate) fn install(
        &self,
        request: &InstallRequest,
        bytes: &[u8],
        recording: impl Fn() -> bool,
    ) -> Result<InstalledPack, CommandError> {
        check_name(&request.name)?;
        let _guard = lock(&self.write);
        if recording() {
            return fail(RECORDING_MESSAGE);
        }
        self.recover(&request.name);
        let partial = self.dir.join(format!("{}.rtpack.partial", request.name));
        let temp = self.dir.join(format!("{}.json.tmp", request.name));
        let result = self.install_locked(request, bytes, &partial, &temp);
        // Leftovers (also from an earlier crash) are never useful.
        let _ = fs::remove_file(&partial);
        let _ = fs::remove_file(&temp);
        result
    }

    fn install_locked(
        &self,
        request: &InstallRequest,
        bytes: &[u8],
        partial: &Path,
        temp: &Path,
    ) -> Result<InstalledPack, CommandError> {
        let sha256 = sha256_hex(bytes);
        if !sha256.eq_ignore_ascii_case(&request.sha256) {
            return fail("The data pack is damaged or incomplete: its checksum does not match.");
        }
        let cube = HiCube::parse(bytes).map_err(|e| CommandError::Message(format!("Not a valid data pack: {e}")))?;
        let header = cube.header;
        if header.name != request.name || header.version != request.version {
            return fail(format!(
                "The file is \"{}\" version {}, not \"{}\" version {}.",
                header.name, header.version, request.name, request.version
            ));
        }
        let record = InstalledPack {
            name: header.name.clone(),
            version: header.version,
            kind: header.kind.clone(),
            sha256,
            size_bytes: bytes.len() as u64,
            installed_at: OffsetDateTime::now_utc().format(&Rfc3339).expect("RFC 3339 formatting"),
            header,
        };
        let save = |e| io_error("The data pack could not be saved", e);
        let pack = self.dir.join(format!("{}.rtpack", record.name));
        let bak = self.dir.join(format!("{}.rtpack.bak", record.name));
        let json = serde_json::to_vec_pretty(&record).expect("a record serializes");
        write_synced(partial, bytes).map_err(save)?;
        // The old pack moves aside, so any failure below can put it back with its record.
        let had_old = pack.exists();
        if had_old {
            fs::rename(&pack, &bak).map_err(save)?;
        }
        let swapped = fs::rename(partial, &pack)
            .and_then(|_| write_synced(temp, &json))
            .and_then(|_| fs::rename(temp, self.dir.join(format!("{}.json", record.name))));
        if let Err(error) = swapped {
            let _ = fs::remove_file(&pack);
            if had_old {
                let _ = fs::rename(&bak, &pack);
            }
            sync_dir(&self.dir);
            return Err(save(error));
        }
        let _ = fs::remove_file(&bak);
        sync_dir(&self.dir);
        lock(&self.cubes).remove(&record.name);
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

#[tauri::command]
pub fn packs_list(state: State<'_, PacksState>) -> Vec<InstalledPack> {
    state.list()
}

fn install_request(request: &tauri::ipc::Request<'_>) -> Result<InstallRequest, CommandError> {
    let value = request
        .headers()
        .get(PACK_HEADER)
        .ok_or_else(|| CommandError::Message(format!("Install request is missing the {PACK_HEADER} header.")))?;
    let decoded = percent_encoding::percent_decode(value.as_bytes())
        .decode_utf8()
        .map_err(|_| CommandError::Message(format!("The {PACK_HEADER} header is not valid percent-encoded UTF-8.")))?;
    serde_json::from_str(&decoded).map_err(|error| {
        CommandError::Message(format!("The {PACK_HEADER} header does not hold a valid install request: {error}"))
    })
}

/// Installs a data pack. The body is the pack file as raw bytes; `{ name, version, sha256 }` is in
/// the `x-pack` header.
#[tauri::command(async)]
pub fn packs_install(
    state: State<'_, PacksState>,
    observe: State<'_, ObserveState>,
    request: tauri::ipc::Request<'_>,
) -> Result<InstalledPack, CommandError> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return fail("Install expects the data pack as a raw request body.");
    };
    let parsed = install_request(&request)?;
    state.install(&parsed, bytes, || observe.is_recording())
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

    fn pack(name: &str, version: u32) -> (Vec<u8>, InstallRequest) {
        let bytes = write_pack(&header(name, version), &[1.0; 24]).unwrap();
        let request = InstallRequest { name: name.into(), version, sha256: sha256_hex(&bytes) };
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
        let request = InstallRequest { name: "hi4pi-sky".into(), version: 1, sha256: sha256_hex(cut) };
        assert!(message(state.install(&request, cut, || false).unwrap_err()).contains("Not a valid data pack"));
        assert!(files(&state).is_empty());
    }

    #[test]
    fn header_name_and_version_must_match_the_request() {
        let (_dir, state) = state();
        let (bytes, request) = pack("hi4pi-sky", 1);
        let wrong_version = InstallRequest { version: 2, ..request.clone_with() };
        assert!(message(state.install(&wrong_version, &bytes, || false).unwrap_err()).contains("version 1"));
        let wrong_name = InstallRequest { name: "other".into(), ..request.clone_with() };
        assert!(message(state.install(&wrong_name, &bytes, || false).unwrap_err()).contains("\"hi4pi-sky\""));
        assert!(files(&state).is_empty());
    }

    impl InstallRequest {
        fn clone_with(&self) -> Self {
            Self { name: self.name.clone(), version: self.version, sha256: self.sha256.clone() }
        }
    }

    #[test]
    fn bad_names_are_refused() {
        let (_dir, state) = state();
        let (bytes, request) = pack("hi4pi-sky", 1);
        for name in ["", "../evil", "a/b", "Upper", "-lead", "a.b", &"a".repeat(65)] {
            let r = InstallRequest { name: name.into(), ..request.clone_with() };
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
    fn the_committed_test_pack_installs() {
        let (_dir, state) = state();
        let bytes = include_bytes!("../../crates/rt-core/tests/fixtures/hi4pi-test.rtpack");
        let request = InstallRequest { name: "hi4pi-sky-test".into(), version: 1, sha256: sha256_hex(bytes) };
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
        let reopened = PacksState::open(&state.dir).unwrap();
        assert_eq!(files(&reopened), ["hi4pi-sky.json", "hi4pi-sky.rtpack"]);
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
