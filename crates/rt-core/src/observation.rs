//! Observation metadata: the setup the user enters and the record written to disk.
//!
//! These types are the source of both the local `meta.json` file and the `observations` row on the server.
//! Times are UTC strings in RFC 3339 format; this crate does not use the clock.

use serde::{Deserialize, Serialize};

use crate::spectrum::{SourceKind, SpectrumFormat};
use crate::synthetic::SyntheticParams;
use crate::validation::FieldError;

/// Version of the local metadata file.
pub const SCHEMA_VERSION: u32 = 1;

/// Character limits of the text fields. Same as the checks on the server.
pub const MAX_TARGET_NAME: usize = 120;
pub const MAX_NOTES: usize = 4000;
pub const MAX_DEVICE_NAME: usize = 80;
pub const MAX_HARDWARE_FIELD: usize = 200;

/// Observing site.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Site {
    /// Latitude, degrees; north positive.
    pub latitude_deg: f64,
    /// Longitude, degrees; east positive.
    pub longitude_deg: f64,
    /// Height above sea level, meters.
    pub height_m: f64,
}

impl Default for Site {
    /// Denizli. Approximate latitude, longitude and height (unverified); users enter their own site.
    fn default() -> Self {
        Self { latitude_deg: 37.78, longitude_deg: 29.09, height_m: 350.0 }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MountMode {
    /// The dish stays fixed; the sky drifts through the beam as the Earth rotates.
    Fixed,
    /// The dish tracks a sky coordinate.
    Tracking,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TargetFrame {
    /// `lon_deg` is right ascension, `lat_deg` is declination (degrees).
    Equatorial,
    /// `lon_deg` is galactic longitude l, `lat_deg` is galactic latitude b (degrees).
    Galactic,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetCoordinate {
    pub frame: TargetFrame,
    pub lon_deg: f64,
    pub lat_deg: f64,
}

/// Pointing of the dish. In fixed mode the observation is defined by azimuth, elevation and site;
/// the sky coordinate of each spectrum is computed from these and its time.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pointing {
    pub mode: MountMode,
    /// Azimuth, degrees; from north towards east.
    pub azimuth_deg: f64,
    /// Elevation, degrees; up from the horizon.
    pub elevation_deg: f64,
    /// Set only in tracking mode.
    pub target: Option<TargetCoordinate>,
}

impl Default for Pointing {
    fn default() -> Self {
        Self { mode: MountMode::Fixed, azimuth_deg: 180.0, elevation_deg: 45.0, target: None }
    }
}

/// Free-text description of the hardware used in the observation.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Hardware {
    pub dish: String,
    pub feed: String,
    pub lna: String,
    pub sdr: String,
    pub gain: String,
}

/// Information the user gives when starting an observation.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObservationSetup {
    pub target_name: String,
    pub notes: String,
    pub site: Site,
    pub pointing: Pointing,
    pub hardware: Hardware,
    pub device_name: String,
}

fn too_long(text: &str, limit: usize) -> bool {
    text.chars().count() > limit
}

fn in_range(value: f64, low: f64, high: f64) -> bool {
    value.is_finite() && (low..=high).contains(&value)
}

/// 0 ≤ value < 360.
fn is_full_circle(value: f64) -> bool {
    value.is_finite() && (0.0..360.0).contains(&value)
}

impl ObservationSetup {
    /// Returns one error per invalid field. Field names are JSON paths (`site.latitudeDeg`).
    pub fn validate(&self) -> Vec<FieldError> {
        let mut errors = Vec::new();

        if too_long(&self.target_name, MAX_TARGET_NAME) {
            errors.push(FieldError::new("targetName", "Target name can be at most 120 characters."));
        }
        if too_long(&self.notes, MAX_NOTES) {
            errors.push(FieldError::new("notes", "Notes can be at most 4000 characters."));
        }

        if !in_range(self.site.latitude_deg, -90.0, 90.0) {
            errors.push(FieldError::new("site.latitudeDeg", "Latitude must be between −90 and 90 degrees."));
        }
        if !in_range(self.site.longitude_deg, -180.0, 180.0) {
            errors.push(FieldError::new("site.longitudeDeg", "Longitude must be between −180 and 180 degrees."));
        }
        if !in_range(self.site.height_m, -500.0, 9000.0) {
            errors.push(FieldError::new("site.heightM", "Height must be between −500 and 9000 meters."));
        }

        if !is_full_circle(self.pointing.azimuth_deg) {
            errors.push(FieldError::new(
                "pointing.azimuthDeg",
                "Azimuth must be between 0 and 360 degrees (360 excluded).",
            ));
        }
        if !in_range(self.pointing.elevation_deg, 0.0, 90.0) {
            errors.push(FieldError::new("pointing.elevationDeg", "Elevation must be between 0 and 90 degrees."));
        }

        match (self.pointing.mode, &self.pointing.target) {
            (MountMode::Fixed, Some(_)) => {
                errors.push(FieldError::new("pointing.target", "A target coordinate is not allowed in fixed mode."));
            }
            (MountMode::Tracking, None) => {
                errors.push(FieldError::new("pointing.target", "Tracking mode requires a target coordinate."));
            }
            (MountMode::Tracking, Some(target)) => {
                if !is_full_circle(target.lon_deg) {
                    errors.push(FieldError::new(
                        "pointing.target.lonDeg",
                        "Longitude or right ascension must be between 0 and 360 degrees (360 excluded).",
                    ));
                }
                if !in_range(target.lat_deg, -90.0, 90.0) {
                    errors.push(FieldError::new(
                        "pointing.target.latDeg",
                        "Latitude or declination must be between −90 and 90 degrees.",
                    ));
                }
            }
            (MountMode::Fixed, None) => {}
        }

        let hardware = [
            ("hardware.dish", &self.hardware.dish),
            ("hardware.feed", &self.hardware.feed),
            ("hardware.lna", &self.hardware.lna),
            ("hardware.sdr", &self.hardware.sdr),
            ("hardware.gain", &self.hardware.gain),
        ];
        for (field, text) in hardware {
            if too_long(text, MAX_HARDWARE_FIELD) {
                errors.push(FieldError::new(field, "This field can be at most 200 characters."));
            }
        }

        if too_long(&self.device_name, MAX_DEVICE_NAME) {
            errors.push(FieldError::new("deviceName", "Device name can be at most 80 characters."));
        }

        errors
    }
}

/// Metadata of a finished observation. Stored locally as `meta.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObservationMeta {
    pub schema_version: u32,
    /// UUID generated on the device. Also the ID of the row on the server.
    pub id: String,
    /// Start of the first spectrum, UTC.
    pub started_at: String,
    /// `started_at + spectrum_count · integration_s`, UTC.
    pub ended_at: String,
    pub target_name: String,
    pub notes: String,
    pub site: Site,
    pub pointing: Pointing,
    pub format: SpectrumFormat,
    pub spectrum_count: u64,
    pub source: SourceKind,
    /// If the source is synthetic, the parameters needed to reproduce it.
    pub synthetic: Option<SyntheticParams>,
    pub hardware: Hardware,
    pub device_name: String,
    pub app_version: String,
    /// Name of the spectrum file inside the observation folder.
    pub spectra_file: String,
    /// SHA-256 hash of the spectrum file, lowercase hexadecimal.
    pub spectra_sha256: String,
    /// The mean spectrum reduced to at most 256 points.
    pub preview: Vec<f32>,
    /// `true` if the recording was not closed cleanly and was recovered later.
    #[serde(default)]
    pub interrupted: bool,
}

#[cfg(test)]
#[path = "observation_tests.rs"]
mod tests;
