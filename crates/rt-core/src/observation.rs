//! Observation metadata: the observing setup and the record stored with each observation.
//!
//! The same types define the local `meta.json` file and the `observations` row on the server.
//! Times are UTC strings in RFC 3339 format, supplied by the caller.

use serde::{Deserialize, Serialize};

use crate::spectrum::{SourceKind, SpectrumFormat};
use crate::synthetic::SyntheticParams;
use crate::validation::FieldError;

/// Schema version of `meta.json`.
pub const SCHEMA_VERSION: u32 = 2;

/// Length limits of the text fields (characters); identical to the server-side checks.
pub const MAX_TARGET_NAME: usize = 120;
pub const MAX_NOTES: usize = 4000;
pub const MAX_DEVICE_NAME: usize = 80;
pub const MAX_HARDWARE_FIELD: usize = 200;

/// Observing site.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Site {
    /// Latitude (deg), north positive.
    pub latitude_deg: f64,
    /// Longitude (deg), east positive.
    pub longitude_deg: f64,
    /// Height above sea level (m).
    pub height_m: f64,
}

impl Default for Site {
    /// Denizli, approximate coordinates and height (U). Placeholder until a site is entered.
    fn default() -> Self {
        Self { latitude_deg: 37.78, longitude_deg: 29.09, height_m: 350.0 }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MountMode {
    /// Transit (drift scan): fixed pointing, the sky drifts through the beam with Earth rotation.
    Fixed,
    /// The dish follows a fixed sky coordinate.
    Tracking,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TargetFrame {
    /// `lon_deg` = right ascension α, `lat_deg` = declination δ (deg).
    Equatorial,
    /// `lon_deg` = galactic longitude l, `lat_deg` = galactic latitude b (deg).
    Galactic,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetCoordinate {
    pub frame: TargetFrame,
    pub lon_deg: f64,
    pub lat_deg: f64,
}

/// Dish pointing. In fixed mode the sky coordinate of each spectrum follows from azimuth,
/// elevation, site and time.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pointing {
    pub mode: MountMode,
    /// Azimuth (deg), measured from north through east.
    pub azimuth_deg: f64,
    /// Elevation above the horizon (deg).
    pub elevation_deg: f64,
    /// Target coordinate; present only in tracking mode.
    pub target: Option<TargetCoordinate>,
}

impl Default for Pointing {
    fn default() -> Self {
        Self { mode: MountMode::Fixed, azimuth_deg: 180.0, elevation_deg: 45.0, target: None }
    }
}

/// Free-text description of the receiving chain.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Hardware {
    pub dish: String,
    /// Dish diameter (m); sets the beam width shown by the live screen.
    pub dish_diameter_m: f64,
    /// Focal length over diameter; the beam and gain model use it.
    pub f_over_d: f64,
    /// RMS surface error (mm).
    pub surface_rms_mm: f64,
    /// Aperture efficiency (0, 1].
    pub aperture_efficiency: f64,
    /// Main-beam efficiency (0, 1], used to convert antenna to brightness temperature.
    pub main_beam_efficiency: f64,
    pub feed: String,
    pub lna: String,
    pub sdr: String,
    pub gain: String,
}

/// Diameter assumed for files and settings written before the field existed (m).
pub const DEFAULT_DISH_DIAMETER_M: f64 = 4.0;
/// Dish defaults for files and settings written before these fields existed.
pub const DEFAULT_F_OVER_D: f64 = 0.40;
pub const DEFAULT_SURFACE_RMS_MM: f64 = 8.0;
pub const DEFAULT_APERTURE_EFFICIENCY: f64 = 0.55;
pub const DEFAULT_MAIN_BEAM_EFFICIENCY: f64 = 0.7;

impl Default for Hardware {
    fn default() -> Self {
        Self {
            dish: String::new(),
            dish_diameter_m: DEFAULT_DISH_DIAMETER_M,
            f_over_d: DEFAULT_F_OVER_D,
            surface_rms_mm: DEFAULT_SURFACE_RMS_MM,
            aperture_efficiency: DEFAULT_APERTURE_EFFICIENCY,
            main_beam_efficiency: DEFAULT_MAIN_BEAM_EFFICIENCY,
            feed: String::new(),
            lna: String::new(),
            sdr: String::new(),
            gain: String::new(),
        }
    }
}

/// Observation parameters entered before a recording starts.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObservationSetup {
    pub target_name: String,
    pub notes: String,
    pub site: Site,
    pub pointing: Pointing,
    pub hardware: Hardware,
    pub device_name: String,
    /// Off-source reference recording (for the bandpass); stored in `meta.reference`.
    #[serde(default)]
    pub reference: bool,
}

/// Mid time of spectrum `index` of a recording whose first integration starts at `start_unix_s`
/// (Unix s): start + (index + ½)·t. The synthetic source and the processing both use it.
pub fn spectrum_time_unix_s(start_unix_s: f64, index: u64, integration_s: f64) -> f64 {
    start_unix_s + (index as f64 + 0.5) * integration_s
}

fn too_long(text: &str, limit: usize) -> bool {
    text.chars().count() > limit
}

fn in_range(value: f64, low: f64, high: f64) -> bool {
    value.is_finite() && (low..=high).contains(&value)
}

/// Finite angle in [0, 360).
fn is_full_circle(value: f64) -> bool {
    value.is_finite() && (0.0..360.0).contains(&value)
}

impl ObservationSetup {
    /// One error per invalid field, keyed by JSON path (e.g. `site.latitudeDeg`).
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
        let hw = &self.hardware;
        if !in_range(hw.f_over_d, 0.20, 1.00) {
            errors.push(FieldError::new("hardware.fOverD", "f/D must be between 0.20 and 1.00."));
        }
        if !(hw.surface_rms_mm.is_finite() && hw.surface_rms_mm >= 0.0) {
            errors.push(FieldError::new("hardware.surfaceRmsMm", "Surface error must be zero or more millimeters."));
        }
        for (field, value, what) in [
            ("hardware.apertureEfficiency", hw.aperture_efficiency, "Aperture efficiency"),
            ("hardware.mainBeamEfficiency", hw.main_beam_efficiency, "Main-beam efficiency"),
        ] {
            if !(value.is_finite() && value > 0.0 && value <= 1.0) {
                errors.push(FieldError::new(field, format!("{what} must be above 0 and at most 1.")));
            }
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

        if !in_range(self.hardware.dish_diameter_m, 0.3, 100.0) {
            errors.push(FieldError::new("hardware.dishDiameterM", "Dish diameter must be between 0.3 and 100 meters."));
        }

        if too_long(&self.device_name, MAX_DEVICE_NAME) {
            errors.push(FieldError::new("deviceName", "Device name can be at most 80 characters."));
        }

        errors
    }
}

/// Interference summary of a recording (local only).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RfiSummary {
    /// Flagged channels divided by all channels over the whole recording.
    pub flagged_fraction: f64,
    /// Number of bursts; consecutive burst spectra count as one.
    pub bursts: u32,
    /// Recording time of the last burst spectrum (s).
    pub last_burst_s: Option<f64>,
    /// Frequencies of channels found to carry a steady line (Hz).
    pub steady_lines_hz: Vec<f64>,
}

