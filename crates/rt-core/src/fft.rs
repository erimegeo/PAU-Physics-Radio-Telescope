//! Radix-2 FFT and the averaged power spectrum of 8-bit IQ samples, the RTL-SDR output format.
//!
//! | Quantity | Formula | Tag |
//! |---|---|---|
//! | Discrete Fourier transform | X_k = Σ_n x_n·e^(−2πi·kn/N) | C |
//! | Channel power | P_k = ⟨\|X_k\|²⟩ / N² over the blocks of one spectrum | C |
//!
//! Blocks are not windowed (rectangular window), so the channel width stays f_s/N.

use std::f64::consts::PI;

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

/// Averages the power spectra of consecutive N-sample blocks of unsigned 8-bit IQ (bytes I, Q,
/// I, Q, …; 127.5 is zero).
pub struct Spectrometer {
    fft: Fft,
    re: Vec<f32>,
    im: Vec<f32>,
    sum: Vec<f64>,
    blocks: u64,
}

impl Spectrometer {
    pub fn new(channels: usize) -> Self {
        Self {
            fft: Fft::new(channels),
            re: vec![0.0; channels],
            im: vec![0.0; channels],
            sum: vec![0.0; channels],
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
        for (total, (re, im)) in self.sum.iter_mut().zip(self.re.iter().zip(&self.im)) {
            *total += f64::from(re * re + im * im);
        }
        self.blocks += 1;
    }

    /// Mean channel power since the last call, ordered by frequency so that channel N/2 is the
    /// tuned frequency (FFT bin 0); then starts a new average.
    pub fn take(&mut self) -> Vec<f32> {
        let n = self.sum.len();
        let scale = 1.0 / (self.blocks.max(1) as f64 * (n * n) as f64);
        let spectrum = (0..n).map(|k| (self.sum[(k + n / 2) % n] * scale) as f32).collect();
        self.sum.fill(0.0);
        self.blocks = 0;
        spectrum
    }
}

#[cfg(test)]
#[path = "fft_tests.rs"]
mod tests;
