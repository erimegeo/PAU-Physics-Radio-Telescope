use rt_core::spectrum::{Integration, SpectrumFormat, SpectrumSource, Unit, pack_flags};
use rt_core::synthetic::{HiComponent, RfiInjection, SyntheticParams, SyntheticSource};

use super::*;

const CHANNELS: usize = 64;

fn format() -> SpectrumFormat {
    SpectrumFormat {
        center_frequency_hz: 1_420_405_000.0,
        sample_rate_hz: 2_400_000.0,
        channels: CHANNELS as u32,
        integration_s: 1.0,
        unit: Unit::Raw,
    }
}

fn integration(mean: Vec<f32>, flagged: &[usize]) -> Integration {
    let mut bits = vec![false; mean.len()];
    for &k in flagged {
        bits[k] = true;
    }
    Integration { max_hold: mean.clone(), flags: pack_flags(&bits), mean }
}

/// Flat spectrum whose level wobbles deterministically by ±0.01 around 1.
fn quiet(i: usize) -> Integration {
    let level = 1.0 + 0.01 * ((i % 5) as f32 - 2.0) / 2.0;
    integration(vec![level; CHANNELS], &[])
}

#[test]
fn burst_detected_by_band_power() {
    let mut tracker = RfiTracker::new(format());
    for i in 0..30 {
        assert!(!tracker.push(&quiet(i), i as f64).burst, "spectrum {i}");
    }
    // The wobble has a MAD of 0.005, so σ̂ = 1.4826 × 0.005 = 0.00741.
    let sigma = 1.4826 * 0.005;
    // A 4σ̂ excursion, up or down, is not a burst.
    for (i, level) in [1.0 + 4.0 * sigma, 1.0 - 4.0 * sigma].into_iter().enumerate() {
        let stats = tracker.push(&integration(vec![level as f32; CHANNELS], &[]), 30.0 + i as f64);
        assert!(!stats.burst);
    }
    assert_eq!(tracker.summary().bursts, 0);
    // 10σ̂ is.
    let stats = tracker.push(&integration(vec![(1.0 + 10.0 * sigma) as f32; CHANNELS], &[]), 32.0);
    assert!(stats.burst);
    assert_eq!(stats.flagged, 0);
    assert!((stats.band_power - (1.0 + 10.0 * sigma)).abs() < 1e-5);
    let summary = tracker.summary();
    assert_eq!(summary.bursts, 1);
    assert_eq!(summary.last_burst_s, Some(32.0));
}

#[test]
fn consecutive_burst_spectra_count_once() {
    let mut tracker = RfiTracker::new(format());
    for i in 0..30 {
        tracker.push(&quiet(i), i as f64);
    }
    // Three consecutive bursts, a quiet gap, one more burst.
    for t in [30.0, 31.0, 32.0] {
        assert!(tracker.push(&integration(vec![1.2; CHANNELS], &[]), t).burst);
    }
    // Flagged fraction above 10% also makes a burst.
    let many: Vec<usize> = (0..7).collect();
    assert!(tracker.push(&integration(vec![1.0; CHANNELS], &many), 33.0).burst);
    assert_eq!(tracker.summary().bursts, 1);
    for i in 0..40 {
        tracker.push(&quiet(i), 34.0 + i as f64);
    }
    assert!(tracker.push(&integration(vec![1.3; CHANNELS], &[]), 80.0).burst);
    assert_eq!(tracker.summary().bursts, 2);
}

#[test]
fn steady_line_from_flags() {
    let format = format();
    let mut tracker = RfiTracker::new(format);
    for i in 0..40 {
        // Channel 10 flagged in every spectrum, channel 20 only in every fourth.
        let flagged: &[usize] = if i % 4 == 0 { &[10, 20] } else { &[10] };
        let stats = tracker.push(&integration(vec![1.0; CHANNELS], flagged), i as f64);
        assert!(!stats.burst);
    }
    assert_eq!(tracker.summary().steady_lines_hz, vec![format.channel_frequency_hz(10)]);
    assert!(tracker.summary().flagged_fraction > 0.015);
}

