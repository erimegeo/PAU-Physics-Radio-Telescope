//! Geometry of a parabolic dish and the rib cutting table.
//!
//! D is the aperture diameter, R = D/2, f the focal length, h the depth, N the number of ribs,
//! ε the rms surface error and η the aperture efficiency. Tags: C derived here, S28 Ruze (1966).
//!
//! | Quantity | Formula | Tag |
//! |---|---|---|
//! | Rib profile | z(r) = r²/(4f) | C |
//! | Focus-to-rim angle | ψ₀ = 2·atan(D/(4f)) | C |
//! | Arc length | s(r) = (r/2)·√(1+u²) + f·asinh(u), u = r/(2f) | C |
//! | Chord at the rim | 2R·sin(π/N) | C |
//! | Peak axial gore deviation at the rim | R²·sin²(π/N)/(4f) | C |
//! | Surface area | (πR/(6h²))·[(R²+4h²)^(3/2) − R³] | C |
//! | Half-power beamwidth | 70·λ/D (deg) | C |
//! | Gain | η·(πD/λ)² | C |
//! | Surface efficiency | exp(−(4πε/λ)²) | S28 |

use crate::observation::{
    DEFAULT_APERTURE_EFFICIENCY, DEFAULT_DISH_DIAMETER_M, DEFAULT_F_OVER_D, DEFAULT_SURFACE_RMS_MM,
};
use serde::{Deserialize, Serialize};

use crate::constants::{BEAMWIDTH_FACTOR_DEG, C, HI_REST_MHZ};
pub use crate::validation::FieldError;

/// Maximum number of rows in the rib table.
pub const MAX_TABLE_ROWS: usize = 2000;

/// Tolerance on the radius when generating table rows (m).
const LENGTH_EPS_M: f64 = 1e-9;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DishInput {
    /// Aperture diameter D (m).
    pub diameter_m: f64,
    /// Focal ratio f/D.
    pub f_over_d: f64,
    /// Number of ribs N; integer-valued.
    pub rib_count: f64,
    /// Hub radius r₀, inner end of the ribs (m).
    pub hub_radius_m: f64,
    /// Radial step of the rib table (mm).
    pub table_step_mm: f64,
    /// Observing frequency (MHz).
    pub frequency_mhz: f64,
    /// RMS surface error ε (mm).
    pub surface_rms_mm: f64,
    /// Aperture efficiency η.
    pub aperture_efficiency: f64,
}

