use std::fs;

use rt_core::observation::ObservationSetup;
use rt_core::spectrum::{Integration, SourceKind, SpectrumFormat, Unit};
use sha2::{Digest, Sha256};
use time::OffsetDateTime;

use super::*;

const CHANNELS: u32 = 8;

pub(crate) fn format(channels: u32, integration_s: f64) -> SpectrumFormat {
    SpectrumFormat {
        center_frequency_hz: 1_420_405_000.0,
        sample_rate_hz: 2_400_000.0,
        channels,
        integration_s,
        unit: Unit::Raw,
    }
}

pub(crate) fn draft_at(channels: u32, integration_s: f64, unix: i64) -> Draft {
    Draft {
        setup: ObservationSetup { target_name: "test".into(), ..ObservationSetup::default() },
        format: format(channels, integration_s),
        source: SourceKind::Synthetic,
        synthetic: None,
        app_version: "0.1.0".into(),
        started_at: OffsetDateTime::from_unix_timestamp(unix).unwrap(),
        rest_frequency_hz: None,
    }
}

fn draft() -> Draft {
    draft_at(CHANNELS, 1.0, 1_800_000_000)
}

/// Integration with the given mean, no flags.
pub(crate) fn integ(mean: &[f32]) -> Integration {
    Integration { mean: mean.to_vec(), max_hold: mean.to_vec(), flags: vec![0; mean.len().div_ceil(8)] }
}

fn spectrum(offset: f32) -> Vec<f32> {
    (0..CHANNELS as u8).map(|k| f32::from(k) + offset).collect()
}

fn le_bytes(spectra: &[Vec<f32>]) -> Vec<u8> {
    spectra.iter().flatten().flat_map(|v| v.to_le_bytes()).collect()
}

fn hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn store() -> (tempfile::TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path().join("observations")).unwrap();
    (dir, store)
}

/// Finished observation with three spectra.
fn finished(store: &Store) -> ObservationMeta {
    let mut writer = store.begin(draft()).unwrap();
    for offset in [0.0, 10.0, 20.0] {
        writer.append(&integ(&spectrum(offset))).unwrap();
    }
    writer.finish().unwrap()
}

#[test]
fn write_then_list_round_trips() {
    let (_dir, store) = store();
    let mut writer = store.begin(draft()).unwrap();
    let spectra = vec![spectrum(0.0), spectrum(10.0), spectrum(20.0)];
    for s in &spectra {
        writer.append(&integ(s)).unwrap();
    }
    assert_eq!(writer.count(), 3);
    assert_eq!(writer.bytes_written(), 3 * 8 * 4);
    assert_eq!(writer.mean(), spectrum(10.0));
    let id = writer.id().to_string();
    let meta = writer.finish().unwrap();

    assert_eq!(meta.id, id);
    assert_eq!(meta.schema_version, 2);
    assert_eq!(meta.spectrum_count, 3);
    assert_eq!(meta.started_at, "2027-01-15T08:00:00Z");
    assert_eq!(meta.ended_at, "2027-01-15T08:00:03Z");
    assert_eq!(meta.target_name, "test");
    assert_eq!(meta.spectra_file, SPECTRA_FILE);
    assert_eq!(meta.spectra_sha256, hex(&le_bytes(&spectra)));
    assert_eq!(meta.preview, spectrum(10.0));
    assert!(!meta.interrupted);

    let file = store.root().join(&id).join(SPECTRA_FILE);
    assert_eq!(fs::metadata(&file).unwrap().len(), 96);
    assert_eq!(fs::read(&file).unwrap(), le_bytes(&spectra));

    let list = store.list().unwrap();
    assert!(list.unreadable.is_empty());
    assert_eq!(list.observations.len(), 1);
    assert_eq!(list.observations[0].meta, meta);
    assert_eq!(list.observations[0].size_bytes, 96);
    assert!(list.observations[0].sync.is_none());

    assert_eq!(store.get(&id).unwrap().meta, meta);
    assert_eq!(store.read_spectra(&id).unwrap(), le_bytes(&spectra));
}

#[test]
fn fractional_integration_sets_end_time() {
    let (_dir, store) = store();
    let mut writer = store.begin(draft_at(CHANNELS, 0.5, 1_800_000_000)).unwrap();
    for _ in 0..3 {
        writer.append(&integ(&spectrum(0.0))).unwrap();
    }
    assert_eq!(writer.finish().unwrap().ended_at, "2027-01-15T08:00:01.5Z");
}

