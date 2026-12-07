use rt_core::spectrum::{Integration, SpectrumFormat, Unit, pack_flags};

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
    // The wobble has a MAD of 0.005; +0.05 is 10 MAD.
    let stats = tracker.push(&integration(vec![1.05; CHANNELS], &[]), 30.0);
    assert!(stats.burst);
    assert_eq!(stats.flagged, 0);
    assert!((stats.band_power - 1.05).abs() < 1e-6);
    let summary = tracker.summary();
    assert_eq!(summary.bursts, 1);
    assert_eq!(summary.last_burst_s, Some(30.0));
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
fn weak_carrier_found_in_mean() {
    let format = format();
    // Δν = 37.5 kHz; 5 × 1/√(Δν·60 s) = 3.3e-3; the carrier is 6σ = 4e-3 and unflagged.
    let sigma = format.relative_noise(60);
    let mut tracker = RfiTracker::new(format);
    for i in 0..90 {
        let mut mean = vec![1.0_f32; CHANNELS];
        mean[25] += (6.0 * sigma) as f32;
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
