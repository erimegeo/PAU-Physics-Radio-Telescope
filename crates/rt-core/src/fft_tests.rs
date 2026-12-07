use super::*;
use crate::spectrum::{flag_at, flagged_count, pack_flags};
use crate::synthetic::Rng;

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
    let spectrum = spectrometer.take().mean;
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
    let first = spectrometer.take().mean;
    // Mean of the tone power and a near-zero block.
    assert!((f64::from(first[n / 2 - 3]) - (100.0f64 / 127.5).powi(2) / 2.0).abs() < 0.01);
    spectrometer.add_block(&vec![128; 2 * n]);
    let second = spectrometer.take().mean;
    assert!(second[n / 2 - 3] < 1e-3);
}

/// Gaussian IQ block (σ = 30 per component); with `burst_bin`, a complex Gaussian amplitude is added
/// to that FFT bin with 4× the noise power there, so the bin carries 5× power in total.
// A constant-amplitude (CW) burst is invisible to SK at this power and duty cycle (SK − 1 ≈ 1.4); the
// mean / steady-line detector catches it later.
fn noise_block(rng: &mut Rng, n: usize, burst_bin: Option<usize>) -> Vec<u8> {
    // |X| of a tone of amplitude a is |a|·N; noise has E|X|² = N·1800, so E|a|² = 4·1800/N.
    let scale = (3600.0 / n as f64).sqrt();
    let tone = burst_bin.map(|bin| (bin, scale * rng.normal(), scale * rng.normal()));
    (0..n)
        .flat_map(|j| {
            let (mut i, mut q) = (30.0 * rng.normal(), 30.0 * rng.normal());
            if let Some((bin, a_re, a_im)) = tone {
                let phase = 2.0 * PI * (bin * j) as f64 / n as f64;
                i += a_re * phase.cos() - a_im * phase.sin();
                q += a_re * phase.sin() + a_im * phase.cos();
            }
            [(127.5 + i).round().clamp(0.0, 255.0) as u8, (127.5 + q).round().clamp(0.0, 255.0) as u8]
        })
        .collect()
}

#[test]
fn sk_is_one_for_gaussian_noise() {
    let (n, m) = (2048, 117);
    let mut rng = Rng::new(7);
    let mut flagged = 0;
    let mut sk_sum = 0.0;
    let integrations: usize = 5;
    let mut spectrometer = Spectrometer::new(n);
    let fft = Fft::new(n);
    for _ in 0..integrations {
        let (mut s1, mut s2) = (vec![0.0f64; n], vec![0.0f64; n]);
        for _ in 0..m {
            let block = noise_block(&mut rng, n, None);
            spectrometer.add_block(&block);
            // Independent S1, S2 of the same block, to check the mean SK without the flag logic.
            let (mut re, mut im): (Vec<f32>, Vec<f32>) =
                block.chunks(2).map(|p| ((f32::from(p[0]) - 127.5) / 127.5, (f32::from(p[1]) - 127.5) / 127.5)).unzip();
            fft.transform(&mut re, &mut im);
            for k in 0..n {
                let p = f64::from(re[k] * re[k] + im[k] * im[k]);
                s1[k] += p;
                s2[k] += p * p;
            }
        }
        sk_sum += (0..n).map(|k| spectral_kurtosis(s1[k], s2[k], m as u64)).sum::<f64>() / n as f64;
        let integration = spectrometer.take();
        assert_eq!(integration.flags.len(), n.div_ceil(8));
        flagged += flagged_count(&integration.flags, n);
    }
    let mean_sk = sk_sum / integrations as f64;
    let rate = flagged as f64 / (integrations * n) as f64;
    assert!((mean_sk - 1.0).abs() < 0.01, "mean SK {mean_sk}");
    assert!(rate <= 0.005, "flagged rate {rate}");
}

