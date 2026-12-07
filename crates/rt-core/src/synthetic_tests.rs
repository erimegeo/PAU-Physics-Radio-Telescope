use super::*;
use crate::constants::HI_REST_HZ;
use crate::spectrum::{RunningMean, SourceKind, SpectrumSource, Unit};

fn stats(values: &[f64]) -> (f64, f64) {
    let n = values.len() as f64;
    let mean = values.iter().sum::<f64>() / n;
    let variance = values.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / (n - 1.0);
    (mean, variance.sqrt())
}

fn fields(errors: &[FieldError]) -> Vec<&str> {
    errors.iter().map(|e| e.field.as_str()).collect()
}

fn single_line(center_frequency_hz: f64) -> SyntheticSource {
    SyntheticSource::new(SyntheticParams {
        center_frequency_hz,
        components: vec![HiComponent { amplitude_k: 30.0, offset_hz: 20_000.0, fwhm_hz: 110_000.0 }],
        ..SyntheticParams::default()
    })
    .unwrap()
}

fn peak_channel(source: &SyntheticSource) -> u32 {
    let format = source.format();
    (0..format.channels)
        .max_by(|a, b| {
            let ta = source.sky_temperature_k(format.channel_frequency_hz(*a));
            let tb = source.sky_temperature_k(format.channel_frequency_hz(*b));
            ta.partial_cmp(&tb).unwrap()
        })
        .unwrap()
}

#[test]
fn defaults_match_the_plan() {
    let p = SyntheticParams::default();
    assert_eq!(p.center_frequency_hz, 1_420_405_000.0);
    assert_eq!(p.sample_rate_hz, 2_400_000.0);
    assert_eq!(p.channels, 2048);
    assert_eq!(p.integration_s, 1.0);
    assert_eq!(p.system_temperature_k, 150.0);
    assert_eq!(
        p.components,
        vec![
            HiComponent { amplitude_k: 30.0, offset_hz: 20_000.0, fwhm_hz: 110_000.0 },
            HiComponent { amplitude_k: 12.0, offset_hz: -230_000.0, fwhm_hz: 70_000.0 },
        ]
    );
    assert!(p.validate().is_empty());
}

#[test]
fn source_reports_kind_and_format() {
    let source = SyntheticSource::new(SyntheticParams::default()).unwrap();
    assert_eq!(source.kind(), SourceKind::Synthetic);
    let format = source.format();
    assert_eq!(format.unit, Unit::Raw);
    assert_eq!(format.channels, 2048);
    assert_eq!(format.sample_rate_hz, 2_400_000.0);
    assert_eq!(format.center_frequency_hz, 1_420_405_000.0);
    assert_eq!(format.integration_s, 1.0);
    assert_eq!(source.expected().len(), 2048);
}

#[test]
fn noise_matches_radiometer_equation() {
    let mut source = SyntheticSource::new(SyntheticParams::default()).unwrap();
    let expected = source.expected().to_vec();
    let mut residuals = Vec::with_capacity(200 * expected.len());
    for _ in 0..200 {
        let spectrum = source.next_spectrum().unwrap().mean;
        assert_eq!(spectrum.len(), expected.len());
        for (value, model) in spectrum.iter().zip(&expected) {
            residuals.push(f64::from(*value) / model - 1.0);
        }
    }
    let (mean, deviation) = stats(&residuals);
    let predicted = 1.0 / (2_400_000.0_f64 / 2048.0 * 1.0).sqrt();
    assert!((deviation / predicted - 1.0).abs() < 0.02, "deviation {deviation}, expected {predicted}");
    assert!(mean.abs() < 0.0005, "mean {mean}");
}

#[test]
fn averaging_reduces_noise() {
    let mut source = SyntheticSource::new(SyntheticParams::default()).unwrap();
    let expected = source.expected().to_vec();
    let mut mean = RunningMean::new(expected.len());
    for _ in 0..100 {
        mean.add(&source.next_spectrum().unwrap().mean);
    }
    let residuals: Vec<f64> =
        mean.mean().iter().zip(&expected).map(|(value, model)| f64::from(*value) / model - 1.0).collect();
    let (_, deviation) = stats(&residuals);
    let predicted = source.format().relative_noise(100);
    assert!((deviation / predicted - 1.0).abs() < 0.10, "deviation {deviation}, expected {predicted}");
}

#[test]
fn spectra_are_finite_and_positive() {
    let mut source = SyntheticSource::new(SyntheticParams::default()).unwrap();
    for _ in 0..20 {
        assert!(source.next_spectrum().unwrap().mean.iter().all(|v| v.is_finite() && *v > 0.0));
    }
}

#[test]
fn same_seed_repeats() {
    let mut a = SyntheticSource::new(SyntheticParams { seed: 42, ..SyntheticParams::default() }).unwrap();
    let mut b = SyntheticSource::new(SyntheticParams { seed: 42, ..SyntheticParams::default() }).unwrap();
    for _ in 0..3 {
        assert_eq!(a.next_spectrum().unwrap().mean, b.next_spectrum().unwrap().mean);
    }
}

