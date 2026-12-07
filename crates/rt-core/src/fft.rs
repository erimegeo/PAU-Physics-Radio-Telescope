//! Radix-2 FFT and the averaged power spectrum of 8-bit IQ samples, the RTL-SDR output format.
//!
//! | Quantity | Formula | Tag |
//! |---|---|---|
//! | Discrete Fourier transform | X_k = Σ_n x_n·e^(−2πi·kn/N) | C |
//! | Channel power | P_k = ⟨\|X_k\|²⟩ / N² over the blocks of one spectrum | C |
//!
//! | Spectral kurtosis | SK = (M+1)/(M−1)·(M·S2/S1² − 1) | S10 |
//!
//! S10 is Nita & Gary 2010, MNRAS 406, L60. Blocks are not windowed (rectangular window), so the channel width stays f_s/N.

use std::collections::HashMap;
use std::f64::consts::PI;
use std::sync::{Arc, Mutex, OnceLock};

use crate::spectrum::{Integration, pack_flags};
use crate::synthetic::Rng;

/// In-place iterative radix-2 FFT of a fixed power-of-two length.
pub struct Fft {
    n: usize,
    /// e^(−2πi·k/N) for k < N/2.
    twiddles: Vec<(f32, f32)>,
    /// Bit-reversed index of each position.
    reversed: Vec<usize>,
}

impl Fft {
    /// Panics unless `n` is a power of two and at least 2.
    pub fn new(n: usize) -> Self {
        assert!(n >= 2 && n.is_power_of_two(), "FFT length must be a power of two");
        let bits = n.trailing_zeros();
        let twiddles = (0..n / 2)
            .map(|k| {
                let angle = -2.0 * PI * k as f64 / n as f64;
                (angle.cos() as f32, angle.sin() as f32)
            })
            .collect();
        let reversed = (0..n).map(|i| i.reverse_bits() >> (usize::BITS - bits)).collect();
        Self { n, twiddles, reversed }
    }

    /// Transforms (`re`, `im`) in place; both must have length N.
    pub fn transform(&self, re: &mut [f32], im: &mut [f32]) {
        assert!(re.len() == self.n && im.len() == self.n, "FFT input must have length N");
        for i in 0..self.n {
            let j = self.reversed[i];
            if j > i {
                re.swap(i, j);
                im.swap(i, j);
            }
        }
        let mut size = 2;
        while size <= self.n {
            let half = size / 2;
            let stride = self.n / size;
            for start in (0..self.n).step_by(size) {
                for k in 0..half {
                    let (wr, wi) = self.twiddles[k * stride];
                    let (a, b) = (start + k, start + k + half);
                    let tr = re[b] * wr - im[b] * wi;
                    let ti = re[b] * wi + im[b] * wr;
                    re[b] = re[a] - tr;
                    im[b] = im[a] - ti;
                    re[a] += tr;
                    im[a] += ti;
                }
            }
            size *= 2;
        }
    }
}

/// Spectral kurtosis of M block powers p with S1 = Σp and S2 = Σp² (Nita & Gary 2010, MNRAS 406, L60):
/// SK = (M+1)/(M−1)·(M·S2/S1² − 1). Equals 1 for Gaussian noise; 1 when undefined (M < 2 or S1 = 0).
pub fn spectral_kurtosis(s1: f64, s2: f64, m: u64) -> f64 {
    if m < 2 || s1 <= 0.0 {
        return 1.0;
    }
    let m = m as f64;
    (m + 1.0) / (m - 1.0) * (m * s2 / (s1 * s1) - 1.0)
}

/// Variance of SK for Gaussian noise with one FFT power per block (N = d = 1), exact moment from
/// Nita & Gary 2010: μ2 = 4M² / ((M−1)(M+2)(M+3)).
fn sk_variance(m: f64) -> f64 {
    4.0 * m * m / ((m - 1.0) * (m + 2.0) * (m + 3.0))
}

/// Standard deviation √μ2 of SK for Gaussian noise (see [`sk_variance`]); needs M ≥ 2.
pub fn sk_sigma(m: u64) -> f64 {
    sk_variance(m as f64).sqrt()
}

/// Number of simulated integrations behind the null table of one block count.
const NULL_TRIALS: usize = 1 << 18;

/// Sorted SK values of [`NULL_TRIALS`] simulated clean integrations, per block count M.
fn null_table(m: u64) -> Arc<Vec<f64>> {
    static TABLES: OnceLock<Mutex<HashMap<u64, Arc<Vec<f64>>>>> = OnceLock::new();
    let mut tables = TABLES.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
    Arc::clone(tables.entry(m).or_insert_with(|| {
        let mut rng = Rng::new(0x5EED_5C00 ^ m as u32);
        let mut table: Vec<f64> = (0..NULL_TRIALS)
            .map(|_| {
                let (mut s1, mut s2) = (0.0, 0.0);
                for _ in 0..m {
                    let power = -rng.uniform().ln();
                    s1 += power;
                    s2 += power * power;
                }
                spectral_kurtosis(s1, s2, m)
            })
            .collect();
        table.sort_by(f64::total_cmp);
        Arc::new(table)
    }))
}

