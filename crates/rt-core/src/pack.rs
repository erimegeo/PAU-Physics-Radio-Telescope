//! Data pack format: one binary file holding versioned reference data (an HI sky cube).
//!
//! Layout: the 8 magic bytes `RTPACK1\n`, a u32 little-endian header length, the UTF-8 JSON header,
//! then the data as float16 little-endian in `[b][l][v]` order (each direction's spectrum is
//! contiguous). The u32 header length counts the JSON plus its padding: after the JSON the header is
//! padded with spaces (0x20, valid JSON whitespace) so the data offset `8 + 4 + length` is a
//! multiple of 8.

use serde::{Deserialize, Serialize};

const MAGIC: &[u8; 8] = b"RTPACK1\n";

/// Attribution text every place that shows a pack must display.
pub const ATTRIBUTION: &str = "HI4PI Collaboration, Ben Bekhti, N., et al. 2016, A&A 594, A116; data: Zenodo, doi:10.5281/zenodo.5500447 (CC BY 4.0)";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackSource {
    pub name: String,
    pub url: String,
    pub doi: String,
    pub md5: String,
    pub license: String,
    pub attribution: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackGrid {
    pub frame: String,
    pub l0_deg: f64,
    pub dl_deg: f64,
    pub nl: usize,
    pub b0_deg: f64,
    pub db_deg: f64,
    pub nb: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackVelocity {
    pub v0_kms: f64,
    pub dv_kms: f64,
    pub nv: usize,
    pub frame: String,
    pub convention: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackResolution {
    /// Total effective resolution of the pack.
    pub fwhm_deg: f64,
    pub source_beam_fwhm_deg: f64,
    pub kernel_fwhm_deg: f64,
    /// How many source channels were averaged into one.
    pub velocity_bin: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackHeader {
    pub name: String,
    pub version: u32,
    pub kind: String,
    pub created_at: String,
    pub source: PackSource,
    pub grid: PackGrid,
    pub velocity: PackVelocity,
    pub unit: String,
    pub dtype: String,
    pub resolution: PackResolution,
}

impl PackHeader {
    /// Number of values (`nb * nl * nv`); overflow and zero dimensions are errors.
    pub fn count(&self) -> Result<usize, PackError> {
        let (nb, nl, nv) = (self.grid.nb, self.grid.nl, self.velocity.nv);
        if nb == 0 || nl == 0 || nv == 0 {
            return Err(PackError::BadDimensions(format!(
                "grid is {nb} x {nl} x {nv}; every dimension must be at least 1"
            )));
        }
        nb.checked_mul(nl)
            .and_then(|n| n.checked_mul(nv))
            .filter(|n| n.checked_mul(2).is_some())
            .ok_or_else(|| PackError::BadDimensions(format!("grid {nb} x {nl} x {nv} is too large")))
    }

    fn validate(&self) -> Result<(), PackError> {
        if self.kind != "hi-cube" {
            return Err(PackError::UnknownKind(self.kind.clone()));
        }
        if self.dtype != "float16" {
            return Err(PackError::UnknownDtype(self.dtype.clone()));
        }
        for (what, got, want) in [
            ("grid frame", &self.grid.frame, "galactic"),
            ("velocity frame", &self.velocity.frame, "LSRK"),
            ("velocity convention", &self.velocity.convention, "radio"),
            ("unit", &self.unit, "K"),
        ] {
            if got != want {
                return Err(PackError::Unsupported(format!("{what} \"{got}\" (expected \"{want}\")")));
            }
        }
        self.count()?;
        // A whole-sky CAR grid, as `sphere::smooth_point` and `sky::beam_profile` assume: 360 deg of
        // longitude and every row on the sphere (1e-9 deg tolerance for rounding).
        let g = &self.grid;
        let step_ok = |d: f64| d.is_finite() && d != 0.0;
        if !(step_ok(g.dl_deg) && step_ok(g.db_deg) && g.l0_deg.is_finite()) {
            return Err(PackError::BadDimensions(format!(
                "grid steps {} and {} deg must be finite and non-zero, l0 {} finite",
                g.dl_deg, g.db_deg, g.l0_deg
            )));
        }
        if (g.nl as f64 * g.dl_deg.abs() - 360.0).abs() > 1e-9 {
            return Err(PackError::BadDimensions(format!("{} columns of {} deg do not span 360 deg", g.nl, g.dl_deg)));
        }
        let last_b = g.b0_deg + (g.nb - 1) as f64 * g.db_deg;
        if ![g.b0_deg, last_b].iter().all(|b| b.abs() <= 90.0 + 1e-9) {
            return Err(PackError::BadDimensions(format!("rows from {} to {last_b} deg leave -90..+90", g.b0_deg)));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum PackError {
    BadMagic,
    Truncated,
    InvalidJson(String),
    SizeMismatch {
        expected: usize,
        found: usize,
    },
    UnknownDtype(String),
    UnknownKind(String),
    /// A frame, convention or unit this version does not support.
    Unsupported(String),
    /// A zero or overflowing dimension, or a grid that does not cover the sphere.
    BadDimensions(String),
    /// The header length leaves the data unaligned (offset not a multiple of 8).
    Misaligned,
}

impl std::fmt::Display for PackError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::BadMagic => write!(f, "not a data pack (bad magic bytes)"),
            Self::Truncated => write!(f, "the data pack file is truncated"),
            Self::InvalidJson(e) => write!(f, "the data pack header is not valid JSON: {e}"),
            Self::SizeMismatch { expected, found } => {
                write!(f, "the data pack size does not match its header: expected {expected} values, found {found}")
            }
            Self::UnknownDtype(d) => write!(f, "unknown data type \"{d}\" in the data pack"),
            Self::UnknownKind(k) => write!(f, "unknown data pack kind \"{k}\""),
            Self::Unsupported(m) => write!(f, "unsupported data pack field: {m}"),
            Self::BadDimensions(m) => write!(f, "invalid data pack dimensions: {m}"),
            Self::Misaligned => write!(f, "the data pack header is not aligned to 8 bytes"),
        }
    }
}

impl std::error::Error for PackError {}

/// IEEE 754 binary16 from f32: round to nearest, ties to even; NaN becomes a quiet NaN.
pub fn f32_to_f16(x: f32) -> u16 {
    let b = x.to_bits();
    let sign = ((b >> 16) & 0x8000) as u16;
    let exp = ((b >> 23) & 0xFF) as i32;
    let man = b & 0x007F_FFFF;
    if exp == 0xFF {
        return sign | if man == 0 { 0x7C00 } else { 0x7E00 };
    }
    let e = exp - 127 + 15;
    if e >= 31 {
        return sign | 0x7C00;
    }
    let (mut h, rem, half) = if e <= 0 {
        let shift = 14 - e; // subnormal result: shift the implicit-one mantissa right
        if shift > 24 {
            return sign;
        }
        let m = man | 0x0080_0000;
        (m >> shift, m & ((1 << shift) - 1), 1u32 << (shift - 1))
    } else {
        (((e as u32) << 10) | (man >> 13), man & 0x1FFF, 0x1000)
    };
    if rem > half || (rem == half && h & 1 == 1) {
        h += 1; // a carry correctly rolls into the exponent, up to infinity
    }
    sign | h as u16
}

pub fn f16_to_f32(h: u16) -> f32 {
    let sign = ((h as u32) & 0x8000) << 16;
    let exp = ((h >> 10) & 0x1F) as u32;
    let man = (h & 0x03FF) as u32;
    match exp {
        0 => {
            let v = man as f32 * 2f32.powi(-24); // exact
            if sign != 0 { -v } else { v }
        }
        31 => f32::from_bits(sign | 0x7F80_0000 | (man << 13) | if man != 0 { 0x0040_0000 } else { 0 }),
        _ => f32::from_bits(sign | ((exp + 112) << 23) | (man << 13)),
    }
}

/// Serialize a pack. `values` must hold `nb * nl * nv` values in `[b][l][v]` order.
pub fn write_pack(header: &PackHeader, values: &[f32]) -> Result<Vec<u8>, PackError> {
    header.validate()?;
    let count = header.count()?;
    if values.len() != count {
        return Err(PackError::SizeMismatch { expected: count, found: values.len() });
    }
    let mut json = serde_json::to_vec(header).map_err(|e| PackError::InvalidJson(e.to_string()))?;
    while !(12 + json.len()).is_multiple_of(8) {
        json.push(b' ');
    }
    let mut out = Vec::with_capacity(12 + json.len() + 2 * values.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&(json.len() as u32).to_le_bytes());
    out.extend_from_slice(&json);
    for &v in values {
        out.extend_from_slice(&f32_to_f16(v).to_le_bytes());
    }
    Ok(out)
}

/// Parse and validate the header; returns it with the offset where the data starts.
pub fn read_header(bytes: &[u8]) -> Result<(PackHeader, usize), PackError> {
    if bytes.len() < 8 {
        return Err(PackError::Truncated);
    }
    if &bytes[..8] != MAGIC {
        return Err(PackError::BadMagic);
    }
    let len = bytes
        .get(8..12)
        .ok_or(PackError::Truncated)?
        .try_into()
        .map(u32::from_le_bytes)
        .map_err(|_| PackError::Truncated)? as usize;
    let end = 12usize.checked_add(len).ok_or(PackError::Truncated)?;
    if !end.is_multiple_of(8) {
        return Err(PackError::Misaligned);
    }
    let json = bytes.get(12..end).ok_or(PackError::Truncated)?;
    let header: PackHeader = serde_json::from_slice(json).map_err(|e| PackError::InvalidJson(e.to_string()))?;
    header.validate()?;
    Ok((header, end))
}

/// A parsed HI cube; values stay float16 in memory.
#[derive(Debug, Clone, PartialEq)]
pub struct HiCube {
    pub header: PackHeader,
    data: Vec<u16>,
}

impl HiCube {
    pub fn parse(bytes: &[u8]) -> Result<HiCube, PackError> {
        let (header, off) = read_header(bytes)?;
        let body = &bytes[off..];
        let data = body.as_chunks::<2>().0.iter().map(|&c| u16::from_le_bytes(c)).collect();
        if body.len() % 2 == 1 {
            return Err(PackError::SizeMismatch { expected: header.count()?, found: body.len() / 2 + 1 });
        }
        Self::from_parts(header, data)
    }

    /// Build a cube from an already read header and its values (float16 bit patterns).
    pub fn from_parts(header: PackHeader, data: Vec<u16>) -> Result<HiCube, PackError> {
        let count = header.count()?;
        if data.len() != count {
            return Err(PackError::SizeMismatch { expected: count, found: data.len() });
        }
        Ok(HiCube { header, data })
    }

    /// The spectrum toward grid cell (`ib`, `il`); panics when out of range.
    pub fn spectrum(&self, ib: usize, il: usize) -> Vec<f32> {
        let nv = self.header.velocity.nv;
        let at = (ib * self.header.grid.nl + il) * nv;
        self.data[at..at + nv].iter().map(|&h| f16_to_f32(h)).collect()
    }

    pub fn velocity_kms(&self, k: usize) -> f64 {
        self.header.velocity.v0_kms + k as f64 * self.header.velocity.dv_kms
    }

    pub fn grid_l(&self, il: usize) -> f64 {
        self.header.grid.l0_deg + il as f64 * self.header.grid.dl_deg
    }

    pub fn grid_b(&self, ib: usize) -> f64 {
        self.header.grid.b0_deg + ib as f64 * self.header.grid.db_deg
    }
}

#[cfg(test)]
#[path = "pack_tests.rs"]
mod tests;
