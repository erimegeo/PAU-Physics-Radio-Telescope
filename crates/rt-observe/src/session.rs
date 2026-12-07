//! Recording session: spectra from a source are written to disk on a worker thread and reported
//! as events.
//!
//! The loop ends on a stop request, the duration limit, the size limit or an error. The observation
//! is saved whenever at least one spectrum was recorded, whatever the reason for stopping.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use rt_core::observation::ObservationMeta;
use rt_core::spectrum::SpectrumSource;
use serde::Serialize;

use crate::store::{Draft, Store, StoreError, Writer};

/// Maximum size of an uploaded spectrum file in bytes (50 MiB, the `spectra` bucket limit).
/// Recording stops before this size is exceeded.
pub const MAX_UPLOAD_BYTES: u64 = 50 * 1024 * 1024;

/// Polling interval of the stop flag; upper bound on the stop latency.
const STOP_POLL: Duration = Duration::from_millis(50);

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Limits {
    /// Time compression factor; 1 is real time, 0 disables waiting (tests).
    pub time_scale: f64,
    /// Number of spectra after which the recording stops.
    pub max_spectra: Option<u64>,
    /// Maximum spectrum file size (bytes); recording stops before it is exceeded.
    pub max_bytes: u64,
}

/// Recording status, published after every spectrum.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Update {
    pub spectrum_count: u64,
    /// Accumulated integration time (s).
    pub elapsed_s: f64,
    pub bytes_written: u64,
    /// Expected relative noise of the mean, 1/√(Δν·t) with t the accumulated integration time.
    pub relative_noise: f64,
    /// Most recent spectrum.
    pub last: Vec<f32>,
    /// Mean of all spectra recorded so far.
    pub mean: Vec<f32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StopReason {
    /// Stop requested by the user.
    Requested,
    /// Planned duration reached.
    DurationReached,
    /// File size limit `Limits::max_bytes` reached.
    SizeLimit,
    /// Source failure or invalid spectrum.
    SourceError,
    /// Disk write failure.
    WriteError,
}

/// Result of a recording; `meta` is present when the observation was saved locally.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    pub meta: Option<ObservationMeta>,
    pub reason: StopReason,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    Update(Update),
    /// End of the recording; emitted exactly once, as the last event of the session.
    Finished(Box<Outcome>),
}

pub struct Session {
    id: String,
    started_at: String,
    stop: Arc<AtomicBool>,
    finished: Arc<AtomicBool>,
    latest: Arc<Mutex<Option<Update>>>,
    handle: JoinHandle<Outcome>,
}

impl Session {
    /// Opens a new observation and starts the recording thread. `draft.format` must equal the
    /// format of `source`.
    pub fn start(
        store: &Store,
        source: Box<dyn SpectrumSource>,
        draft: Draft,
        limits: Limits,
        on_event: impl Fn(Event) + Send + 'static,
    ) -> Result<Session, StoreError> {
        let writer = store.begin(draft)?;
        let id = writer.id().to_string();
        let started_at = writer.started_at().to_string();
        let stop = Arc::new(AtomicBool::new(false));
        let finished = Arc::new(AtomicBool::new(false));
        let latest = Arc::new(Mutex::new(None));

        let handle = {
            let stop = Arc::clone(&stop);
            let finished = Arc::clone(&finished);
            let latest = Arc::clone(&latest);
            thread::Builder::new().name("rt-observe-recorder".into()).spawn(move || {
                let outcome = record(source, writer, limits, &stop, &latest, &on_event);
                finished.store(true, Ordering::SeqCst);
                on_event(Event::Finished(Box::new(outcome.clone())));
                outcome
            })?
        };

        Ok(Session { id, started_at, stop, finished, latest, handle })
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    /// Start time of the observation (RFC 3339, UTC).
    pub fn started_at(&self) -> &str {
        &self.started_at
    }

    /// Most recent status; `None` before the first spectrum.
    pub fn latest(&self) -> Option<Update> {
        self.latest.lock().ok().and_then(|guard| guard.clone())
    }

    /// Whether the recording has ended on its own (limit reached or error).
    pub fn is_finished(&self) -> bool {
        self.finished.load(Ordering::SeqCst)
    }

    /// Requests a stop and blocks until the observation is closed.
    pub fn stop(self) -> Outcome {
        self.stop.store(true, Ordering::SeqCst);
        self.wait()
    }

    /// Blocks until the recording ends on its own.
    pub fn wait(self) -> Outcome {
        self.handle.join().unwrap_or_else(|_| Outcome {
            meta: None,
            reason: StopReason::WriteError,
            error: Some("The recording thread ended unexpectedly.".into()),
        })
    }
}

fn record(
    mut source: Box<dyn SpectrumSource>,
    mut writer: Writer,
    limits: Limits,
    stop: &AtomicBool,
    latest: &Mutex<Option<Update>>,
    on_event: &dyn Fn(Event),
) -> Outcome {
    let format = source.format();
    let per_spectrum = format.bytes_per_spectrum();
    let step = (limits.time_scale > 0.0).then(|| Duration::from_secs_f64(format.integration_s / limits.time_scale));
    let began = Instant::now();

    let mut reason = StopReason::Requested;
    let mut error = None;

    loop {
        if stop.load(Ordering::SeqCst) {
            break;
        }
        if limits.max_spectra.is_some_and(|max| writer.count() >= max) {
            reason = StopReason::DurationReached;
            break;
        }
        if writer.bytes_written() + per_spectrum > limits.max_bytes {
            reason = StopReason::SizeLimit;
            break;
        }

        // Spectrum k becomes available at the end of its integration, t = (k + 1)·step.
        if let Some(step) = step {
            let ready_at = began + step.mul_f64((writer.count() + 1) as f64);
            if !sleep_until(ready_at, stop) {
                break;
            }
        }

        let spectrum = match source.next_spectrum() {
            Ok(integration) => integration.mean,
            Err(message) => {
                reason = StopReason::SourceError;
                error = Some(message);
                break;
            }
        };
        match writer.append(&spectrum) {
            Ok(()) => {}
            Err(bad @ StoreError::BadSpectrum(_)) => {
                reason = StopReason::SourceError;
                error = Some(bad.to_string());
                break;
            }
            Err(other) => {
                reason = StopReason::WriteError;
                error = Some(other.to_string());
                break;
            }
        }

        let count = writer.count();
        let update = Update {
            spectrum_count: count,
            elapsed_s: count as f64 * format.integration_s,
            bytes_written: writer.bytes_written(),
            relative_noise: format.relative_noise(count),
            last: spectrum,
            mean: writer.mean(),
        };
        if let Ok(mut guard) = latest.lock() {
            *guard = Some(update.clone());
        }
        on_event(Event::Update(update));
    }

    let meta = match writer.finish() {
        Ok(meta) => Some(meta),
        Err(StoreError::Empty) => {
            error.get_or_insert_with(|| StoreError::Empty.to_string());
            None
        }
        Err(failure) => {
            reason = StopReason::WriteError;
            error = Some(failure.to_string());
            None
        }
    };
    Outcome { meta, reason, error }
}

/// Sleeps until `deadline`; returns `false` early on a stop request.
fn sleep_until(deadline: Instant, stop: &AtomicBool) -> bool {
    loop {
        if stop.load(Ordering::SeqCst) {
            return false;
        }
        let now = Instant::now();
        if now >= deadline {
            return true;
        }
        thread::sleep((deadline - now).min(STOP_POLL));
    }
}

#[cfg(test)]
#[path = "session_tests.rs"]
mod tests;
