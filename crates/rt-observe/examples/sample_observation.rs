//! Records short observations with the synthetic source into the given folder and prints their IDs, one per line.
//!
//!   cargo run -q -p rt-observe --example sample_observation -- <folder> [observation count] [spectrum count]
//!
//! The end-to-end tests (`tests/integration`) use this to work with files the app actually produces.

use rt_core::observation::ObservationSetup;
use rt_core::spectrum::SpectrumSource;
use rt_core::synthetic::{SyntheticParams, SyntheticSource};
use rt_observe::{Draft, Limits, MAX_UPLOAD_BYTES, Session, Store};

fn main() {
    let mut args = std::env::args().skip(1);
    let dir = args.next().expect("usage: sample_observation <folder> [observation count] [spectrum count]");
    let observations: u32 = args.next().map_or(1, |text| text.parse().expect("observation count must be an integer"));
    let spectra: u64 = args.next().map_or(5, |text| text.parse().expect("spectrum count must be an integer"));

    let store = Store::open(&dir).expect("could not open the folder");
    for index in 0..observations {
        let params = SyntheticParams { seed: 7 + index, ..SyntheticParams::default() };
        let source = SyntheticSource::new(params.clone()).expect("default parameters are valid");
        let setup = ObservationSetup {
            target_name: format!("End-to-end test {}", index + 1),
            notes: "Synthetic source, automated test.".into(),
            device_name: "test-device".into(),
            ..ObservationSetup::default()
        };
        let draft = Draft::starting_now(setup, source.format(), source.kind(), Some(params), env!("CARGO_PKG_VERSION"));
        let limits = Limits { time_scale: 0.0, max_spectra: Some(spectra), max_bytes: MAX_UPLOAD_BYTES };
        let outcome =
            Session::start(&store, Box::new(source), draft, limits, |_| {}).expect("recording did not start").wait();
        println!("{}", outcome.meta.expect("observation was not saved").id);
        // Keep the start times of the observations distinct.
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
}
