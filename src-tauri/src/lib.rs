//! Tauri layer: the `rt-core` computations and `rt-observe` recording exposed to the UI as commands.

mod astro_cmd;
mod commands;
pub mod observe;
pub mod packs;
mod processing_cmd;

use tauri::{Manager, Runtime, WindowEvent};

/// Registers all IPC commands. Shared with the contract test, which runs on the mock runtime.
pub fn with_commands<R: Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder.invoke_handler(tauri::generate_handler![
        commands::dish_defaults,
        commands::dish_compute,
        commands::dish_export_csv,
        commands::app_platform,
        astro_cmd::astro_pointing,
        observe::observe_settings_get,
        observe::observe_settings_set,
        observe::observe_synthetic_defaults,
        observe::observe_start,
        observe::observe_stop,
        observe::observe_status,
        observe::observe_list_local,
        observe::observe_read_spectra,
        observe::observe_read_flags,
        observe::observe_live_rows,
        observe::observe_delete_local,
        observe::observe_mark_uploaded,
        observe::observe_clear_uploaded,
        observe::observe_import,
        observe::observe_update_text,
        packs::packs_list,
        packs::packs_download,
        packs::packs_download_cancel,
        packs::packs_install_file,
        packs::packs_remove,
        processing_cmd::process_observation,
        processing_cmd::processing_get,
        processing_cmd::processing_export_csv,
        processing_cmd::reference_suggest,
        processing_cmd::processing_suggest_same_reference,
        processing_cmd::processing_tangents,
        processing_cmd::processing_tangents_export_csv,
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
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            // The updater is configured by the build overlay (scripts/lib/tauri-overlay.mjs); without
            // it the plugin is not registered and the app never contacts an update server.
            if app.config().plugins.0.contains_key("updater") {
                // A failure here must not prevent startup; the interface reports the failed check.
                if let Err(error) = app.handle().plugin(tauri_plugin_updater::Builder::new().build()) {
                    eprintln!("The updater could not be started: {error}");
                }
            }
            let observations = app.path().app_data_dir()?.join("observations");
            let settings = app.path().app_config_dir()?.join("settings.json");
            app.manage(observe::ObserveState::open(observations, settings, &device_name())?);
            app.manage(packs::PacksState::open(app.path().app_data_dir()?.join("packs"))?);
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