#[test]
fn preview_is_limited_to_256_points() {
    let (_dir, store) = store();
    let mut writer = store.begin(draft_at(2048, 1.0, 1_800_000_000)).unwrap();
    writer.append(&integ(&vec![1.0; 2048])).unwrap();
    let meta = writer.finish().unwrap();
    assert_eq!(meta.preview.len(), 256);
}

#[test]
fn partial_folder_is_not_listed() {
    let (_dir, store) = store();
    let mut writer = store.begin(draft()).unwrap();
    writer.append(&integ(&spectrum(0.0))).unwrap();
    assert!(store.list().unwrap().observations.is_empty());
    assert!(matches!(store.get(writer.id()), Err(StoreError::NotFound)));
    writer.finish().unwrap();
    assert_eq!(store.list().unwrap().observations.len(), 1);
}

#[test]
fn finish_without_spectra_leaves_nothing() {
    let (_dir, store) = store();
    let writer = store.begin(draft()).unwrap();
    assert!(matches!(writer.finish(), Err(StoreError::Empty)));
    assert_eq!(fs::read_dir(store.root()).unwrap().count(), 0);
}

#[test]
fn discard_leaves_nothing() {
    let (_dir, store) = store();
    let mut writer = store.begin(draft()).unwrap();
    writer.append(&integ(&spectrum(0.0))).unwrap();
    writer.discard();
    assert_eq!(fs::read_dir(store.root()).unwrap().count(), 0);
}

#[test]
fn wrong_length_and_non_finite_are_rejected() {
    let (_dir, store) = store();
    let mut writer = store.begin(draft()).unwrap();
    writer.append(&integ(&spectrum(0.0))).unwrap();

    assert!(matches!(writer.append(&integ(&[1.0, 2.0])), Err(StoreError::BadSpectrum(_))));
    let mut with_nan = spectrum(0.0);
    with_nan[3] = f32::NAN;
    assert!(matches!(writer.append(&integ(&with_nan)), Err(StoreError::BadSpectrum(_))));
    let mut with_inf = spectrum(0.0);
    with_inf[0] = f32::INFINITY;
    assert!(matches!(writer.append(&integ(&with_inf)), Err(StoreError::BadSpectrum(_))));

    assert_eq!(writer.count(), 1);
    assert_eq!(writer.bytes_written(), 32);
    let id = writer.id().to_string();
    let meta = writer.finish().unwrap();
    assert_eq!(meta.spectrum_count, 1);
    assert_eq!(store.read_spectra(&id).unwrap().len(), 32);
}

#[test]
fn ids_must_be_uuids() {
    let (dir, store) = store();
    let outside = dir.path().join("x");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("keep.txt"), "do not touch").unwrap();
    let sync = SyncState {
        uploaded_at: "2027-01-15T09:00:00Z".into(),
        owner_id: "u".into(),
        invalidation: None,
        server: None,
    };

    for id in ["../x", "", "abc", "..", "/etc", "3f2b8c1e-7a4d-4e0b-9c55-0a1b2c3d4e5f/.."] {
        assert!(matches!(store.get(id), Err(StoreError::InvalidId)), "get {id:?}");
        assert!(matches!(store.read_spectra(id), Err(StoreError::InvalidId)), "read {id:?}");
        assert!(matches!(store.delete(id), Err(StoreError::InvalidId)), "delete {id:?}");
        assert!(matches!(store.mark_uploaded(id, &sync), Err(StoreError::InvalidId)), "mark {id:?}");
        assert!(matches!(store.clear_uploaded(id), Err(StoreError::InvalidId)), "clear {id:?}");
        assert!(matches!(store.write_processing(id, b"{}"), Err(StoreError::InvalidId)), "write {id:?}");
        assert!(matches!(store.read_processing(id), Err(StoreError::InvalidId)), "read {id:?}");
    }

    assert_eq!(fs::read_to_string(outside.join("keep.txt")).unwrap(), "do not touch");
    assert!(!outside.join(SYNC_FILE).exists());
    assert!(!outside.join(PROCESSING_FILE).exists());
    assert!(matches!(store.get("3f2b8c1e-7a4d-4e0b-9c55-0a1b2c3d4e5f"), Err(StoreError::NotFound)));
}

