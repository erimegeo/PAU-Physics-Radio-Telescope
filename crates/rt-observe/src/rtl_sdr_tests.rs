use std::io::Cursor;

use super::*;

fn params() -> RtlSdrParams {
    RtlSdrParams {
        center_frequency_hz: 1_420_405_000.0,
        sample_rate_hz: 2_400_000.0,
        channels: 2048,
        integration_s: 0.25,
        gain_db: None,
    }
}

#[test]
fn arguments_tune_the_band() {
    assert_eq!(params().arguments(), ["-f", "1420405000", "-s", "2400000", "-"]);
    let gained = RtlSdrParams { gain_db: Some(29.0), ..params() };
    assert_eq!(gained.arguments(), ["-f", "1420405000", "-s", "2400000", "-g", "29", "-"]);
}

#[test]
fn integration_is_a_whole_number_of_blocks() {
    // 0.25 s × 2.4 MS/s / 2048 = 292.97 → 293 blocks = 0.25003 s.
    assert_eq!(params().blocks_per_spectrum(), 293);
    let format = params().format();
    assert!((format.integration_s - 293.0 * 2048.0 / 2_400_000.0).abs() < 1e-12);
    assert_eq!(format.channels, 2048);
    assert_eq!(format.unit, Unit::Raw);
    // Shorter than one block still averages one block.
    assert_eq!(RtlSdrParams { integration_s: 1e-6, ..params() }.blocks_per_spectrum(), 1);
}

#[test]
fn spectrum_is_read_block_by_block_and_stops_at_the_end_of_the_stream() {
    let n = 8;
    // Two blocks of a constant offset: all power in the tuned (center) channel.
    let mut stream = Cursor::new(vec![255u8; 2 * n * 2]);
    let mut spectrometer = Spectrometer::new(n);
    let mut buffer = vec![0; 2 * n];
    let integration = read_spectrum(&mut stream, &mut spectrometer, 2, &mut buffer).unwrap();
    let spectrum = &integration.mean;
    let peak = (0..n).max_by(|&a, &b| spectrum[a].total_cmp(&spectrum[b])).unwrap();
    assert_eq!(peak, n / 2);
    assert!(integration.max_hold.iter().zip(spectrum).all(|(max, mean)| max >= mean));
    assert_eq!(integration.flags.len(), 1);
    let end = read_spectrum(&mut stream, &mut spectrometer, 1, &mut buffer).unwrap_err();
    assert_eq!(end.kind(), io::ErrorKind::UnexpectedEof);
}
