use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rt_core::spectrum::{Integration, SourceKind, SpectrumFormat, SpectrumSource};

use super::*;
use crate::store::Store;
use crate::store::tests::{draft_at, format};

const CHANNELS: u32 = 8;

/// Test source returning scripted responses in order, then a flat spectrum.
struct Scripted {
    format: SpectrumFormat,
    script: VecDeque<Result<Vec<f32>, String>>,
}

impl Scripted {
    fn steady(integration_s: f64) -> Self {
        Self { format: format(CHANNELS, integration_s), script: VecDeque::new() }
    }

    fn with(mut self, steps: Vec<Result<Vec<f32>, String>>) -> Self {
        self.script = steps.into();
        self
    }
}

impl SpectrumSource for Scripted {
    fn kind(&self) -> SourceKind {
        SourceKind::Synthetic
    }

    fn format(&self) -> SpectrumFormat {
        self.format
    }

    fn next_spectrum(&mut self) -> Result<Integration, String> {
        let mean = self.script.pop_front().unwrap_or_else(|| Ok(vec![1.0; CHANNELS as usize]))?;
        Ok(Integration { max_hold: mean.clone(), flags: vec![0; mean.len().div_ceil(8)], mean })
    }
}

fn store() -> (tempfile::TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path().join("observations")).unwrap();
    (dir, store)
}

fn unpaced(max_spectra: Option<u64>, max_bytes: u64) -> Limits {
    Limits { time_scale: 0.0, max_spectra, max_bytes }
}

fn start(store: &Store, source: Scripted, limits: Limits) -> (Session, Arc<Mutex<Vec<Event>>>) {
    let events = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&events);
    let draft = draft_at(CHANNELS, source.format.integration_s, 1_800_000_000);
    let session =
        Session::start(store, Box::new(source), draft, limits, move |event| sink.lock().unwrap().push(event)).unwrap();
    (session, events)
}

#[test]
fn stops_at_max_spectra() {
    let (_dir, store) = store();
    let (session, _) = start(&store, Scripted::steady(1.0), unpaced(Some(5), MAX_UPLOAD_BYTES));
    let id = session.id().to_string();
    let outcome = session.wait();

    assert_eq!(outcome.reason, StopReason::DurationReached);
    assert!(outcome.error.is_none());
    let meta = outcome.meta.unwrap();
    assert_eq!(meta.id, id);
    assert_eq!(meta.spectrum_count, 5);
    assert_eq!(store.list().unwrap().observations.len(), 1);
}

#[test]
fn stops_before_exceeding_size_limit() {
    let (_dir, store) = store();
    let three_spectra = 3 * u64::from(CHANNELS) * 4;
    let (session, _) = start(&store, Scripted::steady(1.0), unpaced(None, three_spectra + 1));
    let outcome = session.wait();

    assert_eq!(outcome.reason, StopReason::SizeLimit);
    let meta = outcome.meta.unwrap();
    assert_eq!(meta.spectrum_count, 3);
    assert_eq!(store.get(&meta.id).unwrap().size_bytes, three_spectra);
}

#[test]
fn stop_request_saves_what_was_collected() {
    let (_dir, store) = store();
    let limits = Limits { time_scale: 1.0, max_spectra: None, max_bytes: MAX_UPLOAD_BYTES };
    let (session, _) = start(&store, Scripted::steady(0.1), limits);
    std::thread::sleep(Duration::from_millis(350));
    assert!(!session.is_finished());
    let latest = session.latest().unwrap();
    assert!(latest.spectrum_count >= 1);
    let outcome = session.stop();

    assert_eq!(outcome.reason, StopReason::Requested);
    let count = outcome.meta.unwrap().spectrum_count;
    assert!((1..=4).contains(&count), "{count} spectra collected in 0.35 seconds");
}

#[test]
fn stop_before_first_spectrum_saves_nothing() {
    let (_dir, store) = store();
    let limits = Limits { time_scale: 1.0, max_spectra: None, max_bytes: MAX_UPLOAD_BYTES };
    let (session, _) = start(&store, Scripted::steady(30.0), limits);
    let outcome = session.stop();

    assert_eq!(outcome.reason, StopReason::Requested);
    assert!(outcome.meta.is_none());
    assert!(outcome.error.is_some());
    assert_eq!(std::fs::read_dir(store.root()).unwrap().count(), 0);
}