#[test]
fn tampered_file_is_detected() {
    let (_dir, store) = store();
    let meta = finished(&store);
    let file = store.root().join(&meta.id).join(SPECTRA_FILE);

    let mut bytes = fs::read(&file).unwrap();
    bytes[5] ^= 0xFF;
    fs::write(&file, &bytes).unwrap();
    assert!(matches!(store.read_spectra(&meta.id), Err(StoreError::Corrupt(_))));

    bytes.truncate(40);
    fs::write(&file, &bytes).unwrap();
    assert!(matches!(store.read_spectra(&meta.id), Err(StoreError::Corrupt(_))));
}

#[test]
fn sync_marker_round_trips() {
    let (_dir, store) = store();
    let meta = finished(&store);
    let sync = sync_state();

    store.mark_uploaded(&meta.id, &sync).unwrap();
    assert_eq!(store.get(&meta.id).unwrap().sync, Some(sync.clone()));
    assert_eq!(store.list().unwrap().observations[0].sync, Some(sync));
    // Marking the upload leaves the metadata unchanged.
    assert_eq!(store.get(&meta.id).unwrap().meta, meta);

    store.clear_uploaded(&meta.id).unwrap();
    assert!(store.get(&meta.id).unwrap().sync.is_none());
    store.clear_uploaded(&meta.id).unwrap(); // idempotent
}

#[test]
fn sync_marker_json_shape() {
    let sync = sync_state();
    let value = serde_json::to_value(&sync).unwrap();
    assert_eq!(value["uploadedAt"], "2027-01-15T09:00:00Z");
    assert_eq!(value["ownerId"], "owner-1");
}

fn sync_state() -> SyncState {
    SyncState {
        uploaded_at: "2027-01-15T09:00:00Z".into(),
        owner_id: "owner-1".into(),
        invalidation: None,
        server: None,
    }
}

/// Metadata and spectrum bytes of a finished observation, as a download would deliver them.
fn download() -> (ObservationMeta, Vec<u8>) {
    let (_dir, source) = store();
    let meta = finished(&source);
    let bytes = source.read_spectra(&meta.id).unwrap();
    (meta, bytes)
}

#[test]
fn import_writes_meta_spectra_and_sync() {
    let (meta, bytes) = download();
    let (_dir, store) = store();
    let sync = SyncState {
        invalidation: Some(Invalidation {
            at: "2027-01-16T10:00:00Z".into(),
            by: "11111111-1111-4111-8111-111111111111".into(),
            reason: "Dish was mispointed.".into(),
        }),
        ..sync_state()
    };

    let local = store.import(&meta, &bytes, &sync).unwrap();
    assert_eq!(local.meta, meta);
    assert_eq!(local.sync, Some(sync.clone()));
    assert_eq!(local.size_bytes, bytes.len() as u64);
    assert_eq!(store.read_spectra(&meta.id).unwrap(), bytes);
    assert_eq!(store.get(&meta.id).unwrap().sync, Some(sync));
    assert_eq!(store.list().unwrap().observations.len(), 1);
    assert!(!store.root().join(format!("{}.import", meta.id)).exists());
}

#[test]
fn import_refuses_existing_id() {
    let (_dir, store) = store();
    let meta = finished(&store);
    let bytes = store.read_spectra(&meta.id).unwrap();
    let error = store.import(&meta, &bytes, &sync_state()).unwrap_err();
    assert!(matches!(error, StoreError::Exists));
    assert_eq!(error.to_string(), "Observation already exists on this computer.");
    // The existing observation is untouched.
    assert!(store.get(&meta.id).unwrap().sync.is_none());
    assert!(!store.root().join(format!("{}.import", meta.id)).exists());
}

#[test]
fn import_refuses_wrong_size() {
    let (meta, mut bytes) = download();
    bytes.pop();
    let (_dir, store) = store();
    assert!(matches!(store.import(&meta, &bytes, &sync_state()), Err(StoreError::Corrupt(_))));
    assert!(!store.root().join(&meta.id).exists());
    assert!(!store.root().join(format!("{}.import", meta.id)).exists());
}

#[test]
fn import_refuses_wrong_digest_and_leaves_no_folder() {
    let (meta, mut bytes) = download();
    bytes[0] ^= 0xff;
    let (_dir, store) = store();
    assert!(matches!(store.import(&meta, &bytes, &sync_state()), Err(StoreError::Corrupt(_))));
    assert!(!store.root().join(&meta.id).exists());
    assert!(!store.root().join(format!("{}.import", meta.id)).exists());
}

