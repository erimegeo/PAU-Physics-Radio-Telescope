//! Computation core of the radio telescope app.
//!
//! Every function here is pure: it takes an input struct and returns an output struct.
//! UI, file system, network and clock stay outside this crate.

pub mod constants;
pub mod dish;
pub mod observation;
pub mod spectrum;
pub mod synthetic;
pub mod validation;
