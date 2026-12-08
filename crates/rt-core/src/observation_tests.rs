use super::*;
use crate::spectrum::{SourceKind, SpectrumFormat, Unit};

fn fields(errors: &[FieldError]) -> Vec<&str> {
    errors.iter().map(|e| e.field.as_str()).collect()
}

fn sample_meta() -> ObservationMeta {
    ObservationMeta {
        schema_version: SCHEMA_VERSION,
        id: "3f2b8c1e-7a4d-4e0b-9c55-0a1b2c3d4e5f".into(),
        started_at: "2026-11-27T19:00:00Z".into(),
        ended_at: "2026-11-27T19:00:03Z".into(),
        target_name: "Cygnus, l = 80°".into(),
        notes: "test".into(),
        site: Site::default(),
        pointing: Pointing::default(),
        format: SpectrumFormat {
            center_frequency_hz: 1_420_405_000.0,
            sample_rate_hz: 2_400_000.0,
            channels: 2048,
            integration_s: 1.0,
            unit: Unit::Raw,
        },
        spectrum_count: 3,
        source: SourceKind::Synthetic,
        synthetic: Some(crate::synthetic::SyntheticParams::default()),
        hardware: Hardware::default(),
        device_name: "lab-mac".into(),
        app_version: "0.1.0".into(),
        spectra_file: "spectra.f32le".into(),
        spectra_sha256: "0".repeat(64),
        preview: vec![1.0, 2.0],
        interrupted: false,
        rest_frequency_hz: None,
        max_hold: None,
        rfi: None,
        reference: false,
    }
}

#[test]
fn default_setup_is_valid() {
    let setup = ObservationSetup::default();
    assert!(setup.validate().is_empty());
    assert_eq!(setup.site, Site { latitude_deg: 37.78, longitude_deg: 29.09, height_m: 350.0 });
    assert_eq!(setup.pointing.mode, MountMode::Fixed);
    assert!(setup.pointing.target.is_none());
}

#[test]
fn out_of_range_pointing_is_reported() {
    let mut setup = ObservationSetup::default();
    setup.site.latitude_deg = 100.0;
    setup.pointing.azimuth_deg = 360.0;
    setup.pointing.elevation_deg = 91.0;
    assert_eq!(fields(&setup.validate()), ["site.latitudeDeg", "pointing.azimuthDeg", "pointing.elevationDeg"]);
}

#[test]
fn boundary_values_are_accepted() {
    let mut setup = ObservationSetup {
        site: Site { latitude_deg: -90.0, longitude_deg: 180.0, height_m: -500.0 },
        pointing: Pointing { azimuth_deg: 0.0, elevation_deg: 90.0, ..Pointing::default() },
        ..ObservationSetup::default()
    };
    assert!(setup.validate().is_empty());
    setup.pointing.azimuth_deg = 359.999;
    setup.pointing.elevation_deg = 0.0;
    assert!(setup.validate().is_empty());
}

#[test]
fn tracking_requires_target() {
    let mut setup = ObservationSetup::default();
    setup.pointing.mode = MountMode::Tracking;
    assert_eq!(fields(&setup.validate()), ["pointing.target"]);

    setup.pointing.target = Some(TargetCoordinate { frame: TargetFrame::Galactic, lon_deg: 80.0, lat_deg: 0.0 });
    assert!(setup.validate().is_empty());

    setup.pointing.target = Some(TargetCoordinate { frame: TargetFrame::Equatorial, lon_deg: 360.0, lat_deg: 95.0 });
    assert_eq!(fields(&setup.validate()), ["pointing.target.lonDeg", "pointing.target.latDeg"]);
}

#[test]
fn fixed_rejects_target() {
    let mut setup = ObservationSetup::default();
    setup.pointing.target = Some(TargetCoordinate { frame: TargetFrame::Galactic, lon_deg: 80.0, lat_deg: 0.0 });
    assert_eq!(fields(&setup.validate()), ["pointing.target"]);
}

#[test]
fn long_text_is_rejected() {
    // The limit counts characters, not bytes: 120 × "é" is 240 bytes in UTF-8.
    let mut setup = ObservationSetup { target_name: "é".repeat(MAX_TARGET_NAME), ..ObservationSetup::default() };
    assert!(setup.validate().is_empty());

    setup.target_name = "é".repeat(MAX_TARGET_NAME + 1);
    setup.notes = "a".repeat(MAX_NOTES + 1);
    setup.device_name = "a".repeat(MAX_DEVICE_NAME + 1);
    setup.hardware.sdr = "a".repeat(MAX_HARDWARE_FIELD + 1);
    assert_eq!(fields(&setup.validate()), ["targetName", "notes", "hardware.sdr", "deviceName"]);
}

#[test]
fn non_finite_is_rejected() {
    let mut setup = ObservationSetup::default();
    setup.site.longitude_deg = f64::NAN;
    setup.site.height_m = f64::INFINITY;
    setup.pointing.azimuth_deg = f64::NAN;
    assert_eq!(fields(&setup.validate()), ["site.longitudeDeg", "site.heightM", "pointing.azimuthDeg"]);
}