#[test]
fn steady_line_found_at_five_second_integration() {
    // 60 s holds 12 spectra at 5 s: below MIN_SAMPLES for bursts, enough for steady lines.
    let format = SpectrumFormat { integration_s: 5.0, ..format() };
    let mut tracker = RfiTracker::new(format);
    for i in 0..24 {
        tracker.push(&integration(vec![1.0; CHANNELS], &[10]), 5.0 * i as f64);
    }
    assert_eq!(tracker.summary().steady_lines_hz, vec![format.channel_frequency_hz(10)]);
}

#[test]
fn weak_carrier_found_in_mean() {
    let format = format();
    // Δν = 37.5 kHz; σ = 1/√(Δν·60 s) = 6.7e-4. The unflagged carrier is 7σ: it must also stand
    // 5σ × √1.5 = 6.1σ above its shoulders.
    let sigma = format.relative_noise(60);
    let mut tracker = RfiTracker::new(format);
    for i in 0..90 {
        let mut mean = vec![1.0_f32; CHANNELS];
        mean[25] += (7.0 * sigma) as f32;
        tracker.push(&integration(mean, &[]), i as f64);
    }
    assert_eq!(tracker.summary().steady_lines_hz, vec![format.channel_frequency_hz(25)]);

    // Without the carrier nothing is reported.
    let mut clean = RfiTracker::new(format);
    for i in 0..90 {
        clean.push(&integration(vec![1.0; CHANNELS], &[]), i as f64);
    }
    assert!(clean.summary().steady_lines_hz.is_empty());
}

#[test]
fn old_burst_leaves_the_window() {
    let mut tracker = RfiTracker::new(format());
    for i in 0..20 {
        tracker.push(&quiet(i), i as f64);
    }
    // 12 high spectra push the median to the high level while they are in the window.
    for i in 0..12 {
        tracker.push(&integration(vec![1.5; CHANNELS], &[]), 20.0 + i as f64);
    }
    // More than 60 s later they are gone: quiet spectra are quiet again and a burst is a burst.
    for i in 0..80 {
        let stats = tracker.push(&quiet(i), 40.0 + i as f64);
        assert!(i < 25 || !stats.burst, "spectrum {i}");
    }
    assert_eq!(tracker.window.len(), 60);
    assert!(tracker.window.iter().all(|e| e.band_power < 1.1));
    assert!(tracker.push(&integration(vec![1.5; CHANNELS], &[]), 120.0).burst);
}

#[test]
fn flag_counts_clear_after_the_window() {
    let mut tracker = RfiTracker::new(format());
    for i in 0..40 {
        tracker.push(&integration(vec![1.0; CHANNELS], &[10]), i as f64);
    }
    assert_eq!(tracker.flag_counts[10], 40);
    for i in 40..120 {
        tracker.push(&integration(vec![1.0; CHANNELS], &[]), i as f64);
    }
    assert_eq!(tracker.flag_counts[10], 0);
    assert_eq!(tracker.window.len(), 60);
    // The line stays in the list of lines found during the recording.
    assert_eq!(tracker.summary().steady_lines_hz.len(), 1);
}

#[test]
fn carrier_between_two_channels_is_found_despite_leakage() {
    let format = format();
    // Rectangular-window leakage of a carrier halfway between channels 30 and 31: sinc² of the
    // offsets 0.5, 1.5, 2.5, 3.5, ... channels.
    let sinc2 = |x: f64| (std::f64::consts::PI * x).sin().powi(2) / (std::f64::consts::PI * x).powi(2);
    let mut tracker = RfiTracker::new(format);
    for i in 0..90 {
        let mean: Vec<f32> = (0..CHANNELS).map(|k| (1.0 + 0.1 * sinc2(k as f64 - 30.5)) as f32).collect();
        tracker.push(&integration(mean, &[]), i as f64);
    }
    let lines = tracker.summary().steady_lines_hz;
    let expected = [format.channel_frequency_hz(30), format.channel_frequency_hz(31)];
    assert_eq!(lines, expected, "the leakage channels are not lines");
}

/// Steady lines found in `seconds` of synthetic spectra at 0.1 s.
fn synthetic_lines(params: SyntheticParams, seconds: f64) -> (SpectrumFormat, Vec<f64>) {
    let mut source = SyntheticSource::new(SyntheticParams { integration_s: 0.1, ..params }).unwrap();
    let format = source.format();
    let mut tracker = RfiTracker::new(format);
    for i in 0..(seconds / 0.1).round() as usize {
        tracker.push(&source.next_spectrum().unwrap(), i as f64 * 0.1);
    }
    (format, tracker.summary().steady_lines_hz)
}

