//! Tauri layer: the `rt-core` computations and `rt-observe` recording exposed to the UI as commands.

mod commands;
pub mod observe;

use tauri::{Manager, Runtime, WindowEvent};

/// Registers all IPC commands. Shared with the contract test, which runs on the mock runtime.
pub fn with_commands<R: Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder.invoke_handler(tauri::generate_handler![
        commands::dish_defaults,
        commands::dish_compute,
        commands::dish_export_csv,
        observe::observe_settings_get,
        observe::observe_settings_set,
        observe::observe_synthetic_defaults,
        observe::observe_start,
        observe::observe_stop,
        observe::observe_status,
        observe::observe_list_local,
        observe::observe_read_spectra,
        observe::observe_delete_local,
        observe::observe_mark_uploaded,
        observe::observe_clear_uploaded,
    ])
}

/// Host name without the `.local` suffix, truncated to `MAX_DEVICE_NAME` characters; default
/// device name of new observations.
fn device_name() -> String {
    let host = gethostname::gethostname().to_string_lossy().into_owned();
    let short = host.strip_suffix(".local").unwrap_or(&host);
    short.chars().take(rt_core::observation::MAX_DEVICE_NAME).collect()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    with_commands(tauri::Builder::default())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let observations = app.path().app_data_dir()?.join("observations");
            let settings = app.path().app_config_dir()?.join("settings.json");
            app.manage(observe::ObserveState::open(observations, settings, &device_name())?);
            Ok(())
        })
        .on_window_event(|window, event| {
            // A recording in progress is stopped and saved locally when the window closes.
            if let WindowEvent::CloseRequested { .. } = event
                && let Some(state) = window.try_state::<observe::ObserveState>()
            {
                state.shutdown();
            }
        })
        .run(tauri::generate_context!())
        .expect("Failed to start the Tauri application");
}