#[test]
fn meta_json_shape() {
    let meta = sample_meta();
    let value = serde_json::to_value(&meta).unwrap();
    assert_eq!(value["schemaVersion"], 2);
    assert_eq!(value["startedAt"], "2026-11-27T19:00:00Z");
    assert_eq!(value["endedAt"], "2026-11-27T19:00:03Z");
    assert_eq!(value["targetName"], "Cygnus, l = 80°");
    assert_eq!(value["site"]["latitudeDeg"], 37.78);
    assert_eq!(value["pointing"]["mode"], "fixed");
    assert_eq!(value["pointing"]["azimuthDeg"], 180.0);
    assert!(value["pointing"]["target"].is_null());
    assert_eq!(value["format"]["centerFrequencyHz"], 1_420_405_000.0);
    assert_eq!(value["spectrumCount"], 3);
    assert_eq!(value["source"], "synthetic");
    assert_eq!(value["synthetic"]["systemTemperatureK"], 150.0);
    assert_eq!(value["hardware"]["lna"], "");
    assert_eq!(value["deviceName"], "lab-mac");
    assert_eq!(value["appVersion"], "0.1.0");
    assert_eq!(value["spectraFile"], "spectra.f32le");
    assert_eq!(value["spectraSha256"].as_str().unwrap().len(), 64);
    assert_eq!(value["interrupted"], false);
    assert_eq!(value["reference"], false);
    assert!(value["rfi"].is_null() && value["maxHold"].is_null() && value["restFrequencyHz"].is_null());
    let back: ObservationMeta = serde_json::from_value(value).unwrap();
    assert_eq!(back, meta);
}

#[test]
fn tracking_target_json_shape() {
    let target = TargetCoordinate { frame: TargetFrame::Equatorial, lon_deg: 83.6, lat_deg: 22.0 };
    let value = serde_json::to_value(target).unwrap();
    assert_eq!(value["frame"], "equatorial");
    assert_eq!(value["lonDeg"], 83.6);
    assert_eq!(value["latDeg"], 22.0);
    assert_eq!(serde_json::to_value(MountMode::Tracking).unwrap(), "tracking");
    assert_eq!(serde_json::to_value(TargetFrame::Galactic).unwrap(), "galactic");
}

#[test]
fn dish_diameter_defaults_and_is_validated() {
    let old: Hardware = serde_json::from_str(r#"{"dish":"3 m","sdr":"x"}"#).unwrap();
    assert_eq!(old.dish_diameter_m, 4.0);
    let mut setup = ObservationSetup::default();
    for bad in [0.29, 100.1, f64::NAN] {
        setup.hardware.dish_diameter_m = bad;
        assert_eq!(fields(&setup.validate()), ["hardware.dishDiameterM"]);
    }
    setup.hardware.dish_diameter_m = 0.3;
    assert!(setup.validate().is_empty());
}

#[test]
fn old_hardware_json_gets_dish_defaults() {
    let old: Hardware =
        serde_json::from_str(r#"{"dish":"","dishDiameterM":3,"feed":"","lna":"","sdr":"","gain":""}"#).unwrap();
    assert_eq!(old.f_over_d, 0.40);
    assert_eq!(old.surface_rms_mm, 8.0);
    assert_eq!(old.aperture_efficiency, 0.55);
    assert_eq!(old.main_beam_efficiency, 0.7);
    assert_eq!(old.dish_diameter_m, 3.0);
}

#[test]
fn validate_rejects_out_of_range_dish_specs() {
    type Set = fn(&mut Hardware, f64);
    let cases: [(&str, Set, [f64; 2]); 4] = [
        ("hardware.fOverD", |h, v| h.f_over_d = v, [0.19, 1.01]),
        ("hardware.surfaceRmsMm", |h, v| h.surface_rms_mm = v, [-1.0, f64::NAN]),
        ("hardware.apertureEfficiency", |h, v| h.aperture_efficiency = v, [0.0, 1.01]),
        ("hardware.mainBeamEfficiency", |h, v| h.main_beam_efficiency = v, [0.0, 1.01]),
    ];
    assert!(ObservationSetup::default().validate().is_empty());
    for (field, set, bad) in cases {
        for value in bad {
            let mut setup = ObservationSetup::default();
            set(&mut setup.hardware, value);
            assert_eq!(fields(&setup.validate()), [field], "{field} = {value}");
        }
    }
}

#[test]
fn dish_and_processing_defaults_share_the_constants() {
    let dish = crate::dish::DishInput::default();
    assert_eq!(dish.f_over_d, DEFAULT_F_OVER_D);
    assert_eq!(dish.surface_rms_mm, DEFAULT_SURFACE_RMS_MM);
    assert_eq!(dish.aperture_efficiency, DEFAULT_APERTURE_EFFICIENCY);
    assert_eq!(crate::processing::Params::default().eta, DEFAULT_MAIN_BEAM_EFFICIENCY);
}