#[test]
fn different_seed_differs() {
    let mut a = SyntheticSource::new(SyntheticParams { seed: 1, ..SyntheticParams::default() }).unwrap();
    let mut b = SyntheticSource::new(SyntheticParams { seed: 2, ..SyntheticParams::default() }).unwrap();
    assert_ne!(a.next_spectrum().unwrap().mean, b.next_spectrum().unwrap().mean);
}

#[test]
fn line_sits_at_rest_frequency_plus_offset() {
    let source = single_line(1_420_405_000.0);
    let format = source.format();
    let line = HI_REST_HZ + 20_000.0;
    let nearest = ((line - format.channel_frequency_hz(0)) / format.channel_width_hz()).round() as u32;
    assert_eq!(peak_channel(&source), nearest);
    assert!((source.sky_temperature_k(line) - 30.0).abs() < 1e-9);
    // Half maximum at ±FWHM/2 = ±55 kHz from the line center.
    assert!((source.sky_temperature_k(line + 55_000.0) - 15.0).abs() < 1e-9);
    assert!((source.sky_temperature_k(line - 55_000.0) - 15.0).abs() < 1e-9);
}

#[test]
fn line_moves_when_tuned_away() {
    let source = single_line(1_420_000_000.0);
    let format = source.format();
    let offset_from_center = format.channel_frequency_hz(peak_channel(&source)) - 1_420_000_000.0;
    // ν_HI − ν_c = 405.752 kHz, plus the 20 kHz component offset.
    assert!((offset_from_center - 425_751.768).abs() <= format.channel_width_hz());
}

#[test]
fn expected_is_bandpass_times_system_plus_sky() {
    let source = SyntheticSource::new(SyntheticParams::default()).unwrap();
    let format = source.format();
    for k in [0u32, 500, 1024, 2047] {
        let x = (f64::from(k) - 1024.0) / 1024.0;
        let model = bandpass(x) * (150.0 + source.sky_temperature_k(format.channel_frequency_hz(k)));
        assert!((source.expected()[k as usize] - model).abs() < 1e-9);
    }
}

#[test]
fn bandpass_shape() {
    assert!((0.9..=1.1).contains(&bandpass(0.0)));
    assert!(bandpass(1.0) < 0.3);
    assert!(bandpass(-1.0) < 0.3);
    for i in -100..=100 {
        let x = f64::from(i) / 100.0;
        assert!(bandpass(x) > 0.0);
    }
}

#[test]
fn invalid_params_are_reported() {
    let params = SyntheticParams {
        channels: 0,
        integration_s: 0.01,
        system_temperature_k: -1.0,
        components: vec![HiComponent { amplitude_k: 1.0, offset_hz: 0.0, fwhm_hz: 0.0 }],
        ..SyntheticParams::default()
    };
    let errors = params.validate();
    assert_eq!(
        fields(&errors),
        ["synthetic.channels", "synthetic.integrationS", "synthetic.systemTemperatureK", "synthetic.components"]
    );
    assert!(SyntheticSource::new(params).is_err());
}

#[test]
fn non_finite_and_out_of_range_values_are_rejected() {
    let params = SyntheticParams {
        center_frequency_hz: f64::NAN,
        sample_rate_hz: 1.0,
        channels: 100_000,
        components: (0..9).map(|_| HiComponent { amplitude_k: 1.0, offset_hz: 0.0, fwhm_hz: 1e4 }).collect(),
        ..SyntheticParams::default()
    };
    assert_eq!(
        fields(&params.validate()),
        ["synthetic.centerFrequencyHz", "synthetic.sampleRateHz", "synthetic.channels", "synthetic.components"]
    );
}

#[test]
fn too_short_integration_is_rejected() {
    // 2.4 MHz / 16384 = 146.5 Hz; with 0.1 s, Δν·t = 14.6.
    let params = SyntheticParams { channels: 16384, integration_s: 0.1, ..SyntheticParams::default() };
    let errors = params.validate();
    assert_eq!(fields(&errors), ["synthetic.integrationS"]);
    // Same channel count with t = 1 s: Δν·t = 146.5, valid.
    assert!(SyntheticParams { channels: 16384, ..SyntheticParams::default() }.validate().is_empty());
}

#[test]
fn json_keys_match_the_typescript_types() {
    let value = serde_json::to_value(SyntheticParams::default()).unwrap();
    for key in
        ["centerFrequencyHz", "sampleRateHz", "channels", "integrationS", "systemTemperatureK", "components", "seed"]
    {
        assert!(value.get(key).is_some(), "missing key: {key}");
    }
    for key in ["amplitudeK", "offsetHz", "fwhmHz"] {
        assert!(value["components"][0].get(key).is_some(), "missing key: {key}");
    }
    let back: SyntheticParams = serde_json::from_value(value).unwrap();
    assert_eq!(back, SyntheticParams::default());
}