impl Default for DishInput {
    fn default() -> Self {
        Self {
            diameter_m: DEFAULT_DISH_DIAMETER_M,
            f_over_d: DEFAULT_F_OVER_D,
            rib_count: 24.0,
            hub_radius_m: 0.15,
            table_step_mm: 50.0,
            frequency_mhz: HI_REST_MHZ,
            surface_rms_mm: DEFAULT_SURFACE_RMS_MM,
            aperture_efficiency: DEFAULT_APERTURE_EFFICIENCY,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RibRow {
    /// Radial distance r from the axis (mm).
    pub r_mm: f64,
    /// Profile depth z(r), measured from the vertex (mm).
    pub z_mm: f64,
    /// Profile slope atan(dz/dr) (deg).
    pub slope_deg: f64,
    /// Arc length along the rib from the hub (mm).
    pub arc_from_hub_mm: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DishOutput {
    pub wavelength_mm: f64,
    pub focal_length_m: f64,
    pub depth_mm: f64,
    pub edge_angle_deg: f64,
    pub rib_length_m: f64,
    pub rib_spacing_deg: f64,
    pub rim_chord_m: f64,
    pub gore_peak_deviation_mm: f64,
    pub surface_area_m2: f64,
    pub beamwidth_deg: f64,
    pub gain_dbi: f64,
    pub ruze_efficiency: f64,
    pub rib_table: Vec<RibRow>,
}

/// Parabolic profile z(r) = r²/(4f) (m).
pub fn profile_z(r_m: f64, focal_length_m: f64) -> f64 {
    r_m * r_m / (4.0 * focal_length_m)
}

/// Arc length of the parabola from the vertex to radius r (m).
pub fn arc_length(r_m: f64, focal_length_m: f64) -> f64 {
    let u = r_m / (2.0 * focal_length_m);
    (r_m / 2.0) * (1.0 + u * u).sqrt() + focal_length_m * u.asinh()
}

/// Dish geometry and rib table for the given design.
///
/// Returns one `FieldError` per invalid field; nothing is computed unless all fields are valid.
pub fn compute(input: &DishInput) -> Result<DishOutput, Vec<FieldError>> {
    let errors = validate(input);
    if !errors.is_empty() {
        return Err(errors);
    }

    let diameter = input.diameter_m;
    let radius = diameter / 2.0;
    let focal = input.f_over_d * diameter;
    let wavelength = C / (input.frequency_mhz * 1e6);
    let depth = profile_z(radius, focal);
    let half_sector = std::f64::consts::PI / input.rib_count;
    let hub = input.hub_radius_m;
    let hub_arc = arc_length(hub, focal);

    let row = |r: f64| RibRow {
        r_mm: r * 1e3,
        z_mm: profile_z(r, focal) * 1e3,
        slope_deg: (r / (2.0 * focal)).atan().to_degrees(),
        arc_from_hub_mm: (arc_length(r, focal) - hub_arc) * 1e3,
    };

    let step = input.table_step_mm / 1e3;
    let mut rib_table = Vec::new();
    let mut index = 0u32;
    loop {
        let r = hub + f64::from(index) * step;
        if r >= radius - LENGTH_EPS_M {
            break;
        }
        rib_table.push(row(r));
        index += 1;
    }
    // Last row exactly at the rim, also when the step does not divide R − r₀.
    rib_table.push(row(radius));

    let surface_error = input.surface_rms_mm / 1e3;
    let ruze_exponent = 4.0 * std::f64::consts::PI * surface_error / wavelength;

    Ok(DishOutput {
        wavelength_mm: wavelength * 1e3,
        focal_length_m: focal,
        depth_mm: depth * 1e3,
        edge_angle_deg: 2.0 * (diameter / (4.0 * focal)).atan().to_degrees(),
        rib_length_m: arc_length(radius, focal) - hub_arc,
        rib_spacing_deg: 360.0 / input.rib_count,
        rim_chord_m: 2.0 * radius * half_sector.sin(),
        gore_peak_deviation_mm: radius * radius * half_sector.sin().powi(2) / (4.0 * focal) * 1e3,
        surface_area_m2: std::f64::consts::PI * radius / (6.0 * depth * depth)
            * ((radius * radius + 4.0 * depth * depth).powf(1.5) - radius.powi(3)),
        beamwidth_deg: BEAMWIDTH_FACTOR_DEG * wavelength / diameter,
        gain_dbi: 10.0 * (input.aperture_efficiency * (std::f64::consts::PI * diameter / wavelength).powi(2)).log10(),
        ruze_efficiency: (-(ruze_exponent * ruze_exponent)).exp(),
        rib_table,
    })
}

fn validate(input: &DishInput) -> Vec<FieldError> {
    let mut errors = Vec::new();
    let mut reject = |field: &str, message: &str| {
        errors.push(FieldError { field: field.to_string(), message: message.to_string() });
    };

    let diameter_ok = input.diameter_m.is_finite() && input.diameter_m > 0.0;
    if !diameter_ok {
        reject("diameterM", "Diameter must be a number greater than zero.");
    }

    if !(input.f_over_d.is_finite() && (0.20..=1.00).contains(&input.f_over_d)) {
        reject("fOverD", "f/D must be between 0.20 and 1.00.");
    }

    if !(input.rib_count.is_finite() && input.rib_count >= 3.0 && input.rib_count.fract() == 0.0) {
        reject("ribCount", "Rib count must be an integer of at least 3.");
    }

    let hub_ok = if !(input.hub_radius_m.is_finite() && input.hub_radius_m >= 0.0) {
        reject("hubRadiusM", "Hub radius must be a number of zero or more.");
        false
    } else if diameter_ok && input.hub_radius_m >= input.diameter_m / 2.0 {
        reject("hubRadiusM", "Hub radius must be smaller than the dish radius.");
        false
    } else {
        true
    };

    if !(input.table_step_mm.is_finite() && input.table_step_mm > 0.0) {
        reject("tableStepMm", "Table step must be a number greater than zero.");
    } else if diameter_ok && hub_ok {
        let span_mm = (input.diameter_m / 2.0 - input.hub_radius_m) * 1e3;
        let rows = (span_mm / input.table_step_mm).ceil() + 1.0;
        if rows > MAX_TABLE_ROWS as f64 {
            reject("tableStepMm", "With this step the table exceeds 2000 rows; enter a larger step.");
        }
    }

    if !(input.frequency_mhz.is_finite() && input.frequency_mhz > 0.0) {
        reject("frequencyMhz", "Frequency must be a number greater than zero.");
    }

    if !(input.surface_rms_mm.is_finite() && input.surface_rms_mm >= 0.0) {
        reject("surfaceRmsMm", "Surface error must be a number of zero or more.");
    }

    if !(input.aperture_efficiency.is_finite() && input.aperture_efficiency > 0.0 && input.aperture_efficiency <= 1.0) {
        reject("apertureEfficiency", "Aperture efficiency must be greater than 0 and at most 1.");
    }

    errors
}

/// Rib table as CSV, comma separated with a decimal point. No BOM is prepended; the caller adds
/// one when writing the file.
pub fn rib_table_csv(rows: &[RibRow]) -> String {
    let mut csv = String::from("r (mm),z (mm),slope (deg),arc from hub (mm)\n");
    for row in rows {
        csv.push_str(&format!("{:.1},{:.2},{:.2},{:.1}\n", row.r_mm, row.z_mm, row.slope_deg, row.arc_from_hub_mm));
    }
    csv
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(actual: f64, expected: f64, tolerance: f64) {
        assert!((actual - expected).abs() <= tolerance, "expected {expected} ± {tolerance}, found {actual}");
    }

    fn fields(errors: &[FieldError]) -> Vec<&str> {
        errors.iter().map(|e| e.field.as_str()).collect()
    }

    /// The reference design the fixed values below were computed for: the default input with D = 3 m.
    fn reference() -> DishInput {
        DishInput { diameter_m: 3.0, ..DishInput::default() }
    }

    #[test]
    fn default_dish_is_four_metres() {
        assert_eq!(DishInput::default().diameter_m, 4.0);
        assert!(compute(&DishInput::default()).is_ok());
    }

    /// Reference design: D = 3 m, f/D = 0.40, N = 24, 1420.405 MHz.
    #[test]
    fn reference_values_match_design() {
        let out = compute(&reference()).expect("reference input is valid");
        close(out.wavelength_mm, 211.061, 0.001);
        close(out.focal_length_m, 1.2, 1e-12);
        close(out.depth_mm, 468.750, 1e-6);
        close(out.edge_angle_deg, 64.011, 0.001);
        close(out.rim_chord_m, 0.39158, 1e-5);
        close(out.rib_spacing_deg, 15.0, 1e-12);
        close(out.gore_peak_deviation_mm, 7.986, 0.001);
        close(out.surface_area_m2, 7.7195, 1e-4);
        close(out.beamwidth_deg, 4.9248, 1e-4);
        close(out.gain_dbi, 30.40, 0.005);
        close(out.ruze_efficiency, 0.7970, 1e-4);
    }

    #[test]
    fn profile_and_arc_length_match_design() {
        let f = 1.2;
        close(profile_z(0.5, f) * 1e3, 52.083, 0.001);
        close(profile_z(1.0, f) * 1e3, 208.333, 0.001);
        close(arc_length(0.5, f), 0.50359, 1e-5);
        close(arc_length(1.0, f), 1.02822, 1e-5);
        close(arc_length(1.5, f), 1.59261, 1e-5);
        close(arc_length(0.0, f), 0.0, 1e-15);
    }

    #[test]
    fn rib_table_starts_at_hub_and_ends_at_rim() {
        let out = compute(&reference()).unwrap();
        assert_eq!(out.rib_table.len(), 28);

        let first = &out.rib_table[0];
        close(first.r_mm, 150.0, 1e-9);
        close(first.z_mm, 4.6875, 1e-9);
        close(first.arc_from_hub_mm, 0.0, 1e-9);

        let last = out.rib_table.last().unwrap();
        close(last.r_mm, 1500.0, 1e-9);
        close(last.z_mm, 468.75, 1e-6);
        close(last.slope_deg, 32.005, 0.001);
        close(last.arc_from_hub_mm, 1442.51, 0.01);

        close(out.rib_length_m, 1.44251, 1e-5);
    }

    #[test]
    fn last_row_is_exactly_at_rim() {
        let input = DishInput { table_step_mm: 70.0, ..reference() };
        let out = compute(&input).unwrap();
        assert_eq!(out.rib_table.len(), 21);
        close(out.rib_table.last().unwrap().r_mm, 1500.0, 1e-9);
        for pair in out.rib_table.windows(2) {
            assert!(pair[1].r_mm > pair[0].r_mm + 1e-6, "r must strictly increase: {pair:?}");
        }
    }

    #[test]
    fn hub_radius_zero_starts_at_vertex() {
        let input = DishInput { hub_radius_m: 0.0, ..reference() };
        let out = compute(&input).unwrap();
        close(out.rib_table[0].r_mm, 0.0, 1e-12);
        close(out.rib_table[0].z_mm, 0.0, 1e-12);
        close(out.rib_length_m, 1.59261, 1e-5);
    }

    #[test]
    fn invalid_fields_are_reported() {
        let cases: Vec<(DishInput, &str)> = vec![
            (DishInput { diameter_m: 0.0, ..reference() }, "diameterM"),
            (DishInput { diameter_m: -3.0, ..reference() }, "diameterM"),
            (DishInput { f_over_d: 0.19, ..reference() }, "fOverD"),
            (DishInput { f_over_d: 1.01, ..reference() }, "fOverD"),
            (DishInput { rib_count: 2.0, ..reference() }, "ribCount"),
            (DishInput { rib_count: 12.5, ..reference() }, "ribCount"),
            (DishInput { hub_radius_m: -0.1, ..reference() }, "hubRadiusM"),
            (DishInput { hub_radius_m: 1.5, ..reference() }, "hubRadiusM"),
            (DishInput { hub_radius_m: 2.0, ..reference() }, "hubRadiusM"),
            (DishInput { table_step_mm: 0.0, ..reference() }, "tableStepMm"),
            (DishInput { frequency_mhz: 0.0, ..reference() }, "frequencyMhz"),
            (DishInput { surface_rms_mm: -1.0, ..reference() }, "surfaceRmsMm"),
            (DishInput { aperture_efficiency: 0.0, ..reference() }, "apertureEfficiency"),
            (DishInput { aperture_efficiency: 1.2, ..reference() }, "apertureEfficiency"),
        ];
        for (input, field) in cases {
            let errors = compute(&input).expect_err("invalid input must be rejected");
            assert_eq!(fields(&errors), vec![field], "input: {input:?}");
            assert!(!errors[0].message.is_empty());
        }
    }

    #[test]
    fn boundary_values_are_accepted() {
        for input in [
            DishInput { f_over_d: 0.20, ..reference() },
            DishInput { f_over_d: 1.00, ..reference() },
            DishInput { rib_count: 3.0, ..reference() },
            DishInput { surface_rms_mm: 0.0, ..reference() },
            DishInput { aperture_efficiency: 1.0, ..reference() },
        ] {
            assert!(compute(&input).is_ok(), "input: {input:?}");
        }
        let perfect = compute(&DishInput { surface_rms_mm: 0.0, ..reference() }).unwrap();
        close(perfect.ruze_efficiency, 1.0, 1e-15);
    }

    #[test]
    fn all_errors_are_collected_at_once() {
        let input = DishInput { diameter_m: -1.0, f_over_d: 5.0, rib_count: 1.0, ..reference() };
        let errors = compute(&input).unwrap_err();
        let found = fields(&errors);
        assert!(found.contains(&"diameterM"));
        assert!(found.contains(&"fOverD"));
        assert!(found.contains(&"ribCount"));
    }

    #[test]
    fn non_finite_input_is_rejected() {
        for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let errors = compute(&DishInput { diameter_m: bad, ..reference() }).unwrap_err();
            assert!(fields(&errors).contains(&"diameterM"));
            let errors = compute(&DishInput { table_step_mm: bad, ..reference() }).unwrap_err();
            assert!(fields(&errors).contains(&"tableStepMm"));
            let errors = compute(&DishInput { rib_count: bad, ..reference() }).unwrap_err();
            assert!(fields(&errors).contains(&"ribCount"));
        }
    }

    #[test]
    fn tiny_step_is_rejected() {
        let input = DishInput { table_step_mm: 0.001, ..reference() };
        let errors = compute(&input).unwrap_err();
        assert_eq!(fields(&errors), vec!["tableStepMm"]);

        // 1350 mm / 0.7 mm ≈ 1929 rows, within the limit.
        let ok = compute(&DishInput { table_step_mm: 0.7, ..reference() }).unwrap();
        assert!(ok.rib_table.len() <= MAX_TABLE_ROWS);
    }

    /// Key names relied on by the TypeScript types in `src/lib/api.ts`.
    #[test]
    fn json_keys_match_the_typescript_types() {
        let input = serde_json::to_value(reference()).unwrap();
        for key in [
            "diameterM",
            "fOverD",
            "ribCount",
            "hubRadiusM",
            "tableStepMm",
            "frequencyMhz",
            "surfaceRmsMm",
            "apertureEfficiency",
        ] {
            assert!(input.get(key).is_some(), "input has no {key} key");
        }

        let output = serde_json::to_value(compute(&reference()).unwrap()).unwrap();
        for key in [
            "wavelengthMm",
            "focalLengthM",
            "depthMm",
            "edgeAngleDeg",
            "ribLengthM",
            "ribSpacingDeg",
            "rimChordM",
            "gorePeakDeviationMm",
            "surfaceAreaM2",
            "beamwidthDeg",
            "gainDbi",
            "ruzeEfficiency",
            "ribTable",
        ] {
            assert!(output.get(key).is_some(), "output has no {key} key");
        }
        for key in ["rMm", "zMm", "slopeDeg", "arcFromHubMm"] {
            assert!(output["ribTable"][0].get(key).is_some(), "row has no {key} key");
        }

        let error = serde_json::to_value(FieldError { field: "fOverD".into(), message: "x".into() }).unwrap();
        assert_eq!(error["field"], "fOverD");

        // Round trip of the input as sent by the UI.
        let parsed: DishInput = serde_json::from_value(input).unwrap();
        assert_eq!(parsed, reference());
    }

    #[test]
    fn csv_uses_comma_and_decimal_point() {
        let out = compute(&reference()).unwrap();
        let csv = rib_table_csv(&out.rib_table);
        let lines: Vec<&str> = csv.lines().collect();
        assert_eq!(lines.len(), 1 + 28);
        assert_eq!(lines[0], "r (mm),z (mm),slope (deg),arc from hub (mm)");
        assert!(lines[1].starts_with("150.0,"), "first row is at the hub: {}", lines[1]);
        assert_eq!(lines[2], "200.0,8.33,4.76,50.1");
        assert_eq!(lines[28], "1500.0,468.75,32.01,1442.5");
        assert!(!csv.contains(';'), "separator must be a comma");
    }
}