/// Inverse CDF of SK for Gaussian noise (M ≥ 2 blocks of one exponential power each), `u` in [0, 1):
/// linear interpolation in a cached, sorted table of 2^18 simulated SK values (fixed seed, built on
/// first use per M, about 0.2 s at M = 117). The synthetic source draws clean-channel SK values from
/// this too, so detector and simulator share one distribution. Returns 1 for M < 2.
pub fn sk_null_sample(m: u64, u: f64) -> f64 {
    if m < 2 {
        return 1.0;
    }
    let table = null_table(m);
    let position = u.clamp(0.0, 1.0) * (table.len() - 1) as f64;
    let (index, fraction) = (position as usize, position.fract());
    let next = (index + 1).min(table.len() - 1);
    table[index] + fraction * (table[next] - table[index])
}

/// Flagging thresholds (lo, hi) of SK for Gaussian noise: the empirical quantiles of
/// [`sk_null_sample`] at 0.0013499 and 0.9986501, the tail mass of Gaussian ±3σ. A channel is flagged
/// when SK < lo or SK > hi. SK is skewed (Nita & Gary 2010, MNRAS 406, L60), so a symmetric 3σ rule
/// flags too many clean channels; their 3-moment Pearson type III fit was measured too tight at
/// M = 117 (0.653 / 1.758 against simulated 0.603 / 1.812), hence the simulated null distribution.
/// Call once before a recording starts so the table build does not stall the read loop.
pub fn sk_thresholds(m: u64) -> (f64, f64) {
    (sk_null_sample(m, 0.001_349_9), sk_null_sample(m, 0.998_650_1))
}

/// Averages the power spectra of consecutive N-sample blocks of unsigned 8-bit IQ (bytes I, Q,
/// I, Q, …; 127.5 is zero).
pub struct Spectrometer {
    fft: Fft,
    re: Vec<f32>,
    im: Vec<f32>,
    /// S1 = Σp per channel (FFT bin order).
    sum: Vec<f64>,
    /// S2 = Σp² per channel.
    sum_sq: Vec<f64>,
    /// Largest p per channel.
    max: Vec<f64>,
    blocks: u64,
}

impl Spectrometer {
    pub fn new(channels: usize) -> Self {
        Self {
            fft: Fft::new(channels),
            re: vec![0.0; channels],
            im: vec![0.0; channels],
            sum: vec![0.0; channels],
            sum_sq: vec![0.0; channels],
            max: vec![0.0; channels],
            blocks: 0,
        }
    }

    /// Adds one block of exactly 2·N bytes.
    pub fn add_block(&mut self, iq: &[u8]) {
        assert_eq!(iq.len(), 2 * self.sum.len(), "a block holds N IQ pairs");
        for (i, pair) in iq.as_chunks::<2>().0.iter().enumerate() {
            self.re[i] = (f32::from(pair[0]) - 127.5) / 127.5;
            self.im[i] = (f32::from(pair[1]) - 127.5) / 127.5;
        }
        self.fft.transform(&mut self.re, &mut self.im);
        for (k, (re, im)) in self.re.iter().zip(&self.im).enumerate() {
            let power = f64::from(re * re + im * im);
            self.sum[k] += power;
            self.sum_sq[k] += power * power;
            self.max[k] = self.max[k].max(power);
        }
        self.blocks += 1;
    }

    /// Integration since the last call, ordered by frequency so that channel N/2 is the tuned
    /// frequency (FFT bin 0): mean power, max hold and spectral-kurtosis flags; then starts a new one.
    /// With fewer than two blocks SK is undefined and nothing is flagged.
    pub fn take(&mut self) -> Integration {
        let n = self.sum.len();
        let scale = 1.0 / (self.blocks.max(1) as f64 * (n * n) as f64);
        let order = |k: usize| (k + n / 2) % n;
        let mean = (0..n).map(|k| (self.sum[order(k)] * scale) as f32).collect();
        let max_scale = 1.0 / (n * n) as f64;
        let max_hold = (0..n).map(|k| (self.max[order(k)] * max_scale) as f32).collect();
        let flagged: Vec<bool> = if self.blocks < 2 {
            vec![false; n]
        } else {
            let m = self.blocks;
            let (lo, hi) = sk_thresholds(m);
            (0..n)
                .map(|k| {
                    let sk = spectral_kurtosis(self.sum[order(k)], self.sum_sq[order(k)], m);
                    sk < lo || sk > hi
                })
                .collect()
        };
        self.sum.fill(0.0);
        self.sum_sq.fill(0.0);
        self.max.fill(0.0);
        self.blocks = 0;
        Integration { mean, max_hold, flags: pack_flags(&flagged) }
    }
}

#[cfg(test)]
#[path = "fft_tests.rs"]
mod tests;