#[test]
fn import_rejects_invalid_id() {
    let (mut meta, bytes) = download();
    meta.id = "../escape".into();
    let (_dir, store) = store();
    assert!(matches!(store.import(&meta, &bytes, &sync_state()), Err(StoreError::InvalidId)));
}

#[test]
fn old_sync_json_without_invalidation_still_loads() {
    let (_dir, store) = store();
    let meta = finished(&store);
    let old = r#"{"uploadedAt":"2027-01-15T09:00:00Z","ownerId":"owner-1"}"#;
    fs::write(store.root().join(&meta.id).join(SYNC_FILE), old).unwrap();
    assert_eq!(store.get(&meta.id).unwrap().sync, Some(sync_state()));
    // The absent invalidation is not written back as null.
    let value = serde_json::to_value(sync_state()).unwrap();
    assert!(value.get("invalidation").is_none());
}

#[test]
fn sync_json_with_server_round_trips_and_old_files_have_none() {
    let (_dir, store) = store();
    let meta = finished(&store);
    let old = r#"{"uploadedAt":"2027-01-15T09:00:00Z","ownerId":"owner-1"}"#;
    fs::write(store.root().join(&meta.id).join(SYNC_FILE), old).unwrap();
    assert_eq!(store.get(&meta.id).unwrap().sync.unwrap().server, None);

    let new = r#"{"uploadedAt":"2027-01-15T09:00:00Z","ownerId":"owner-1","server":"https://rt-api.example.org"}"#;
    fs::write(store.root().join(&meta.id).join(SYNC_FILE), new).unwrap();
    let sync = store.get(&meta.id).unwrap().sync.unwrap();
    assert_eq!(sync, SyncState { server: Some("https://rt-api.example.org".into()), ..sync_state() });

    store.mark_uploaded(&meta.id, &sync).unwrap();
    let written: serde_json::Value =
        serde_json::from_slice(&fs::read(store.root().join(&meta.id).join(SYNC_FILE)).unwrap()).unwrap();
    assert_eq!(written["server"], "https://rt-api.example.org");
    assert!(serde_json::to_value(sync_state()).unwrap().get("server").is_none());
}

#[test]
fn import_with_overflowing_size_is_corrupt() {
    let (mut meta, bytes) = download();
    meta.spectrum_count = u64::MAX;
    let (_dir, store) = store();
    assert!(matches!(store.import(&meta, &bytes, &sync_state()), Err(StoreError::Corrupt(_))));
    assert!(!store.root().join(&meta.id).exists());
}

#[test]
fn invalidation_json_shape() {
    let sync = SyncState {
        invalidation: Some(Invalidation { at: "t".into(), by: "u".into(), reason: "r".into() }),
        ..sync_state()
    };
    let value = serde_json::to_value(&sync).unwrap();
    assert_eq!(value["invalidation"]["at"], "t");
    assert_eq!(value["invalidation"]["by"], "u");
    assert_eq!(value["invalidation"]["reason"], "r");
}

#[test]
fn update_text_changes_only_name_and_notes() {
    let (_dir, store) = store();
    let before = finished(&store);
    let after = store.update_text(&before.id, "M31", "Clear sky.").unwrap();
    assert_eq!(after.target_name, "M31");
    assert_eq!(after.notes, "Clear sky.");
    assert_eq!(store.get(&before.id).unwrap().meta, after);

    let expected = ObservationMeta { target_name: "M31".into(), notes: "Clear sky.".into(), ..before.clone() };
    assert_eq!(after, expected);
    assert_eq!(store.read_spectra(&before.id).unwrap().len(), 3 * 8 * 4);
}

#[test]
fn update_text_rejects_overlong_fields_and_unknown_id() {
    let (_dir, store) = store();
    let before = finished(&store);
    let long_name = "a".repeat(121);
    let long_notes = "b".repeat(4001);
    assert!(matches!(store.update_text(&before.id, &long_name, ""), Err(StoreError::InvalidText(_))));
    assert!(matches!(store.update_text(&before.id, "ok", &long_notes), Err(StoreError::InvalidText(_))));
    // Limits count characters, not bytes.
    store.update_text(&before.id, &"ö".repeat(120), &"ö".repeat(4000)).unwrap();
    let unchanged = store.update_text(&before.id, "x", "y").unwrap();
    assert_eq!(unchanged.target_name, "x");
    assert!(matches!(store.update_text("not-an-id", "a", "b"), Err(StoreError::InvalidId)));
    assert!(matches!(store.update_text("11111111-1111-4111-8111-111111111111", "a", "b"), Err(StoreError::NotFound)));
}

