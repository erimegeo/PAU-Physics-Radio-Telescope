//! Commands called by the UI. Computation happens in `rt-core`; this file only bridges and handles files.

use rt_core::dish::{self, DishInput, DishOutput, FieldError};
use tauri::{AppHandle, Runtime};
use tauri_plugin_dialog::DialogExt;

/// UTF-8 byte order mark, so that Excel reads non-ASCII characters correctly.
const UTF8_BOM: &str = "\u{FEFF}";

#[tauri::command]
pub fn dish_defaults() -> DishInput {
    DishInput::default()
}

#[tauri::command]
pub fn dish_compute(input: DishInput) -> Result<DishOutput, Vec<FieldError>> {
    dish::compute(&input)
}

/// Opens the save dialog and writes the rib table as CSV.
/// Returns the path of the saved file, or `None` if the user cancels.
#[tauri::command]
pub async fn dish_export_csv<R: Runtime>(app: AppHandle<R>, input: DishInput) -> Result<Option<String>, String> {
    let output =
        dish::compute(&input).map_err(|errors| errors.into_iter().map(|e| e.message).collect::<Vec<_>>().join(" "))?;

    let Some(target) = app
        .dialog()
        .file()
        .set_title("Save rib table")
        .set_file_name("rib-table.csv")
        .add_filter("CSV", &["csv"])
        .blocking_save_file()
    else {
        return Ok(None);
    };

    let path = target.into_path().map_err(|e| format!("The selected location cannot be used: {e}"))?;
    let contents = format!("{UTF8_BOM}{}", dish::rib_table_csv(&output.rib_table));
    std::fs::write(&path, contents).map_err(|e| format!("Could not write the file: {e}"))?;

    Ok(Some(path.display().to_string()))
}
