//! Device-specific settings: observing site, hardware description and device name. Stored in a JSON file.

use std::fs;
use std::io;
use std::path::Path;

use rt_core::observation::{Hardware, ObservationSetup, Site};
use rt_core::validation::FieldError;
use serde::{Deserialize, Serialize};

use crate::store::write_atomic;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub site: Site,
    pub hardware: Hardware,
    pub device_name: String,
}

impl Settings {
    pub fn defaults(device_name: &str) -> Self {
        Self { site: Site::default(), hardware: Hardware::default(), device_name: device_name.to_string() }
    }

    /// Applies the same rules as the observation setup.
    pub fn validate(&self) -> Vec<FieldError> {
        ObservationSetup {
            site: self.site,
            hardware: self.hardware.clone(),
            device_name: self.device_name.clone(),
            ..ObservationSetup::default()
        }
        .validate()
    }
}

/// Reads the settings. Returns the defaults if the file is missing or unreadable.
pub fn load(path: &Path, default_device_name: &str) -> Settings {
    fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_else(|| Settings::defaults(default_device_name))
}

/// Writes the settings; creates the parent folder if needed.
pub fn save(path: &Path, settings: &Settings) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_vec_pretty(settings).map_err(io::Error::other)?;
    write_atomic(path, &json)
}

#[cfg(test)]
#[path = "settings_tests.rs"]
mod tests;
