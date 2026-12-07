//! Recording of spectra from a source into the local observation store.
//!
//! Uses the file system and the clock but not Tauri, so the recorder also runs headless.
//!
//! Each observation is a folder `<root>/<uuid>/` holding `meta.json` and `spectra.f32le`.

pub mod rtl_sdr;
pub mod session;
pub mod settings;
pub mod store;

pub use rtl_sdr::{RtlSdrParams, RtlSdrSource};
pub use session::{Event, Limits, MAX_UPLOAD_BYTES, Outcome, Session, StopReason, Update};
pub use settings::Settings;
pub use store::{Draft, Invalidation, LocalList, LocalObservation, Store, StoreError, SyncState, Writer};