#[test]
fn list_ignores_import_folders() {
    let (meta, bytes) = download();
    let (_dir, store) = store();
    let staging = store.root().join(format!("{}.import", meta.id));
    fs::create_dir(&staging).unwrap();
    fs::write(staging.join(META_FILE), serde_json::to_vec(&meta).unwrap()).unwrap();
    fs::write(staging.join(SPECTRA_FILE), &bytes).unwrap();

    let list = store.list().unwrap();
    assert!(list.observations.is_empty());
    assert!(list.unreadable.is_empty());
}

#[test]
fn recovery_removes_leftover_import_folders() {
    let (meta, bytes) = download();
    let (_dir, store) = store();
    let staging = store.root().join(format!("{}.import", meta.id));
    fs::create_dir(&staging).unwrap();
    fs::write(staging.join(META_FILE), serde_json::to_vec(&meta).unwrap()).unwrap();
    fs::write(staging.join(SPECTRA_FILE), &bytes).unwrap();
    // Folders that are not `<uuid>.import` are left alone.
    let foreign = store.root().join("notes.import");
    fs::create_dir(&foreign).unwrap();

    assert!(store.recover_partials().is_empty());
    assert!(!staging.exists());
    assert!(foreign.exists());
    // The same download can be imported again afterwards.
    store.import(&meta, &bytes, &sync_state()).unwrap();
}

#[test]
fn delete_removes_folder() {
    let (_dir, store) = store();
    let meta = finished(&store);
    store.delete(&meta.id).unwrap();
    assert!(store.list().unwrap().observations.is_empty());
    assert!(!store.root().join(&meta.id).exists());
    assert!(matches!(store.delete(&meta.id), Err(StoreError::NotFound)));
}

#[test]
fn unreadable_folder_is_reported_not_fatal() {
    let (_dir, store) = store();
    let good = finished(&store);
    let bad = finished(&store);
    fs::write(store.root().join(&bad.id).join(META_FILE), "{ corrupt").unwrap();
    // Foreign files and folders in the root are ignored.
    fs::create_dir(store.root().join("notes")).unwrap();
    fs::write(store.root().join("readme.txt"), "x").unwrap();

    let list = store.list().unwrap();
    assert_eq!(list.observations.len(), 1);
    assert_eq!(list.observations[0].meta.id, good.id);
    assert_eq!(list.unreadable, vec![bad.id]);
}

#[test]
fn list_is_sorted_newest_first() {
    let (_dir, store) = store();
    let mut ids = Vec::new();
    for unix in [1_800_000_100, 1_800_000_300, 1_800_000_200] {
        let mut writer = store.begin(draft_at(CHANNELS, 1.0, unix)).unwrap();
        writer.append(&integ(&spectrum(0.0))).unwrap();
        ids.push(writer.finish().unwrap().id);
    }
    let listed: Vec<String> = store.list().unwrap().observations.into_iter().map(|o| o.meta.id).collect();
    assert_eq!(listed, vec![ids[1].clone(), ids[2].clone(), ids[0].clone()]);
}

#[test]
fn interrupted_recording_is_recovered() {
    let (_dir, store) = store();
    let spectra = vec![spectrum(0.0), spectrum(4.0)];
    let id = {
        let mut writer = store.begin(draft()).unwrap();
        for s in &spectra {
            writer.append(&integ(s)).unwrap();
        }
        writer.id().to_string()
        // Writer dropped without `finish`, as in a crash.
    };
    let partial = store.root().join(format!("{id}.partial")).join(SPECTRA_FILE);
    // Incomplete trailing spectrum (5 bytes).
    fs::OpenOptions::new().append(true).open(&partial).unwrap().write_all(&[1, 2, 3, 4, 5]).unwrap();

    assert!(store.list().unwrap().observations.is_empty());
    assert_eq!(store.recover_partials(), vec![id.clone()]);

    let recovered = store.get(&id).unwrap();
    assert_eq!(recovered.meta.spectrum_count, 2);
    assert!(recovered.meta.interrupted);
    assert_eq!(recovered.meta.ended_at, "2027-01-15T08:00:02Z");
    assert_eq!(recovered.meta.spectra_sha256, hex(&le_bytes(&spectra)));
    assert_eq!(recovered.meta.preview, spectrum(2.0));
    assert_eq!(recovered.size_bytes, 64);
    assert_eq!(store.read_spectra(&id).unwrap(), le_bytes(&spectra));
    assert!(store.recover_partials().is_empty());
}