#[test]
fn time_scale_speeds_up_the_wait() {
    let (_dir, store) = store();
    // 10 s integration at time scale 100: 0.1 s per spectrum.
    let limits = Limits { time_scale: 100.0, max_spectra: Some(2), max_bytes: MAX_UPLOAD_BYTES };
    let begun = std::time::Instant::now();
    let (session, _) = start(&store, Scripted::steady(10.0), limits);
    let outcome = session.wait();
    let took = begun.elapsed();

    let meta = outcome.meta.unwrap();
    assert_eq!(meta.spectrum_count, 2);
    assert_eq!(meta.ended_at, "2027-01-15T08:00:20Z");
    assert!(took >= Duration::from_millis(180) && took < Duration::from_secs(3), "{took:?}");
}

#[test]
fn source_error_keeps_collected_data() {
    let (_dir, store) = store();
    let ok = || Ok(vec![2.0; CHANNELS as usize]);
    let source = Scripted::steady(1.0).with(vec![ok(), ok(), Err("device connection lost".into())]);
    let (session, _) = start(&store, source, unpaced(Some(10), MAX_UPLOAD_BYTES));
    let outcome = session.wait();

    assert_eq!(outcome.reason, StopReason::SourceError);
    assert_eq!(outcome.error.as_deref(), Some("device connection lost"));
    assert_eq!(outcome.meta.unwrap().spectrum_count, 2);
}

#[test]
fn bad_spectrum_ends_recording_with_data() {
    let (_dir, store) = store();
    let mut broken = vec![2.0; CHANNELS as usize];
    broken[1] = f32::NAN;
    let source = Scripted::steady(1.0).with(vec![Ok(vec![2.0; CHANNELS as usize]), Ok(broken)]);
    let (session, _) = start(&store, source, unpaced(Some(10), MAX_UPLOAD_BYTES));
    let outcome = session.wait();

    assert_eq!(outcome.reason, StopReason::SourceError);
    assert!(outcome.error.is_some());
    let meta = outcome.meta.unwrap();
    assert_eq!(meta.spectrum_count, 1);
    assert_eq!(store.read_spectra(&meta.id).unwrap().len(), 32);
}

#[test]
fn events_end_with_single_finished() {
    let (_dir, store) = store();
    let (session, events) = start(&store, Scripted::steady(1.0), unpaced(Some(4), MAX_UPLOAD_BYTES));
    let outcome = session.wait();
    let events = events.lock().unwrap();

    let updates: Vec<&Update> =
        events.iter().filter_map(|e| if let Event::Update(u) = e { Some(u) } else { None }).collect();
    assert_eq!(updates.len(), 4);
    assert_eq!(updates.iter().map(|u| u.spectrum_count).collect::<Vec<_>>(), vec![1, 2, 3, 4]);
    let last = updates[3];
    assert_eq!(last.elapsed_s, 4.0);
    assert_eq!(last.bytes_written, 4 * 32);
    assert_eq!(last.last, vec![1.0; 8]);
    assert_eq!(last.mean, vec![1.0; 8]);
    // 1/√(Δν·t): Δν = 2.4 MHz / 8, t = 4 s
    assert!((last.relative_noise - 1.0 / (300_000.0_f64 * 4.0).sqrt()).abs() < 1e-12);

    let finished: Vec<&Outcome> =
        events.iter().filter_map(|e| if let Event::Finished(o) = e { Some(o.as_ref()) } else { None }).collect();
    assert_eq!(finished.len(), 1);
    assert_eq!(finished[0], &outcome);
    assert!(matches!(events.last(), Some(Event::Finished(_))));
}

#[test]
fn outcome_and_update_json_shape() {
    let update = Update {
        spectrum_count: 2,
        elapsed_s: 2.0,
        bytes_written: 64,
        relative_noise: 0.01,
        last: vec![1.0],
        mean: vec![1.5],
    };
    let value = serde_json::to_value(&update).unwrap();
    for key in ["spectrumCount", "elapsedS", "bytesWritten", "relativeNoise", "last", "mean"] {
        assert!(value.get(key).is_some(), "missing key: {key}");
    }

    let outcome = Outcome { meta: None, reason: StopReason::SizeLimit, error: Some("x".into()) };
    let value = serde_json::to_value(&outcome).unwrap();
    assert!(value["meta"].is_null());
    assert_eq!(value["reason"], "sizeLimit");
    assert_eq!(value["error"], "x");
    for (reason, name) in [
        (StopReason::Requested, "requested"),
        (StopReason::DurationReached, "durationReached"),
        (StopReason::SourceError, "sourceError"),
        (StopReason::WriteError, "writeError"),
    ] {
        assert_eq!(serde_json::to_value(reason).unwrap(), name);
    }
}
