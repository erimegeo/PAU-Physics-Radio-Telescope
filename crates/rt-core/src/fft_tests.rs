use super::*;

/// Direct O(N²) DFT for comparison.
fn dft(re: &[f32], im: &[f32]) -> (Vec<f64>, Vec<f64>) {
    let n = re.len();
    (0..n)
        .map(|k| {
            (0..n).fold((0.0, 0.0), |(sr, si), j| {
                let angle = -2.0 * PI * (k * j) as f64 / n as f64;
                let (c, s) = (angle.cos(), angle.sin());
                (sr + f64::from(re[j]) * c - f64::from(im[j]) * s, si + f64::from(re[j]) * s + f64::from(im[j]) * c)
            })
        })
        .unzip()
}

#[test]
fn fft_matches_the_direct_transform() {
    let n = 32;
    let re: Vec<f32> = (0..n).map(|i| ((i * 7 + 3) % 11) as f32 - 5.0).collect();
    let im: Vec<f32> = (0..n).map(|i| ((i * 5 + 1) % 13) as f32 - 6.0).collect();
    let (expected_re, expected_im) = dft(&re, &im);
    let (mut out_re, mut out_im) = (re.clone(), im.clone());
    Fft::new(n).transform(&mut out_re, &mut out_im);
    for k in 0..n {
        assert!((f64::from(out_re[k]) - expected_re[k]).abs() < 1e-3, "re[{k}]");
        assert!((f64::from(out_im[k]) - expected_im[k]).abs() < 1e-3, "im[{k}]");
    }
}

/// IQ bytes of a complex tone exp(2πi·m·n/N) with amplitude `amplitude` (≤ 127).
fn tone(n: usize, m: f64, amplitude: f64) -> Vec<u8> {
    (0..n)
        .flat_map(|j| {
            let phase = 2.0 * PI * m * j as f64 / n as f64;
            [(127.5 + amplitude * phase.cos()).round() as u8, (127.5 + amplitude * phase.sin()).round() as u8]
        })
        .collect()
}

#[test]
fn tone_above_the_tuned_frequency_lands_above_the_center_channel() {
    let n = 64;
    let mut spectrometer = Spectrometer::new(n);
    spectrometer.add_block(&tone(n, 5.0, 100.0));
    spectrometer.add_block(&tone(n, 5.0, 100.0));
    let spectrum = spectrometer.take();
    let peak = (0..n).max_by(|&a, &b| spectrum[a].total_cmp(&spectrum[b])).unwrap();
    assert_eq!(peak, n / 2 + 5);
    // Power of a tone of amplitude A/127.5 is (A/127.5)²; the 8-bit rounding leaves the rest small.
    assert!((f64::from(spectrum[peak]) - (100.0f64 / 127.5).powi(2)).abs() < 0.01);
    assert!(spectrum.iter().enumerate().all(|(k, &p)| k == peak || p < 1e-3));
}

#[test]
fn take_averages_blocks_and_starts_over() {
    let n = 16;
    let mut spectrometer = Spectrometer::new(n);
    spectrometer.add_block(&tone(n, -3.0, 100.0));
    spectrometer.add_block(&vec![128; 2 * n]);
    let first = spectrometer.take();
    // Mean of the tone power and a near-zero block.
    assert!((f64::from(first[n / 2 - 3]) - (100.0f64 / 127.5).powi(2) / 2.0).abs() < 0.01);
    spectrometer.add_block(&vec![128; 2 * n]);
    let second = spectrometer.take();
    assert!(second[n / 2 - 3] < 1e-3);
}
