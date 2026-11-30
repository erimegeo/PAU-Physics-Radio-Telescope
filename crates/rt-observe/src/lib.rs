//! Observation recording: takes spectra from a source and writes them to the local observation folder.
//!
//! This crate uses files and the clock but does not depend on the UI or Tauri. The desktop app
//! uses it behind its commands; a headless recorder can be written with the same crate.
//!
//! Local layout: each observation is a `<root>/<uuid>/` folder containing `meta.json` and `spectra.f32le`.

pub mod session;
pub mod settings;
pub mod store;

pub use session::{Event, Limits, MAX_UPLOAD_BYTES, Outcome, Session, StopReason, Update};
pub use settings::Settings;
pub use store::{Draft, LocalList, LocalObservation, Store, StoreError, SyncState, Writer};
