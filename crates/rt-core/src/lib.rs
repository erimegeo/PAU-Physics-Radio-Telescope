//! Numerical core of the radio telescope software: dish geometry, spectrum format, observation
//! metadata and the synthetic spectrum model.
//!
//! All functions are pure; the crate does no I/O and does not read the clock.

pub mod astro;
pub mod constants;
pub mod dish;
pub mod fft;
pub mod observation;
pub mod pack;
pub mod processing;
pub mod reference;
pub mod sky;
pub mod spectrum;
pub mod sphere;
pub mod synthetic;
pub mod validation;
