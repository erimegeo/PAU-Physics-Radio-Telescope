//! Shared type for input validation.

use serde::{Deserialize, Serialize};

/// An invalid input field and the description to show the user.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldError {
    /// JSON key of the invalid field, for example `fOverD` or `site.latitudeDeg`.
    pub field: String,
    /// Description to show the user.
    pub message: String,
}

impl FieldError {
    pub fn new(field: &str, message: impl Into<String>) -> Self {
        Self { field: field.to_string(), message: message.into() }
    }
}
