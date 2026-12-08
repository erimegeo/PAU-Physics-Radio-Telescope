//! Builds an HI sky data pack from the HI4PI 1.5 deg cube (`hi4pi_1.5deg.fits`, Zenodo 5500447).
//!
//!   cargo run --release -p rt-core --example hi4pi_pack -- <fits> <out.rtpack> --fwhm <deg> --step <deg>
//!       [--vbin <n>] [--version <n>] [--name <name>] --source-md5 <hex>

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use rt_core::pack::{ATTRIBUTION, PackGrid, PackHeader, PackResolution, PackSource, PackVelocity, write_pack};
use rt_core::sphere::smooth_point;

const USAGE: &str = "usage: hi4pi_pack <fits> <out.rtpack> --fwhm <deg> --step <deg> [--vbin <n>] [--version <n>] \
                     [--name <name>] --source-md5 <hex>";

// The verified header of hi4pi_1.5deg.fits; any other file is rejected.
const N1: usize = 723;
const N2: usize = 363;
const N3: usize = 343;
const CRPIX1: f64 = 362.0;
const CRPIX3: f64 = 171.921630003202;
const CDELT3: f64 = 1288.21496912415;
const BEAM_DEG: f64 = 1.5;
/// Native grid after removing the repeated columns and the rows beyond the poles: l = 0, 0.5, ..., 359.5
/// and b = -90, -89.5, ..., +90.
const NL: usize = 720;
const NB: usize = 361;