/// Metadata of a completed observation, stored locally as `meta.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObservationMeta {
    pub schema_version: u32,
    /// UUID assigned on the device; also the ID of the server row.
    pub id: String,
    /// Start of the first integration (UTC).
    pub started_at: String,
    /// `started_at + spectrum_count · integration_s` (UTC).
    pub ended_at: String,
    pub target_name: String,
    pub notes: String,
    pub site: Site,
    pub pointing: Pointing,
    pub format: SpectrumFormat,
    pub spectrum_count: u64,
    pub source: SourceKind,
    /// Parameters of the synthetic source, sufficient to reproduce the data; `None` otherwise.
    pub synthetic: Option<SyntheticParams>,
    pub hardware: Hardware,
    pub device_name: String,
    pub app_version: String,
    /// File name of the spectra within the observation folder.
    pub spectra_file: String,
    /// SHA-256 digest of the spectrum file, lowercase hex.
    pub spectra_sha256: String,
    /// Mean spectrum block-averaged to at most 256 points.
    pub preview: Vec<f32>,
    /// Set when the recording was not closed normally and was recovered afterwards.
    #[serde(default)]
    pub interrupted: bool,
    /// Rest frequency of the line being observed (Hz); local only.
    #[serde(default)]
    pub rest_frequency_hz: Option<f64>,
    /// Last max-hold spectrum, full channel count; local only.
    #[serde(default)]
    pub max_hold: Option<Vec<f32>>,
    /// Interference summary; local only.
    #[serde(default)]
    pub rfi: Option<RfiSummary>,
    /// Reference (off-source) observation; local only.
    #[serde(default)]
    pub reference: bool,
}

#[cfg(test)]
#[path = "observation_tests.rs"]
mod tests;
