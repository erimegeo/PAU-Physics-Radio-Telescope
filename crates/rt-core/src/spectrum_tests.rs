use super::*;

fn format() -> SpectrumFormat {
    SpectrumFormat {
        center_frequency_hz: 1_420_405_000.0,
        sample_rate_hz: 2_400_000.0,
        channels: 2048,
        integration_s: 1.0,
        unit: Unit::Raw,
    }
}

#[test]
fn channel_axis_is_centered() {
    let f = format();
    assert_eq!(f.channel_width_hz(), 1171.875);
    assert_eq!(f.channel_frequency_hz(1024), 1_420_405_000.0);
    assert_eq!(f.channel_frequency_hz(0), 1_420_405_000.0 - 1_200_000.0);
    assert_eq!(f.channel_frequency_hz(2047), 1_420_405_000.0 + 1_200_000.0 - 1171.875);
    assert_eq!(f.bytes_per_spectrum(), 8192);
}

#[test]
fn relative_noise_follows_radiometer_equation() {
    let f = format();
    // 1/√(Δν·t) = 1/√1171.875
    assert!((f.relative_noise(1) - 0.029212).abs() < 1e-6);
    assert!((f.relative_noise(100) - f.relative_noise(1) / 10.0).abs() < 1e-12);
    assert!(f.relative_noise(0).is_infinite());
}

#[test]
fn running_mean_averages() {
    let mut mean = RunningMean::new(3);
    assert_eq!(mean.count(), 0);
    assert_eq!(mean.mean(), vec![0.0, 0.0, 0.0]);
    mean.add(&[1.0, 2.0, 3.0]);
    mean.add(&[3.0, 4.0, 5.0]);
    assert_eq!(mean.count(), 2);
    assert_eq!(mean.mean(), vec![2.0, 3.0, 4.0]);
}

#[test]
fn preview_block_averages() {
    let ramp: Vec<f32> = (0..2048u16).map(f32::from).collect();

    let full = preview(&ramp, MAX_PREVIEW_POINTS);
    assert_eq!(full.len(), 256);
    assert_eq!(full[0], 3.5); // mean of 0..8
    assert_eq!(full[255], 2043.5);

    assert_eq!(preview(&ramp[..300], 256).len(), 150);
    assert_eq!(preview(&ramp[..100], 256), ramp[..100].to_vec());

    let odd = preview(&ramp[..257], 256);
    assert_eq!(odd.len(), 129);
    assert_eq!(odd[128], 256.0); // the last block holds a single value

    assert!(preview(&[], 256).is_empty());
}

#[test]
fn json_names_are_lowercase() {
    let value = serde_json::to_value(format()).unwrap();
    assert_eq!(value["centerFrequencyHz"], 1_420_405_000.0);
    assert_eq!(value["sampleRateHz"], 2_400_000.0);
    assert_eq!(value["channels"], 2048);
    assert_eq!(value["integrationS"], 1.0);
    assert_eq!(value["unit"], "raw");
    assert_eq!(serde_json::to_value(Unit::Kelvin).unwrap(), "kelvin");
    assert_eq!(serde_json::to_value(SourceKind::Synthetic).unwrap(), "synthetic");
    assert_eq!(serde_json::to_value(SourceKind::Sdr).unwrap(), "sdr");
    assert_eq!(serde_json::to_value(SourceKind::File).unwrap(), "file");
    let back: SpectrumFormat = serde_json::from_value(value).unwrap();
    assert_eq!(back, format());
}