#[test]
fn active_recording_is_not_recovered() {
    // Recovery run from a second instance of the app leaves an active recording untouched.
    let (_dir, store) = store();
    let mut writer = store.begin(draft()).unwrap();
    writer.append(&integ(&spectrum(0.0))).unwrap();
    let id = writer.id().to_string();

    assert!(store.recover_partials().is_empty());
    assert!(store.root().join(format!("{id}.partial")).exists());
    assert!(store.list().unwrap().observations.is_empty());

    writer.append(&integ(&spectrum(2.0))).unwrap();
    let meta = writer.finish().unwrap();
    assert_eq!(meta.spectrum_count, 2);
    assert!(!meta.interrupted);
    assert_eq!(store.read_spectra(&id).unwrap().len(), 64);
}

#[test]
fn empty_partial_is_removed() {
    let (_dir, store) = store();
    let id = store.begin(draft()).unwrap().id().to_string();
    assert!(store.root().join(format!("{id}.partial")).exists());
    assert!(store.recover_partials().is_empty());
    assert_eq!(fs::read_dir(store.root()).unwrap().count(), 0);
}

#[test]
fn error_messages_are_user_facing() {
    assert_eq!(StoreError::InvalidId.to_string(), "Invalid observation ID.");
    assert_eq!(StoreError::NotFound.to_string(), "Observation not found on this device.");
    assert_eq!(StoreError::Empty.to_string(), "No spectra were collected; the observation was not saved.");
}

fn flagged_integration(offset: f32, flags: u8) -> Integration {
    Integration { flags: vec![flags], ..integ(&spectrum(offset)) }
}

#[test]
fn flags_file_matches_spectrum_count() {
    let (_dir, store) = store();
    let mut writer = store.begin(draft()).unwrap();
    for (k, offset) in [0.0, 10.0, 20.0].into_iter().enumerate() {
        writer.append(&flagged_integration(offset, 1 << k)).unwrap();
    }
    let meta = writer.finish().unwrap();
    assert_eq!(meta.spectrum_count, 3);
    assert_eq!(meta.schema_version, 2);
    assert_eq!(meta.max_hold, Some(spectrum(20.0)));
    // 8 channels: one byte per spectrum, bit order preserved.
    assert_eq!(store.read_flags(&meta.id).unwrap(), Some(vec![1, 2, 4]));
    // Flags are local and not part of the upload size.
    assert_eq!(store.get(&meta.id).unwrap().size_bytes, 3 * 8 * 4);
}

#[test]
fn schema1_meta_still_reads() {
    let (_dir, store) = store();
    let meta = finished(&store);
    let dir = store.root().join(&meta.id);
    let mut value: serde_json::Value = serde_json::from_slice(&fs::read(dir.join(META_FILE)).unwrap()).unwrap();
    let object = value.as_object_mut().unwrap();
    object.insert("schemaVersion".into(), 1.into());
    for key in ["restFrequencyHz", "maxHold", "rfi", "reference"] {
        object.remove(key);
    }
    fs::write(dir.join(META_FILE), serde_json::to_vec(&value).unwrap()).unwrap();
    fs::remove_file(dir.join(FLAGS_FILE)).unwrap();

    let old = store.get(&meta.id).unwrap().meta;
    assert_eq!(old.schema_version, 1);
    assert!(!old.reference);
    assert_eq!((old.rest_frequency_hz, old.max_hold, old.rfi), (None, None, None));
    assert_eq!(store.read_flags(&meta.id).unwrap(), None);
    assert_eq!(store.read_spectra(&meta.id).unwrap().len(), 3 * 8 * 4);
}

#[test]
fn recovery_truncates_flags() {
    let (_dir, store) = store();
    let id = {
        let mut writer = store.begin(draft()).unwrap();
        writer.append(&flagged_integration(0.0, 1)).unwrap();
        writer.append(&flagged_integration(1.0, 2)).unwrap();
        writer.id().to_string()
    };
    let partial = store.root().join(format!("{id}.partial"));
    // Crash between the flag write and the spectrum write of a third spectrum.
    fs::OpenOptions::new().append(true).open(partial.join(FLAGS_FILE)).unwrap().write_all(&[4]).unwrap();

    assert_eq!(store.recover_partials(), vec![id.clone()]);
    assert_eq!(store.read_flags(&id).unwrap(), Some(vec![1, 2]));
}

