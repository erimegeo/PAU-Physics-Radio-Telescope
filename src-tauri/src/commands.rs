//! Dish commands. The computation is in `rt-core`; this module adds the IPC binding and the CSV export
//! shared with the processing screen.

use rt_core::dish::{self, DishInput, DishOutput, FieldError};
use tauri::{AppHandle, Runtime};
use tauri_plugin_dialog::DialogExt;

/// UTF-8 byte order mark; without it Excel misreads non-ASCII characters.
const UTF8_BOM: &str = "\u{FEFF}";

#[tauri::command]
pub fn dish_defaults() -> DishInput {
    DishInput::default()
}

#[tauri::command]
pub fn dish_compute(input: DishInput) -> Result<DishOutput, Vec<FieldError>> {
    dish::compute(&input)
}

/// Writes the rib table as CSV to a location chosen in a save dialog.
/// Returns the saved path, or `None` if the dialog is canceled.
#[tauri::command]
pub async fn dish_export_csv<R: Runtime>(app: AppHandle<R>, input: DishInput) -> Result<Option<String>, String> {
    let output =
        dish::compute(&input).map_err(|errors| errors.into_iter().map(|e| e.message).collect::<Vec<_>>().join(" "))?;
    save_csv(&app, "Save rib table", "rib-table.csv", &dish::rib_table_csv(&output.rib_table))
}

/// Writes `csv` (with a UTF-8 byte order mark) to a location chosen in a save dialog that proposes
/// `file_name`. Returns the saved path, or `None` if the dialog is canceled.
pub(crate) fn save_csv<R: Runtime>(
    app: &AppHandle<R>,
    title: &str,
    file_name: &str,
    csv: &str,
) -> Result<Option<String>, String> {
    let Some(target) =
        app.dialog().file().set_title(title).set_file_name(file_name).add_filter("CSV", &["csv"]).blocking_save_file()
    else {
        return Ok(None);
    };

    let path = target.into_path().map_err(|e| format!("The selected location cannot be used: {e}"))?;
    std::fs::write(&path, format!("{UTF8_BOM}{csv}")).map_err(|e| format!("Could not write the file: {e}"))?;

    Ok(Some(path.display().to_string()))
}

/// Platform key in the form used by the updater manifest (`darwin-aarch64`, `windows-x86_64`,
/// `linux-x86_64`): operating system and CPU architecture, with `macos` named `darwin`.
fn platform_key(os: &str, arch: &str) -> String {
    let os = if os == "macos" { "darwin" } else { os };
    format!("{os}-{arch}")
}

#[tauri::command]
pub fn app_platform() -> String {
    platform_key(std::env::consts::OS, std::env::consts::ARCH)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn platform_key_uses_the_updater_naming() {
        assert_eq!(platform_key("macos", "aarch64"), "darwin-aarch64");
        assert_eq!(platform_key("macos", "x86_64"), "darwin-x86_64");
        assert_eq!(platform_key("windows", "x86_64"), "windows-x86_64");
        assert_eq!(platform_key("linux", "x86_64"), "linux-x86_64");
    }

    #[test]
    fn app_platform_matches_the_build_target() {
        let key = app_platform();
        assert!(key.ends_with(std::env::consts::ARCH));
        assert!(!key.starts_with("macos"));
    }
}
