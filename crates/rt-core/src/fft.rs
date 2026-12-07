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

/// Largest M with a simulated null table; above it the Cornish-Fisher quantile is used.
const TABLE_MAX_M: u64 = 4096;

/// Simulated integrations behind the null table of M: 2^25/M, clamped to [2^13, 2^18], which bounds
/// the build at about 2^25 ln calls.
fn null_trials(m: u64) -> usize {
    ((1u64 << 25) / m).clamp(1 << 13, 1 << 18) as usize
}

/// Sorted SK values of simulated clean integrations, per block count M ≤ [`TABLE_MAX_M`].
fn null_table(m: u64) -> Arc<Vec<f64>> {
    static TABLES: OnceLock<Mutex<HashMap<u64, Arc<Vec<f64>>>>> = OnceLock::new();
    let mut tables = TABLES.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
    Arc::clone(tables.entry(m).or_insert_with(|| {
        let mut rng = Rng::new(0x5EED_5C00 ^ m as u32);
        let mut table: Vec<f64> = (0..null_trials(m))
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

/// Inverse of the standard normal CDF (Acklam's rational approximation, relative error ~1e-9).
fn normal_quantile(p: f64) -> f64 {
    const A: [f64; 6] = [
        -3.969_683_028_665_376e1,
        2.209_460_984_245_205e2,
        -2.759_285_104_469_687e2,
        1.383_577_518_672_69e2,
        -3.066_479_806_614_716e1,
        2.506_628_277_459_239,
    ];
    const B: [f64; 5] = [
        -5.447_609_879_822_406e1,
        1.615_858_368_580_409e2,
        -1.556_989_798_598_866e2,
        6.680_131_188_771_972e1,
        -1.328_068_155_288_572e1,
    ];
    const C: [f64; 6] = [
        -7.784_894_002_430_293e-3,
        -3.223_964_580_411_365e-1,
        -2.400_758_277_161_838,
        -2.549_732_539_343_734,
        4.374_664_141_464_968,
        2.938_163_982_698_783,
    ];
    const D: [f64; 4] =
        [7.784_695_709_041_462e-3, 3.224_671_290_700_398e-1, 2.445_134_137_142_996, 3.754_408_661_907_416];
    const P_LOW: f64 = 0.024_25;
    let tail = |q: f64| {
        (((((C[0] * q + C[1]) * q + C[2]) * q + C[3]) * q + C[4]) * q + C[5])
            / ((((D[0] * q + D[1]) * q + D[2]) * q + D[3]) * q + 1.0)
    };
    if p < P_LOW {
        tail((-2.0 * p.ln()).sqrt())
    } else if p > 1.0 - P_LOW {
        -tail((-2.0 * (1.0 - p).ln()).sqrt())
    } else {
        let q = p - 0.5;
        let r = q * q;
        (((((A[0] * r + A[1]) * r + A[2]) * r + A[3]) * r + A[4]) * r + A[5]) * q
            / (((((B[0] * r + B[1]) * r + B[2]) * r + B[3]) * r + B[4]) * r + 1.0)
    }
}

/// Inverse CDF of SK for Gaussian noise (M blocks of one exponential power each), `u` in [0, 1).
/// Two regimes behind one function so they cannot drift apart: for M ≤ 4096, linear interpolation in
/// a cached, sorted table of simulated SK values (fixed seed, built on first use per M, at most
/// about 0.2 s; the table build cost grows with M, hence the cap); above that SK is nearly normal and
/// a table would be slow, so first-order Cornish-Fisher from the exact moments of Nita & Gary 2010:
/// q(u) = 1 + σ·(z + (z² − 1)·γ/6), z = Φ⁻¹(u), σ = √μ2, γ = μ3/μ2^1.5,
/// μ3 = 16M³(5M−7) / ((M−1)²(M+2)(M+3)(M+4)(M+5)). The synthetic source draws clean-channel SK values
/// from this too, so detector and simulator share one distribution. Returns 1 for M < 2.
pub fn sk_null_sample(m: u64, u: f64) -> f64 {
    if m < 2 {
        return 1.0;
    }
    if m > TABLE_MAX_M {
        let mf = m as f64;
        let mu2 = sk_variance(mf);
        let mu3 = 16.0 * mf.powi(3) * (5.0 * mf - 7.0)
            / ((mf - 1.0).powi(2) * (mf + 2.0) * (mf + 3.0) * (mf + 4.0) * (mf + 5.0));
        let z = normal_quantile(u.clamp(1e-12, 1.0 - 1e-12));
        return 1.0 + mu2.sqrt() * (z + (z * z - 1.0) * mu3 / mu2.powf(1.5) / 6.0);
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

/// Whether a channel with kurtosis `sk` is flagged: outside the (lo, hi) of [`sk_thresholds`].
pub fn sk_is_flagged(sk: f64, (lo, hi): (f64, f64)) -> bool {
    sk < lo || sk > hi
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
            let thresholds = sk_thresholds(m);
            (0..n)
                .map(|k| {
                    let sk = spectral_kurtosis(self.sum[order(k)], self.sum_sq[order(k)], m);
                    sk_is_flagged(sk, thresholds)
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