#[test]
fn recovery_drops_a_short_flags_file() {
    let (_dir, store) = store();
    let id = {
        let mut writer = store.begin(draft()).unwrap();
        writer.append(&flagged_integration(0.0, 1)).unwrap();
        writer.append(&flagged_integration(1.0, 2)).unwrap();
        writer.id().to_string()
    };
    let partial = store.root().join(format!("{id}.partial"));
    fs::OpenOptions::new().write(true).open(partial.join(FLAGS_FILE)).unwrap().set_len(1).unwrap();

    assert_eq!(store.recover_partials(), vec![id.clone()]);
    assert_eq!(store.read_flags(&id).unwrap(), None);
    assert_eq!(store.get(&id).unwrap().meta.spectrum_count, 2);
}

#[test]
fn finish_truncates_flags_left_by_a_failed_spectrum_write() {
    let (_dir, store) = store();
    let mut writer = store.begin(draft()).unwrap();
    writer.append(&flagged_integration(0.0, 1)).unwrap();
    // As after a failed spectrum write: the mask of a spectrum that was never stored.
    let partial = store.root().join(format!("{}.partial", writer.id())).join(FLAGS_FILE);
    fs::OpenOptions::new().append(true).open(partial).unwrap().write_all(&[4]).unwrap();
    let meta = writer.finish().unwrap();
    assert_eq!(store.read_flags(&meta.id).unwrap(), Some(vec![1]));
}

#[test]
fn processing_file_is_replaced_atomically_and_changes_nothing_else() {
    let (_dir, store) = store();
    let meta = finished(&store);
    assert_eq!(store.read_processing(&meta.id).unwrap(), None);
    store.write_processing(&meta.id, b"{\"run\":1}").unwrap();
    store.write_processing(&meta.id, b"{\"run\":2}").unwrap();
    assert_eq!(store.read_processing(&meta.id).unwrap().unwrap(), b"{\"run\":2}");

    let mut files: Vec<String> = fs::read_dir(store.root().join(&meta.id))
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    files.sort();
    assert_eq!(files, [FLAGS_FILE, META_FILE, PROCESSING_FILE, SPECTRA_FILE]);
    let local = store.get(&meta.id).unwrap();
    assert_eq!((local.meta, local.size_bytes), (meta.clone(), 3 * 8 * 4));
    assert_eq!(store.list().unwrap().observations.len(), 1);
    store.read_spectra(&meta.id).unwrap();

    let missing = "3f2b8c1e-7a4d-4e0b-9c55-0a1b2c3d4e5f";
    assert!(matches!(store.read_processing(missing), Err(StoreError::NotFound)));
    assert!(matches!(store.write_processing(missing, b"{}"), Err(StoreError::NotFound)));
}

#[test]
fn concurrent_processing_writes_each_leave_a_whole_file() {
    let (_dir, store) = store();
    let meta = finished(&store);
    let runs: Vec<Vec<u8>> =
        (0..8).map(|k| format!("{{\"run\":{k},\"pad\":\"{}\"}}", "x".repeat(50_000)).into_bytes()).collect();
    std::thread::scope(|scope| {
        for run in &runs {
            let (store, id) = (&store, &meta.id);
            scope.spawn(move || (0..20).for_each(|_| store.write_processing(id, run).unwrap()));
        }
    });
    let read = store.read_processing(&meta.id).unwrap().unwrap();
    assert!(runs.contains(&read), "the file is one writer's whole contents");
    let mut files: Vec<String> = fs::read_dir(store.root().join(&meta.id))
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    files.sort();
    assert_eq!(files, [FLAGS_FILE, META_FILE, PROCESSING_FILE, SPECTRA_FILE], "no temporary file is left");
}

#[test]
fn reference_flag_of_the_setup_reaches_meta_and_survives_a_reload() {
    let (_dir, store) = store();
    assert!(!finished(&store).reference);
    let mut flagged = draft();
    flagged.setup.reference = true;
    let mut writer = store.begin(flagged).unwrap();
    writer.append(&integ(&spectrum(0.0))).unwrap();
    let meta = writer.finish().unwrap();
    assert!(meta.reference);
    assert!(store.get(&meta.id).unwrap().meta.reference);
}