// Ten simulated minutes at 0.1 s, as a recording would run.
#[test]
fn hi_line_is_not_a_steady_line_at_512_channels() {
    let (_, lines) = synthetic_lines(SyntheticParams { channels: 512, ..SyntheticParams::default() }, 600.0);
    assert!(lines.is_empty(), "{lines:?}");
}

#[test]
fn hi_line_is_not_a_steady_line_at_2048_channels() {
    let (_, lines) = synthetic_lines(SyntheticParams::default(), 600.0);
    assert!(lines.is_empty(), "{lines:?}");
}

#[test]
fn bright_galactic_hi_is_not_a_steady_line() {
    // Bright and narrow enough to drop by many σ within a few channels.
    let galactic = SyntheticParams {
        system_temperature_k: 100.0,
        components: vec![
            HiComponent { amplitude_k: 80.0, offset_hz: 20_000.0, fwhm_hz: 60_000.0 },
            HiComponent { amplitude_k: 30.0, offset_hz: -230_000.0, fwhm_hz: 25_000.0 },
        ],
        ..SyntheticParams::default()
    };
    let (_, lines) = synthetic_lines(galactic, 600.0);
    assert!(lines.is_empty(), "{lines:?}");
}

#[test]
fn injected_carrier_is_one_steady_line() {
    for channels in [512, 2048] {
        let default = SyntheticParams { channels, integration_s: 0.1, ..SyntheticParams::default() };
        // 10σ of the 60 s window mean: far too weak to be flagged by SK, so the mean finds it.
        let carrier_k = 10.0 * SyntheticSource::new(default.clone()).unwrap().format().relative_noise(600);
        let rfi = RfiInjection {
            carrier_offset_hz: Some(395_000.0),
            carrier_k,
            bursts_per_minute: 0.0,
            burst_duration_s: 0.0,
            burst_width_hz: 1.0,
            burst_k: 0.0,
        };
        let (format, lines) = synthetic_lines(SyntheticParams { rfi: Some(rfi), ..default }, 120.0);
        assert_eq!(lines.len(), 1, "{channels} channels: {lines:?}");
        let carrier_hz = format.center_frequency_hz + 395_000.0;
        assert!((lines[0] - carrier_hz).abs() <= format.channel_width_hz(), "{channels} channels: {lines:?}");
    }
}

#[test]
fn bursts_do_not_make_steady_lines() {
    // The live page's example interference. Bursts raise the scatter of the channels they hit for a
    // whole minute; judged against the radiometer noise alone, 19 false lines appeared in 8 minutes.
    let rfi = RfiInjection {
        carrier_offset_hz: Some(300_000.0),
        carrier_k: 2.0,
        bursts_per_minute: 30.0,
        burst_duration_s: 0.3,
        burst_width_hz: 100_000.0,
        burst_k: 10.0,
    };
    let (format, lines) = synthetic_lines(SyntheticParams { rfi: Some(rfi), ..SyntheticParams::default() }, 180.0);
    assert_eq!(lines, vec![format.center_frequency_hz + 300_000.0], "{lines:?}");
}

#[test]
fn clean_recordings_rarely_start_with_a_burst() {
    // 100 clean 10 s recordings. With MIN_SAMPLES = 10, four start with a false burst; with 30 only
    // seed 16 does, a real 5σ̂ excursion at spectrum 58 that 50 samples would not prevent either.
    let mut with_burst = Vec::new();
    for seed in 0..100 {
        let params = SyntheticParams { channels: 64, integration_s: 0.1, seed, ..SyntheticParams::default() };
        let mut source = SyntheticSource::new(params).unwrap();
        let mut tracker = RfiTracker::new(source.format());
        for i in 0..100 {
            tracker.push(&source.next_spectrum().unwrap(), i as f64 * 0.1);
        }
        if tracker.summary().bursts > 0 {
            with_burst.push(seed);
        }
    }
    assert!(with_burst.len() <= 1, "{with_burst:?}");
}
