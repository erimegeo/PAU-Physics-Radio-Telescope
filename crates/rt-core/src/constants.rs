//! Physical constants.

/// Speed of light, m/s (exact by definition).
pub const C: f64 = 299_792_458.0;

/// Rest frequency of the 21 cm line of neutral hydrogen, MHz.
/// This is the default frequency of the tools (source S8, see README references).
pub const HI_REST_MHZ: f64 = 1420.405;

/// Coefficient in the approximate beamwidth relation: θ ≈ 70·λ/D degrees.
pub const BEAMWIDTH_FACTOR_DEG: f64 = 70.0;

/// Rest frequency of the 21 cm (hyperfine) line of neutral hydrogen, Hz.
/// The measured value is 1 420 405 751.768 Hz (source S32). The line position in the spectrum and
/// the future velocity axis are computed from this value; `HI_REST_MHZ` is it rounded to three decimals.
pub const HI_REST_HZ: f64 = 1_420_405_751.768;
