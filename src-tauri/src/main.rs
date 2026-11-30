// Suppresses the extra console window on Windows in release builds; required.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    pau_radio_telescope_lib::run()
}