enum Want {
    Text(&'static str),
    Number(f64),
}

const EXPECTED: [(&str, Want); 25] = [
    ("SIMPLE", Want::Text("T")),
    ("BITPIX", Want::Number(-32.0)),
    ("NAXIS", Want::Number(3.0)),
    ("NAXIS1", Want::Number(N1 as f64)),
    ("NAXIS2", Want::Number(N2 as f64)),
    ("NAXIS3", Want::Number(N3 as f64)),
    ("CTYPE1", Want::Text("GLON-CAR")),
    ("CUNIT1", Want::Text("deg")),
    ("CRVAL1", Want::Number(0.0)),
    ("CRPIX1", Want::Number(CRPIX1)),
    ("CDELT1", Want::Number(-0.5)),
    ("CTYPE2", Want::Text("GLAT-CAR")),
    ("CUNIT2", Want::Text("deg")),
    ("CRVAL2", Want::Number(0.0)),
    ("CRPIX2", Want::Number(182.0)),
    ("CDELT2", Want::Number(0.5)),
    ("CTYPE3", Want::Text("VRAD")),
    ("CUNIT3", Want::Text("m/s")),
    ("CRVAL3", Want::Number(0.0)),
    ("CRPIX3", Want::Number(CRPIX3)),
    ("CDELT3", Want::Number(CDELT3)),
    ("SPECSYS", Want::Text("LSRK")),
    ("BUNIT", Want::Text("K")),
    ("BMAJ", Want::Number(BEAM_DEG)),
    ("BMIN", Want::Number(BEAM_DEG)),
];

type Cards = HashMap<String, String>;

struct Args {
    fits: String,
    out: String,
    fwhm: f64,
    step: f64,
    vbin: usize,
    version: u32,
    name: String,
    md5: String,
}

fn main() {
    if let Err(e) = run() {
        eprintln!("hi4pi_pack: {e}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), String> {
    let start = Instant::now();
    let a = parse_args(std::env::args().skip(1))?;
    let grid = output_grid(a.step)?;
    if !a.fwhm.is_finite() || a.fwhm < BEAM_DEG {
        return Err(format!("--fwhm {} is below the source beam of {BEAM_DEG} deg", a.fwhm));
    }
    let kernel = (a.fwhm * a.fwhm - BEAM_DEG * BEAM_DEG).sqrt();
    if a.vbin == 0 || a.vbin > N3 {
        return Err(format!("--vbin must be between 1 and {N3}"));
    }

    let bytes = std::fs::read(&a.fits).map_err(|e| format!("cannot read {}: {e}", a.fits))?;
    let (cards, offset) = parse_header(&bytes)?;
    validate_header(&cards)?;
    let data = offset
        .checked_add(N1 * N2 * N3 * 4)
        .and_then(|end| bytes.get(offset..end))
        .ok_or(format!("{} is truncated: the data is shorter than {N1} x {N2} x {N3} values", a.fits))?;
    let native = native_cube(data, N3)?;
    drop(bytes);
    let read = start.elapsed();

    let values = smooth_cube(&native, N3, &grid, kernel, a.vbin);
    let smoothed = start.elapsed() - read;

    let v1 = (1.0 - CRPIX3) * CDELT3; // CRVAL3 = 0, m/s
    let header = PackHeader {
        name: a.name,
        version: a.version,
        kind: "hi-cube".into(),
        created_at: utc_iso(SystemTime::now().duration_since(UNIX_EPOCH).map_err(|e| e.to_string())?.as_secs()),
        source: PackSource {
            name: "HI4PI (hi4pi_1.5deg.fits)".into(),
            url: "https://zenodo.org/records/5500447".into(),
            doi: "10.5281/zenodo.5500447".into(),
            md5: a.md5,
            license: "CC BY 4.0".into(),
            attribution: ATTRIBUTION.into(),
        },
        velocity: PackVelocity {
            // centre of the first bin
            v0_kms: (v1 + (a.vbin - 1) as f64 / 2.0 * CDELT3) / 1000.0,
            dv_kms: a.vbin as f64 * CDELT3 / 1000.0,
            nv: N3 / a.vbin,
            frame: "LSRK".into(),
            convention: "radio".into(),
        },
        grid,
        unit: "K".into(),
        dtype: "float16".into(),
        resolution: PackResolution {
            fwhm_deg: a.fwhm,
            source_beam_fwhm_deg: BEAM_DEG,
            kernel_fwhm_deg: kernel,
            velocity_bin: a.vbin as u32,
        },
    };
    let pack = write_pack(&header, &values).map_err(|e| e.to_string())?;
    if let Some(dir) = std::path::Path::new(&a.out).parent().filter(|d| !d.as_os_str().is_empty()) {
        std::fs::create_dir_all(dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    }
    std::fs::write(&a.out, &pack).map_err(|e| format!("cannot write {}: {e}", a.out))?;
    eprintln!(
        "{}: {} x {} x {} (l x b x v), FWHM {} deg (kernel {kernel:.4} deg), {} bytes; read {:.1} s, smoothed {:.1} s",
        a.out,
        header.grid.nl,
        header.grid.nb,
        header.velocity.nv,
        a.fwhm,
        pack.len(),
        read.as_secs_f64(),
        smoothed.as_secs_f64()
    );
    Ok(())
}

fn parse_args(mut it: impl Iterator<Item = String>) -> Result<Args, String> {
    let (Some(fits), Some(out)) = (it.next(), it.next()) else { return Err(USAGE.into()) };
    let mut flags = HashMap::new();
    while let Some(flag) = it.next() {
        let value = it.next().ok_or(format!("{flag} needs a value\n{USAGE}"))?;
        if flags.insert(flag.clone(), value).is_some() {
            return Err(format!("{flag} given twice"));
        }
    }
    fn take<T: std::str::FromStr>(
        flags: &mut HashMap<String, String>,
        flag: &str,
        default: Option<T>,
    ) -> Result<T, String> {
        match flags.remove(flag) {
            Some(v) => v.parse().map_err(|_| format!("{flag}: cannot read \"{v}\"")),
            None => default.ok_or(format!("{flag} is required\n{USAGE}")),
        }
    }
    let a = Args {
        fits,
        out,
        fwhm: take(&mut flags, "--fwhm", None)?,
        step: take(&mut flags, "--step", None)?,
        vbin: take(&mut flags, "--vbin", Some(1))?,
        version: take(&mut flags, "--version", Some(1))?,
        name: take(&mut flags, "--name", Some("hi4pi-sky".into()))?,
        md5: take(&mut flags, "--source-md5", None)?,
    };
    if let Some(flag) = flags.keys().next() {
        return Err(format!("unknown option {flag}\n{USAGE}"));
    }
    if a.md5.len() != 32 || !a.md5.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(format!("--source-md5 \"{}\" is not 32 hexadecimal digits", a.md5));
    }
    Ok(a)
}

/// Keyword values of the primary header (string values unquoted, trailing spaces removed) and the
/// offset of the data: the first 2880-byte boundary after the END card.
fn parse_header(bytes: &[u8]) -> Result<(Cards, usize), String> {
    let mut cards = Cards::new();
    for (n, card) in bytes.as_chunks::<80>().0.iter().enumerate() {
        let card = std::str::from_utf8(card)
            .ok()
            .filter(|c| c.is_ascii())
            .ok_or("the FITS header has no END card before non-ASCII bytes")?;
        let key = card[..8].trim_end();
        if key == "END" {
            return Ok((cards, ((n + 1) * 80).next_multiple_of(2880)));
        }
        if &card[8..10] != "= " {
            continue; // COMMENT, HISTORY, blank
        }
        let value = card_value(&card[10..]).ok_or(format!("FITS header: {key} has an unterminated string"))?;
        if cards.insert(key.to_string(), value).is_some() {
            return Err(format!("FITS header: {key} appears twice"));
        }
    }
    Err("the FITS header has no END card".into())
}

fn card_value(field: &str) -> Option<String> {
    let field = field.trim_start();
    let Some(rest) = field.strip_prefix('\'') else {
        return Some(field.split('/').next().unwrap_or("").trim().to_string());
    };
    let mut out = String::new();
    let mut chars = rest.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\'' {
            out.push(c);
        } else if chars.peek() == Some(&'\'') {
            chars.next(); // '' is a quote inside the string
            out.push('\'');
        } else {
            return Some(out.trim_end().to_string());
        }
    }
    None
}

fn validate_header(cards: &Cards) -> Result<(), String> {
    for (key, want) in &EXPECTED {
        let got = cards.get(*key).ok_or(format!("FITS header: {key} is missing"))?;
        let ok = match want {
            Want::Text(w) => got == w,
            Want::Number(w) => {
                got.replace(['D', 'd'], "E").parse::<f64>().is_ok_and(|g| (g - w).abs() <= 1e-9 * w.abs().max(1.0))
            }
        };
        if !ok {
            let want = match want {
                Want::Text(w) => w.to_string(),
                Want::Number(w) => w.to_string(),
            };
            return Err(format!(
                "FITS header: {key} is \"{got}\", expected \"{want}\" (this tool reads only hi4pi_1.5deg.fits)"
            ));
        }
    }
    Ok(())
}

/// The cube on the native grid in `[b][l][v]` order, from big-endian f32 FITS data (`data` holds
/// `N1 * N2 * nv` values, NAXIS1 fastest). Rows 1 and 363 (|b| = 90.5 deg) are dropped. Columns 1
/// and 723 (|l| = 180.5 deg) lie outside the map and are NaN in the file, so the 720 unique
/// longitudes come from columns 2..721; column 722 (l = -180 deg) must equal column 2 (l = +180 deg),
/// and columns 1 and 723, where they hold data, must equal their copies 721 and 3, bitwise or
/// within a relative 1e-6. NaN in a used
/// value is an error.
fn native_cube(data: &[u8], nv: usize) -> Result<Vec<f32>, String> {
    let at = |i0: usize, j0: usize, k: usize| {
        let o = ((k * N2 + j0) * N1 + i0) * 4;
        f32::from_be_bytes([data[o], data[o + 1], data[o + 2], data[o + 3]])
    };
    let same = |a: f32, b: f32| a.to_bits() == b.to_bits() || (a - b).abs() <= 1e-6 * a.abs().max(b.abs());
    // (repeated column, column used, may the repeat be NaN), 1-based
    for (copy, used, may_be_nan) in [(1, 721, true), (722, 2, false), (723, 3, true)] {
        for k in 0..nv {
            for j0 in 1..=NB {
                let (a, b) = (at(copy - 1, j0, k), at(used - 1, j0, k));
                if !(may_be_nan && a.is_nan()) && !same(a, b) {
                    return Err(format!(
                        "FITS columns {copy} and {used} (the same longitude {} deg) differ at row {}, channel {}: {a} vs {b}",
                        ((used as f64 - CRPIX1) * -0.5).rem_euclid(360.0),
                        j0 + 1,
                        k + 1
                    ));
                }
            }
        }
    }
    let mut out = vec![0f32; NB * NL * nv];
    let mut nan = 0usize;
    for (ib, row) in out.chunks_exact_mut(NL * nv).enumerate() {
        let j0 = ib + 1; // b = (j0 + 1 - CRPIX2) * 0.5 = -90 + 0.5 ib
        for k in 0..nv {
            for il in 0..NL {
                // l = 0.5 il = (i - CRPIX1) * -0.5 modulo 360: column i = CRPIX1 - il (1-based), wrapped
                // into the unique columns 2..721
                let i0 = (CRPIX1 as isize - 2 - il as isize).rem_euclid(NL as isize) as usize + 1;
                let v = at(i0, j0, k);
                nan += v.is_nan() as usize;
                row[il * nv + k] = v;
            }
        }
    }
    if nan > 0 {
        return Err(format!("{nan} NaN values in the used part of the FITS cube"));
    }
    Ok(out)
}

fn native_grid() -> PackGrid {
    PackGrid { frame: "galactic".into(), l0_deg: 0.0, dl_deg: 0.5, nl: NL, b0_deg: -90.0, db_deg: 0.5, nb: NB }
}

/// Output grid with spacing `step`: l = 0, step, ... < 360 and b = the multiples of `step` within
/// +-90 deg (symmetric about 0).
fn output_grid(step: f64) -> Result<PackGrid, String> {
    let nl = (360.0 / step).round();
    if step.is_nan() || step <= 0.0 || !nl.is_finite() || (nl * step - 360.0).abs() > 1e-9 {
        return Err(format!("--step {step} must divide 360 deg into a whole number of columns"));
    }
    let half = (90.0 / step + 1e-9).floor();
    Ok(PackGrid {
        frame: "galactic".into(),
        l0_deg: 0.0,
        dl_deg: step,
        nl: nl as usize,
        b0_deg: -half * step,
        db_deg: step,
        nb: 2 * half as usize + 1,
    })
}

/// Smooths the native cube (`nv` channels) to every point of `out` with a Gaussian kernel of
/// `kernel_deg` and averages `vbin` consecutive channels (the remainder is dropped); one row of `out`
/// at a time on every core.
fn smooth_cube(native: &[f32], nv: usize, out: &PackGrid, kernel_deg: f64, vbin: usize) -> Vec<f32> {
    let src = native_grid();
    let nv_out = nv / vbin;
    let mut values = vec![0f32; out.nb * out.nl * nv_out];
    let rows = Mutex::new(values.chunks_exact_mut(out.nl * nv_out).enumerate());
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get());
    std::thread::scope(|s| {
        for _ in 0..threads {
            s.spawn(|| {
                loop {
                    let Some((ib, row)) = rows.lock().unwrap().next() else { break };
                    let b = out.b0_deg + ib as f64 * out.db_deg;
                    for (il, cell) in row.chunks_exact_mut(nv_out).enumerate() {
                        let l = out.l0_deg + il as f64 * out.dl_deg;
                        let spectrum =
                            smooth_point(&src, |jb, jl| &native[(jb * NL + jl) * nv..][..nv], l, b, kernel_deg);
                        for (v, bin) in cell.iter_mut().zip(spectrum.chunks_exact(vbin)) {
                            *v = (bin.iter().sum::<f64>() / vbin as f64) as f32;
                        }
                    }
                }
            });
        }
    });
    values
}

/// ISO 8601 UTC time of a Unix timestamp (days to civil date after H. Hinnant, "chrono-Compatible
/// Low-Level Date Algorithms").
fn utc_iso(unix: u64) -> String {
    let (days, secs) = ((unix / 86_400) as i64, unix % 86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + (m <= 2) as i64;
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", secs / 3600, secs / 60 % 60, secs % 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The verified HI4PI header (8 December 2026) as FITS cards, with one value replaced or a key removed.
    fn header_with(change: Option<(&str, Option<&str>)>) -> Vec<u8> {
        let cards = [
            ("SIMPLE", "T"),
            ("BITPIX", "-32"),
            ("NAXIS", "3"),
            ("NAXIS1", "723"),
            ("NAXIS2", "363"),
            ("NAXIS3", "343"),
            ("OBJECT", "'HI4PI   '           / The HI 4-PI Survey"),
            ("RESTFRQ", "1420405751.77"),
            ("CDELT1", "-0.5"),
            ("CRPIX1", "362.0"),
            ("CRVAL1", "0.0"),
            ("CTYPE1", "'GLON-CAR'"),
            ("CUNIT1", "'deg     '"),
            ("CDELT2", "0.5"),
            ("CRPIX2", "182.0"),
            ("CRVAL2", "0.0"),
            ("CTYPE2", "'GLAT-CAR'"),
            ("CUNIT2", "'deg     '"),
            ("CRVAL3", "0.0"),
            ("CRPIX3", "171.921630003202"),
            ("CDELT3", "1288.21496912415"),
            ("CUNIT3", "'m/s     '"),
            ("CTYPE3", "'VRAD    '"),
            ("SPECSYS", "'LSRK    '"),
            ("BUNIT", "'K       '"),
            ("BMAJ", "1.5"),
            ("BMIN", "1.5"),
        ];
        let mut text = String::new();
        for (key, value) in cards {
            let value = match change {
                Some((k, None)) if k == key => continue,
                Some((k, Some(v))) if k == key => v,
                _ => value,
            };
            text.push_str(&format!("{key:<8}= {value:>20}"));
            while !text.len().is_multiple_of(80) {
                text.push(' ');
            }
        }
        text.push_str(&format!("{:<80}", "COMMENT a card without a value"));
        text.push_str(&format!("{:<80}", "END"));
        while !text.len().is_multiple_of(2880) {
            text.push(' ');
        }
        let mut bytes = text.into_bytes();
        bytes.extend_from_slice(&1.0f32.to_be_bytes());
        bytes
    }

    fn check(change: Option<(&str, Option<&str>)>) -> Result<(), String> {
        let (cards, _) = parse_header(&header_with(change))?;
        validate_header(&cards)
    }

    #[test]
    fn accepts_the_hi4pi_header() {
        let bytes = header_with(None);
        let (cards, offset) = parse_header(&bytes).unwrap();
        assert_eq!(offset, 2880);
        assert_eq!(cards["CTYPE3"], "VRAD");
        assert_eq!(cards["OBJECT"], "HI4PI");
        validate_header(&cards).unwrap();
    }

    #[test]
    fn rejects_a_different_header_with_a_clear_message() {
        for (key, bad) in [
            ("CTYPE1", "'GLON-TAN'"),
            ("CTYPE2", "'GLAT-SFL'"),
            ("CTYPE3", "'FREQ    '"),
            ("CUNIT3", "'km/s    '"),
            ("SPECSYS", "'BARYCENT'"),
            ("BUNIT", "'Jy/beam '"),
            ("BITPIX", "16"),
            ("NAXIS1", "720"),
            ("NAXIS3", "342"),
            ("BMAJ", "1.6"),
            ("BMIN", "1.4"),
            ("CRVAL1", "180.0"),
            ("CRVAL2", "0.5"),
            ("CRPIX1", "361.0"),
            ("CDELT1", "0.5"),
            ("CDELT3", "1288.2"),
        ] {
            let err = check(Some((key, Some(bad)))).unwrap_err();
            let shown = bad.trim_matches('\'').trim();
            assert!(err.contains(key) && err.contains(shown) && err.contains("expected"), "{key}: {err}");
        }
        let err = check(Some(("SPECSYS", None))).unwrap_err();
        assert!(err.contains("SPECSYS") && err.contains("missing"), "{err}");
    }

    #[test]
    fn rejects_a_header_without_end() {
        let mut bytes = header_with(None);
        let end = bytes.windows(3).position(|w| w == b"END").unwrap();
        bytes[end..end + 3].copy_from_slice(b"XYZ");
        assert!(parse_header(&bytes).unwrap_err().contains("END"));
    }

    /// FITS data in NAXIS1-fastest order with value 2 l + 1000 j0 + 10^6 k, where l is the column's
    /// longitude in [0, 360) and j0 the 0-based row: duplicate columns hold equal values. As in the
    /// real file, rows j0 = 0 and 362 (|b| = 90.5 deg) and columns 1 and 723 (|l| = 180.5 deg) are NaN.
    fn fake_data(nv: usize) -> Vec<f32> {
        let mut v = Vec::with_capacity(N1 * N2 * nv);
        for k in 0..nv {
            for j0 in 0..N2 {
                for i0 in 0..N1 {
                    let l = ((i0 as f64 + 1.0 - 362.0) * -0.5).rem_euclid(360.0);
                    let x = if j0 == 0 || j0 == N2 - 1 || i0 == 0 || i0 == N1 - 1 {
                        f32::NAN
                    } else {
                        (2.0 * l) as f32 + 1000.0 * j0 as f32 + 1e6 * k as f32
                    };
                    v.push(x);
                }
            }
        }
        v
    }

    fn be_bytes(v: &[f32]) -> Vec<u8> {
        v.iter().flat_map(|x| x.to_be_bytes()).collect()
    }

    #[test]
    fn native_grid_uses_each_longitude_once_in_ascending_order_and_drops_rows_beyond_the_poles() {
        let nv = 2;
        let cube = native_cube(&be_bytes(&fake_data(nv)), nv).unwrap();
        assert_eq!(cube.len(), NB * NL * nv);
        for ib in 0..NB {
            for il in 0..NL {
                for k in 0..nv {
                    // l = 0.5 il, b = -90 + 0.5 ib, from FITS row j0 = ib + 1
                    let want = il as f32 + 1000.0 * (ib + 1) as f32 + 1e6 * k as f32;
                    assert_eq!(cube[(ib * NL + il) * nv + k], want, "ib {ib} il {il} k {k}");
                }
            }
        }
    }

    #[test]
    fn rejects_duplicate_columns_that_differ() {
        let nv = 2;
        // column i = 722 (l = -180 deg) of row j = 101, channel 2 no longer matches column 2 (l = 180 deg)
        let mut data = fake_data(nv);
        data[(N2 + 100) * N1 + 721] *= 1.001;
        let err = native_cube(&be_bytes(&data), nv).unwrap_err();
        assert!(err.contains("columns 722 and 2") && err.contains("differ"), "{err}");

        // an outer column (|l| = 180.5 deg) may hold data only if it equals its copy
        let mut data = fake_data(nv);
        for j0 in 1..N2 - 1 {
            data[j0 * N1] = data[j0 * N1 + 720];
        }
        native_cube(&be_bytes(&data), nv).unwrap();
        data[50 * N1] += 1.0;
        let err = native_cube(&be_bytes(&data), nv).unwrap_err();
        assert!(err.contains("columns 1 and 721") && err.contains("differ"), "{err}");
    }

    #[test]
    fn rejects_nan_in_the_used_cube() {
        let nv = 2;
        let mut data = fake_data(nv);
        data[(N2 + 5) * N1 + 10] = f32::NAN;
        data[7 * N1 + 400] = f32::NAN;
        let err = native_cube(&be_bytes(&data), nv).unwrap_err();
        assert!(err.contains("2 NaN"), "{err}");
    }

    #[test]
    fn output_grids() {
        let g = output_grid(1.0).unwrap();
        assert_eq!((g.l0_deg, g.dl_deg, g.nl, g.b0_deg, g.db_deg, g.nb), (0.0, 1.0, 360, -90.0, 1.0, 181));
        let g = output_grid(4.0).unwrap();
        assert_eq!((g.l0_deg, g.dl_deg, g.nl, g.b0_deg, g.db_deg, g.nb), (0.0, 4.0, 90, -88.0, 4.0, 45));
        assert!(output_grid(0.7).is_err());
        assert!(output_grid(0.0).is_err());
        assert!(output_grid(-1.0).is_err());
    }

    /// With a zero kernel each output cell is the native pixel at its (l, b), placed in [b][l][v]
    /// order, and `vbin` averages consecutive channels (the remainder is dropped).
    #[test]
    fn smoothed_cube_cells_and_channel_bins() {
        let nv = 5;
        let mut native = Vec::with_capacity(NB * NL * nv);
        for ib in 0..NB {
            for il in 0..NL {
                let (l, b) = (il as f32 * 0.5, -90.0 + ib as f32 * 0.5);
                native.extend_from_slice(&[l, l + 2.0, b, b, 99.0]);
            }
        }
        let g = output_grid(4.0).unwrap();
        let cube = smooth_cube(&native, nv, &g, 0.0, 2);
        assert_eq!(cube.len(), g.nb * g.nl * 2);
        for ib in 0..g.nb {
            for il in 0..g.nl {
                let (l, b) = (il as f32 * 4.0, -88.0 + ib as f32 * 4.0);
                assert_eq!(&cube[(ib * g.nl + il) * 2..][..2], &[l + 1.0, b], "ib {ib} il {il}");
            }
        }
    }

    #[test]
    fn utc_dates() {
        assert_eq!(utc_iso(0), "1970-01-01T00:00:00Z");
        assert_eq!(utc_iso(951_782_400), "2000-02-29T00:00:00Z");
        assert_eq!(utc_iso(1_700_000_000), "2023-11-14T22:13:20Z");
        assert_eq!(utc_iso(1_798_761_599), "2026-12-31T23:59:59Z");
    }
}
