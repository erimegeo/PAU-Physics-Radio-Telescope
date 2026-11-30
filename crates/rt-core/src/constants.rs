//! Physical constants.

/// Speed of light in vacuum [m/s] (exact, SI definition).
pub const C: f64 = 299_792_458.0;

/// Rest frequency of the HI 21 cm line in MHz (S8). Default observing frequency.
pub const HI_REST_MHZ: f64 = 1420.405;

/// Coefficient k of the half-power beamwidth approximation θ_HPBW ≈ k λ/D (deg).
pub const BEAMWIDTH_FACTOR_DEG: f64 = 70.0;

/// Rest frequency of the HI hyperfine transition in Hz (Hellwig et al. 1970; S32).
/// Reference for the line position and for the planned velocity axis. `HI_REST_MHZ` is this
/// value rounded to 1 kHz.
pub const HI_REST_HZ: f64 = 1_420_405_751.768;
