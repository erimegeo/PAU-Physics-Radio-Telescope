//! Field-level validation error shared by the input types.

use serde::{Deserialize, Serialize};

/// Invalid input field with a message for display.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldError {
    /// JSON path of the field, e.g. `fOverD` or `site.latitudeDeg`.
    pub field: String,
    /// Message for display.
    pub message: String,
}

impl FieldError {
    pub fn new(field: &str, message: impl Into<String>) -> Self {
        Self { field: field.to_string(), message: message.into() }
    }
}
