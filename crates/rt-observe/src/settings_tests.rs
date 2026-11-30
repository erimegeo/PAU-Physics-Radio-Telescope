use rt_core::observation::{Hardware, Site};

use super::*;

#[test]
fn missing_file_gives_defaults() {
    let dir = tempfile::tempdir().unwrap();
    let settings = load(&dir.path().join("settings.json"), "lab-mac");
    assert_eq!(settings.site, Site::default());
    assert_eq!(settings.hardware, Hardware::default());
    assert_eq!(settings.device_name, "lab-mac");
}

#[test]
fn settings_round_trip() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sub").join("settings.json");
    let settings = Settings {
        site: Site { latitude_deg: 37.74, longitude_deg: 29.1, height_m: 420.0 },
        hardware: Hardware { dish: "3 m, f/D 0,40".into(), sdr: "RTL-SDR Blog V4".into(), ..Hardware::default() },
        device_name: "café".into(),
    };
    save(&path, &settings).unwrap();
    assert_eq!(load(&path, "other"), settings);

    let value: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(value["site"]["latitudeDeg"], 37.74);
    assert_eq!(value["hardware"]["sdr"], "RTL-SDR Blog V4");
    assert_eq!(value["deviceName"], "café");
}

#[test]
fn corrupt_settings_fall_back_to_defaults() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    std::fs::write(&path, "{ corrupt").unwrap();
    assert_eq!(load(&path, "mac"), Settings::defaults("mac"));
}

#[test]
fn invalid_settings_are_reported() {
    let mut settings = Settings::defaults("mac");
    assert!(settings.validate().is_empty());
    settings.site.latitude_deg = 120.0;
    settings.device_name = "a".repeat(81);
    let fields: Vec<String> = settings.validate().into_iter().map(|e| e.field).collect();
    assert_eq!(fields, ["site.latitudeDeg", "deviceName"]);
}
