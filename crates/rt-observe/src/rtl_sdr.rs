//! RTL-SDR source: runs `rtl_sdr` (librtlsdr), reads its raw 8-bit IQ stream and averages the
//! FFT power spectra of N-sample blocks into one spectrum per integration time.
//!
//! shortcut: needs an installed `rtl_sdr` program; link librtlsdr directly if the app is to ship
//! to computers without Homebrew.

use std::io::{self, BufReader, Read};
use std::path::Path;
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};

use rt_core::fft::{Spectrometer, sk_thresholds};
use rt_core::spectrum::{Integration, SourceKind, SpectrumFormat, SpectrumSource, Unit};

/// Sample rates (Hz) the RTL2832U delivers without dropping samples on a typical USB port.
pub const MIN_SAMPLE_RATE_HZ: f64 = 1_000_000.0;
pub const MAX_SAMPLE_RATE_HZ: f64 = 2_800_000.0;
/// Tuning range of the R820T2 tuner.
pub const MIN_CENTER_HZ: f64 = 24_000_000.0;
pub const MAX_CENTER_HZ: f64 = 2_200_000_000.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RtlSdrParams {
    pub center_frequency_hz: f64,
    pub sample_rate_hz: f64,
    /// Power of two.
    pub channels: u32,
    pub integration_s: f64,
    /// Tuner gain (dB); `None` uses the tuner's automatic gain.
    pub gain_db: Option<f64>,
}

impl RtlSdrParams {
    /// Number of N-sample blocks averaged into one spectrum, round(t·f_s/N) and at least one.
    pub fn blocks_per_spectrum(&self) -> u64 {
        ((self.integration_s * self.sample_rate_hz / f64::from(self.channels)).round() as u64).max(1)
    }

    pub fn arguments(&self) -> Vec<String> {
        let mut args = vec![
            "-f".into(),
            format!("{:.0}", self.center_frequency_hz),
            "-s".into(),
            format!("{:.0}", self.sample_rate_hz),
        ];
        if let Some(gain) = self.gain_db {
            args.extend(["-g".into(), gain.to_string()]);
        }
        args.push("-".into());
        args
    }

    /// Format of the spectra; the integration time is that of the whole blocks actually averaged.
    pub fn format(&self) -> SpectrumFormat {
        let sample_rate_hz = self.sample_rate_hz.round();
        SpectrumFormat {
            center_frequency_hz: self.center_frequency_hz.round(),
            sample_rate_hz,
            channels: self.channels,
            integration_s: (self.blocks_per_spectrum() * u64::from(self.channels)) as f64 / sample_rate_hz,
            unit: Unit::Raw,
        }
    }
}

/// Reads `blocks` blocks of 2·N bytes and returns their integration (mean, max hold, flags).
pub fn read_spectrum(
    input: &mut impl Read,
    spectrometer: &mut Spectrometer,
    blocks: u64,
    buffer: &mut [u8],
) -> io::Result<Integration> {
    for _ in 0..blocks {
        input.read_exact(buffer)?;
        spectrometer.add_block(buffer);
    }
    Ok(spectrometer.take())
}

/// An app opened from Finder does not get the shell's PATH, so Homebrew's folders are tried first.
fn program() -> &'static str {
    ["/opt/homebrew/bin/rtl_sdr", "/usr/local/bin/rtl_sdr"]
        .into_iter()
        .find(|path| Path::new(path).exists())
        .unwrap_or("rtl_sdr")
}

pub struct RtlSdrSource {
    format: SpectrumFormat,
    blocks: u64,
    child: Child,
    stdout: BufReader<ChildStdout>,
    spectrometer: Spectrometer,
    buffer: Vec<u8>,
    /// rtl_sdr's messages (device found, gain, errors), kept for the error shown when it exits.
    log: Arc<Mutex<String>>,
    log_reader: Option<JoinHandle<()>>,
}

impl RtlSdrSource {
    pub fn start(params: RtlSdrParams) -> Result<Self, String> {
        // Build the SK null table now so it cannot stall the IQ read loop later.
        sk_thresholds(params.blocks_per_spectrum());
        let mut child = Command::new(program())
            .args(params.arguments())
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| {
                format!(
                    "Could not start rtl_sdr ({error}). Install librtlsdr, for example with `brew install librtlsdr`."
                )
            })?;
        let stdout = child.stdout.take().expect("stdout is piped");
        let mut stderr = child.stderr.take().expect("stderr is piped");
        let log = Arc::new(Mutex::new(String::new()));
        let sink = Arc::clone(&log);
        let log_reader = thread::spawn(move || {
            let mut text = String::new();
            let _ = stderr.read_to_string(&mut text);
            if let Ok(mut log) = sink.lock() {
                *log = text;
            }
        });
        let channels = params.channels as usize;
        Ok(Self {
            format: params.format(),
            blocks: params.blocks_per_spectrum(),
            child,
            stdout: BufReader::with_capacity(1 << 20, stdout),
            spectrometer: Spectrometer::new(channels),
            buffer: vec![0; 2 * channels],
            log,
            log_reader: Some(log_reader),
        })
    }

    /// Message for an rtl_sdr that stopped on its own, with its last output lines.
    fn exit_message(&mut self) -> String {
        let status = self.child.wait().map(|s| s.to_string()).unwrap_or_else(|e| e.to_string());
        if let Some(reader) = self.log_reader.take() {
            let _ = reader.join();
        }
        let log = self.log.lock().map(|log| log.clone()).unwrap_or_default();
        let lines: Vec<&str> = log.lines().filter(|line| !line.trim().is_empty()).collect();
        let tail = lines[lines.len().saturating_sub(3)..].join(" ");
        format!("rtl_sdr stopped ({status}). {tail}").trim().to_string()
    }
}

impl SpectrumSource for RtlSdrSource {
    fn kind(&self) -> SourceKind {
        SourceKind::Sdr
    }

    fn format(&self) -> SpectrumFormat {
        self.format
    }

    fn next_spectrum(&mut self) -> Result<Integration, String> {
        match read_spectrum(&mut self.stdout, &mut self.spectrometer, self.blocks, &mut self.buffer) {
            Ok(spectrum) => Ok(spectrum),
            Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => Err(self.exit_message()),
            Err(error) => Err(format!("Could not read rtl_sdr output: {error}")),
        }
    }
}

impl Drop for RtlSdrSource {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(test)]
#[path = "rtl_sdr_tests.rs"]
mod tests;
