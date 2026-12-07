//! Gaussian smoothing on the sphere for whole-sky galactic CAR grids (360 deg in longitude with
//! wrap-around, latitude rows within -90..+90 deg).
//!
//! The data pack generator smooths the HI4PI cube with it; the sky model uses it to convolve a pack
//! to the dish beam.

use crate::pack::PackGrid;

/// Kernels narrower than this (degrees) return the nearest grid pixel.
const MIN_FWHM_DEG: f64 = 1e-9;

/// Normalized weights `(ib, il, w)` of the grid pixels for a Gaussian kernel of `fwhm_deg` centred
/// on (`l_deg`, `b_deg`). The weight is exp(-d^2 / 2 sigma^2) times the pixel's solid angle, where d
/// is the great-circle distance and sigma = FWHM / (2 sqrt(2 ln 2)); only pixels with d <= 4 sigma
/// count. With a kernel narrower than the grid (no pixel within 4 sigma) or FWHM 0, the nearest
/// pixel gets weight 1.
fn weights(grid: &PackGrid, l_deg: f64, b_deg: f64, fwhm_deg: f64) -> Vec<(usize, usize, f64)> {
    let nearest = || {
        let ib = ((b_deg - grid.b0_deg) / grid.db_deg).round().clamp(0.0, (grid.nb - 1) as f64) as usize;
        let il = ((l_deg - grid.l0_deg) / grid.dl_deg).round().rem_euclid(grid.nl as f64) as usize % grid.nl;
        vec![(ib, il, 1.0)]
    };
    if fwhm_deg < MIN_FWHM_DEG {
        return nearest();
    }
    let sigma = (fwhm_deg / (2.0 * (2.0 * 2f64.ln()).sqrt())).to_radians();
    let r = 4.0 * sigma;
    let (b, l) = (b_deg.to_radians(), l_deg.to_radians());
    let (sin_b, cos_b) = b.sin_cos();
    let half_db = grid.db_deg.abs() / 2.0;
    let nl = grid.nl as isize;
    let centre = ((l_deg - grid.l0_deg) / grid.dl_deg).round() as isize;

    // Rows within b +- 4 sigma (great-circle distance >= latitude difference); the margin leaves
    // boundary rows to the exact distance test.
    let row_at = |db_deg: f64| (b_deg + db_deg - grid.b0_deg) / grid.db_deg;
    let (t1, t2) = (row_at(-r.to_degrees()), row_at(r.to_degrees()));
    let lo = (t1.min(t2) - 1e-9).ceil().max(0.0);
    let hi = (t1.max(t2) + 1e-9).floor().min((grid.nb - 1) as f64);

    let mut out = Vec::new();
    let mut sum = 0.0;
    let mut ib = lo;
    while ib <= hi {
        let row = ib as usize;
        let b_row_deg = grid.b0_deg + ib * grid.db_deg;
        let b_row = b_row_deg.to_radians();
        // CAR pixel solid angle / |dl|, exact at the pole rows too.
        let area =
            (b_row_deg + half_db).min(90.0).to_radians().sin() - (b_row_deg - half_db).max(-90.0).to_radians().sin();
        // Largest longitude offset on this row within 4 sigma, from
        // cos r = sin b sin b_row + cos b cos b_row cos dl, plus one column of margin. Every longitude
        // when the circle covers the whole row or the target or the row is (nearly) at a pole, where
        // the division would lose precision.
        let denom = cos_b * b_row.cos();
        let cos_dl = (r.cos() - sin_b * b_row.sin()) / denom;
        let half = if denom <= 1e-6 || cos_dl <= -1.0 || r >= std::f64::consts::PI {
            nl
        } else {
            (cos_dl.min(1.0).acos().to_degrees() / grid.dl_deg.abs()).ceil() as isize + 1
        };
        let (first, count) = if 2 * half + 1 >= nl { (0, nl) } else { (centre - half, 2 * half + 1) };
        for k in first..first + count {
            let il = k.rem_euclid(nl) as usize;
            let dl = (grid.l0_deg + il as f64 * grid.dl_deg).to_radians() - l;
            // Haversine: stable for small distances.
            let h = ((b_row - b) / 2.0).sin().powi(2) + cos_b * b_row.cos() * (dl / 2.0).sin().powi(2);
            let d = 2.0 * h.sqrt().min(1.0).asin();
            if d <= r {
                let w = (-d * d / (2.0 * sigma * sigma)).exp() * area;
                sum += w;
                out.push((row, il, w));
            }
        }
        ib += 1.0;
    }
    if out.is_empty() || sum <= 0.0 {
        return nearest();
    }
    for p in &mut out {
        p.2 /= sum;
    }
    out
}

/// Weighted mean spectrum around (`l_deg`, `b_deg`) for a Gaussian kernel of `fwhm_deg` (see
/// [`weights`]); `spectrum(ib, il)` reads the grid's spectrum at row `ib`, column `il`, and every
/// spectrum must have the same length. The grid must span 360 deg in longitude (`nl * |dl| = 360`).
pub fn smooth_point<S: AsRef<[f32]>>(
    grid: &PackGrid,
    spectrum: impl Fn(usize, usize) -> S,
    l_deg: f64,
    b_deg: f64,
    fwhm_deg: f64,
) -> Vec<f64> {
    let mut acc: Vec<f64> = Vec::new();
    for (ib, il, w) in weights(grid, l_deg, b_deg, fwhm_deg) {
        let s = spectrum(ib, il);
        let s = s.as_ref();
        if acc.is_empty() {
            acc.resize(s.len(), 0.0);
        }
        assert_eq!(s.len(), acc.len(), "spectra of different lengths");
        for (a, &v) in acc.iter_mut().zip(s) {
            *a += w * v as f64;
        }
    }
    acc
}

#[cfg(test)]
#[path = "sphere_tests.rs"]
mod tests;