#[test]
fn sk_flags_a_burst() {
    let (n, m, bin) = (256, 117, 40);
    let mut rng = Rng::new(1);
    let mut spectrometer = Spectrometer::new(n);
    for i in 0..m {
        // 30 % of the blocks carry the burst.
        spectrometer.add_block(&noise_block(&mut rng, n, (i % 10 < 3).then_some(bin)));
    }
    let integration = spectrometer.take();
    // The seed is load-bearing: per-trial detection at 5× power in 30% of blocks is only about 83%.
    assert!(flag_at(&integration.flags, n / 2 + bin), "burst channel must be flagged");
    assert!(flagged_count(&integration.flags, n) <= 3, "only the burst channel and a few stragglers");
}

#[test]
fn max_hold_is_block_maximum() {
    let n = 16;
    let mut spectrometer = Spectrometer::new(n);
    spectrometer.add_block(&tone(n, 2.0, 100.0));
    spectrometer.add_block(&tone(n, 2.0, 50.0));
    let integration = spectrometer.take();
    let peak = (100.0f32 / 127.5).powi(2);
    assert!((integration.max_hold[n / 2 + 2] - peak).abs() < 0.01);
    assert!((integration.mean[n / 2 + 2] - peak * 0.625).abs() < 0.01);
    assert!(integration.max_hold.iter().zip(&integration.mean).all(|(max, mean)| max >= mean));
}

#[test]
fn pack_flags_round_trips() {
    let flagged: Vec<bool> = (0..19).map(|k| k % 3 == 0 || k == 18).collect();
    let packed = pack_flags(&flagged);
    assert_eq!(packed.len(), 3);
    assert_eq!(packed[0], 0b0100_1001);
    assert!((0..19).all(|k| flag_at(&packed, k) == flagged[k]));
    assert!(!flag_at(&packed, 100));
    assert_eq!(flagged_count(&packed, 19), flagged.iter().filter(|f| **f).count());
}

#[test]
fn sk_thresholds_match_simulation_at_117_blocks() {
    let (lo, hi) = sk_thresholds(117);
    assert!((sk_sigma(117).powi(2) - 0.0331).abs() < 0.0005);
    assert!((lo - 0.603).abs() < 0.02, "lo {lo}");
    assert!((hi - 1.812).abs() < 0.02, "hi {hi}");
    let median = sk_null_sample(117, 0.5);
    assert!((median - 0.99).abs() < 0.03, "median {median}");
    assert_eq!(sk_null_sample(1, 0.3), 1.0);
}

#[test]
fn sk_is_all_clear_with_fewer_than_two_blocks() {
    let n = 8;
    let mut spectrometer = Spectrometer::new(n);
    spectrometer.add_block(&tone(n, 1.0, 100.0));
    let integration = spectrometer.take();
    assert_eq!(integration.flags, vec![0]);
    assert!(integration.mean.iter().all(|v| v.is_finite()));
}

// 0.2σ, not 0.1σ: a 2^13-trial table has a 0.00135-quantile error of about 0.09σ.
#[test]
fn thresholds_are_continuous_across_the_table_switch() {
    let (lo, hi) = sk_thresholds(4096);
    let (lo2, hi2) = sk_thresholds(4097);
    let sigma = sk_sigma(4096);
    assert!((lo - lo2).abs() < 0.2 * sigma, "lo {lo} {lo2}");
    assert!((hi - hi2).abs() < 0.2 * sigma, "hi {hi} {hi2}");
}

#[test]
fn thresholds_for_a_huge_block_count_are_finite_and_instant() {
    let started = std::time::Instant::now();
    let (lo, hi) = sk_thresholds(100_000);
    assert!(started.elapsed() < std::time::Duration::from_millis(50));
    let sigma = sk_sigma(100_000);
    assert!(lo.is_finite() && hi.is_finite() && lo < 1.0 && hi > 1.0);
    assert!(1.0 - lo > 2.5 * sigma && 1.0 - lo < 3.5 * sigma, "lo {lo}");
    assert!(hi - 1.0 > 2.5 * sigma && hi - 1.0 < 3.5 * sigma, "hi {hi}");
}

#[test]
fn normal_quantile_matches_known_values() {
    assert!((normal_quantile(0.001_349_9) + 3.0).abs() < 1e-4);
    assert!(normal_quantile(0.5).abs() < 1e-9);
    assert!((normal_quantile(0.975) - 1.959_964).abs() < 1e-5);
}
