use super::*;

fn header(nl: usize, nb: usize, nv: usize) -> PackHeader {
    PackHeader {
        name: "test-sky".into(),
        version: 1,
        kind: "hi-cube".into(),
        created_at: "2026-12-08T00:00:00Z".into(),
        source: PackSource {
            name: "HI4PI".into(),
            url: "https://example.org".into(),
            doi: "10.5281/zenodo.5500447".into(),
            md5: "abc".into(),
            license: "CC BY 4.0".into(),
            attribution: "HI4PI Collaboration".into(),
        },
        grid: PackGrid {
            frame: "galactic".into(),
            l0_deg: 0.0,
            dl_deg: 360.0 / nl as f64,
            nl,
            b0_deg: -88.0,
            db_deg: 4.0,
            nb,
        },
        velocity: PackVelocity { v0_kms: -220.0, dv_kms: 2.5, nv, frame: "LSRK".into(), convention: "radio".into() },
        unit: "K".into(),
        dtype: "float16".into(),
        resolution: PackResolution { fwhm_deg: 10.0, source_beam_fwhm_deg: 1.5, kernel_fwhm_deg: 9.9, velocity_bin: 2 },
    }
}

fn values(n: usize) -> Vec<f32> {
    (0..n).map(|i| (i % 97) as f32 * 0.5).collect()
}

#[test]
fn f16_known_values() {
    let cases: [(f32, u16); 7] = [
        (0.0, 0x0000),
        (-0.0, 0x8000),
        (1.0, 0x3C00),
        (65504.0, 0x7BFF),
        (2f32.powi(-14), 0x0400),
        (5.9604645e-8, 0x0001),
        (f32::INFINITY, 0x7C00),
    ];
    for (x, h) in cases {
        assert_eq!(f32_to_f16(x), h, "{x}");
        assert_eq!(f16_to_f32(h).to_bits(), x.to_bits(), "{h:#06x}");
    }
    assert_eq!(f32_to_f16(1.0 / 3.0), 0x3555);
    assert_eq!(f32_to_f16(f32::NEG_INFINITY), 0xFC00);
    assert_eq!(f32_to_f16(70000.0), 0x7C00);
    assert_eq!(f32_to_f16(65520.0), 0x7C00); // rounds up to infinity
    assert_eq!(f32_to_f16(1e-10), 0x0000);
    assert_eq!(f32_to_f16(-1e-10), 0x8000);
}

#[test]
fn f16_nan_stays_nan() {
    assert!(f16_to_f32(f32_to_f16(f32::NAN)).is_nan());
    assert!(f16_to_f32(f32_to_f16(-f32::NAN)).is_nan());
    // NaN whose payload sits only in the low mantissa bits must not become infinity
    assert!(f16_to_f32(f32_to_f16(f32::from_bits(0x7F80_0001))).is_nan());
    assert!(f16_to_f32(0x7E00).is_nan());
}

#[test]
fn f16_ties_to_even() {
    // 1 + 2^-11 is halfway between 0x3C00 and 0x3C01: even is 0x3C00
    assert_eq!(f32_to_f16(1.0 + 2f32.powi(-11)), 0x3C00);
    // 1 + 3*2^-11 is halfway between 0x3C01 and 0x3C02: even is 0x3C02
    assert_eq!(f32_to_f16(1.0 + 3.0 * 2f32.powi(-11)), 0x3C02);
    // half of the smallest subnormal ties to 0, three halves ties to 2
    assert_eq!(f32_to_f16(2f32.powi(-25)), 0x0000);
    assert_eq!(f32_to_f16(3.0 * 2f32.powi(-25)), 0x0002);
}

#[test]
fn f16_all_values_round_trip() {
    for h in 0..=u16::MAX {
        let x = f16_to_f32(h);
        if x.is_nan() {
            assert!(f16_to_f32(f32_to_f16(x)).is_nan());
        } else {
            assert_eq!(f32_to_f16(x), h, "{h:#06x}");
        }
    }
}

#[test]
fn f16_relative_error_within_half_ulp() {
    let mut s: u64 = 0x1234_5678_9abc_def0;
    for _ in 0..100_000 {
        s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        let x = ((s >> 40) as f32 / (1u64 << 24) as f32) * 150.0;
        if x < 1e-3 {
            continue;
        }
        let y = f16_to_f32(f32_to_f16(x));
        assert!(((y - x) / x).abs() <= 2f32.powi(-11), "{x} -> {y}");
    }
}

#[test]
fn pack_round_trip() {
    let (nl, nb, nv) = (5, 3, 7);
    let h = header(nl, nb, nv);
    let v = values(nl * nb * nv);
    let bytes = write_pack(&h, &v).unwrap();
    assert_eq!(&bytes[..8], b"RTPACK1\n");
    let (h2, off) = read_header(&bytes).unwrap();
    assert_eq!(h2, h);
    assert_eq!(off % 8, 0);
    assert_eq!(bytes.len(), off + 2 * v.len());
    let cube = HiCube::parse(&bytes).unwrap();
    assert_eq!(cube.header, h);
    for ib in 0..nb {
        for il in 0..nl {
            let s = cube.spectrum(ib, il);
            let at = (ib * nl + il) * nv;
            let want: Vec<f32> = v[at..at + nv].iter().map(|&x| f16_to_f32(f32_to_f16(x))).collect();
            assert_eq!(s, want);
        }
    }
}

#[test]
fn header_is_camel_case_json_and_padded_with_spaces() {
    let h = header(2, 2, 2);
    let bytes = write_pack(&h, &values(8)).unwrap();
    let len = u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize;
    let text = std::str::from_utf8(&bytes[12..12 + len]).unwrap();
    assert!(text.contains("\"createdAt\"") && text.contains("\"l0Deg\""));
    assert!(text.contains("\"sourceBeamFwhmDeg\""));
    assert_eq!((12 + len) % 8, 0);
    assert!(text.ends_with(' ') || text.ends_with('}'));
}

#[test]
fn grid_and_velocity_axes() {
    let h = header(4, 3, 5);
    let cube = HiCube::parse(&write_pack(&h, &values(60)).unwrap()).unwrap();
    assert_eq!(cube.velocity_kms(0), -220.0);
    assert_eq!(cube.velocity_kms(4), -210.0);
    assert_eq!(cube.grid_l(3), 270.0);
    assert_eq!(cube.grid_b(0), -88.0);
    assert_eq!(cube.grid_b(2), -80.0);
}

#[test]
fn rejects_bad_input() {
    let h = header(2, 2, 2);
    let good = write_pack(&h, &values(8)).unwrap();

    let mut bad = good.clone();
    bad[0] = b'X';
    assert!(matches!(read_header(&bad), Err(PackError::BadMagic)));
    assert!(matches!(HiCube::parse(&bad), Err(PackError::BadMagic)));

    assert!(matches!(read_header(&good[..5]), Err(PackError::Truncated)));
    assert!(matches!(read_header(&good[..14]), Err(PackError::Truncated)));
    assert!(matches!(HiCube::parse(&good[..good.len() - 1]), Err(PackError::SizeMismatch { .. })));
    let mut long = good.clone();
    long.push(0);
    assert!(matches!(HiCube::parse(&long), Err(PackError::SizeMismatch { .. })));

    let mut junk = good.clone();
    junk[12] = b'#';
    assert!(matches!(read_header(&junk), Err(PackError::InvalidJson(_))));

    assert!(matches!(write_pack(&h, &values(7)), Err(PackError::SizeMismatch { .. })));
}

#[test]
fn rejects_unknown_dtype_and_kind() {
    let mut h = header(2, 2, 2);
    h.dtype = "float32".into();
    assert!(matches!(
        write_pack(&h, &values(8)),
        Err(PackError::UnknownDtype(d)) if d == "float32"
    ));
    let mut h = header(2, 2, 2);
    h.kind = "foo".into();
    assert!(matches!(
        write_pack(&h, &values(8)),
        Err(PackError::UnknownKind(k)) if k == "foo"
    ));
    // also on the read side
    let good = write_pack(&header(2, 2, 2), &values(8)).unwrap();
    let mut bytes = good;
    let pos = bytes.windows(7).position(|w| w == b"hi-cube").unwrap();
    bytes[pos..pos + 7].copy_from_slice(b"hi-cubo");
    assert!(matches!(read_header(&bytes), Err(PackError::UnknownKind(_))));
}

/// Rebuild a pack file around a header edited by `edit`, as a hostile file would be.
fn forged(edit: impl FnOnce(&mut PackHeader)) -> Vec<u8> {
    let mut h = header(2, 2, 2);
    edit(&mut h);
    let mut json = serde_json::to_vec(&h).unwrap();
    while !(12 + json.len()).is_multiple_of(8) {
        json.push(b' ');
    }
    let mut out = b"RTPACK1\n".to_vec();
    out.extend_from_slice(&(json.len() as u32).to_le_bytes());
    out.extend_from_slice(&json);
    out
}

#[test]
fn rejects_overflowing_dimensions() {
    for (nb, nl, nv) in [
        (1, usize::MAX / 2, 1),
        (1, usize::MAX / 2 + 1, 1),
        (1usize << 32, 1usize << 32, 1),
        (1, 1usize << 33, 1usize << 31),
    ] {
        let bytes = forged(|h| {
            h.grid.nb = nb;
            h.grid.nl = nl;
            h.velocity.nv = nv;
        });
        // usize::MAX / 2 values fit, but the empty body cannot match: an error, never a panic
        assert!(matches!(HiCube::parse(&bytes), Err(PackError::BadDimensions(_) | PackError::SizeMismatch { .. })));
    }
    for (nb, nl, nv) in [(1, usize::MAX / 2 + 1, 1), (1usize << 32, 1usize << 32, 1)] {
        let bytes = forged(|h| {
            h.grid.nb = nb;
            h.grid.nl = nl;
            h.velocity.nv = nv;
        });
        assert!(matches!(read_header(&bytes), Err(PackError::BadDimensions(_))));
    }
    let mut h = header(1, 1, 1);
    h.grid.nl = usize::MAX / 2 + 1;
    assert!(matches!(write_pack(&h, &[]), Err(PackError::BadDimensions(_))));
}

#[test]
fn rejects_zero_dimensions() {
    for which in 0..3 {
        let bytes = forged(|h| match which {
            0 => h.grid.nb = 0,
            1 => h.grid.nl = 0,
            _ => h.velocity.nv = 0,
        });
        assert!(matches!(HiCube::parse(&bytes), Err(PackError::BadDimensions(_))));
    }
}

#[test]
fn rejects_unsupported_frames_and_unit() {
    let edits: [fn(&mut PackHeader); 4] = [
        |h| h.grid.frame = "equatorial".into(),
        |h| h.velocity.frame = "LSRD".into(),
        |h| h.velocity.convention = "optical".into(),
        |h| h.unit = "Jy".into(),
    ];
    for edit in edits {
        let bytes = forged(edit);
        assert!(matches!(read_header(&bytes), Err(PackError::Unsupported(_))));
        let mut h = header(2, 2, 2);
        edit(&mut h);
        assert!(matches!(write_pack(&h, &values(8)), Err(PackError::Unsupported(_))));
    }
}

#[test]
fn rejects_degenerate_grids() {
    let edits: [fn(&mut PackHeader); 6] = [
        |h| h.grid.dl_deg = 170.0, // nl * dl = 340
        |h| h.grid.dl_deg = 0.0,
        |h| h.grid.db_deg = 0.0,
        |h| h.grid.b0_deg = 87.0, // second row at +91
        |h| h.grid.b0_deg = -90.5,
        |h| h.grid.nl = 3, // 3 * 180 = 540
    ];
    for edit in edits {
        assert!(matches!(read_header(&forged(edit)), Err(PackError::BadDimensions(_))));
        let mut h = header(2, 2, 2);
        edit(&mut h);
        let n = h.grid.nl * h.grid.nb * h.velocity.nv;
        assert!(matches!(write_pack(&h, &values(n)), Err(PackError::BadDimensions(_))));
    }
    // JSON has no NaN or infinity (serde writes null), so a non-finite step only reaches the writer.
    for bad in [f64::NAN, f64::INFINITY] {
        let mut h = header(2, 2, 2);
        h.grid.dl_deg = bad;
        assert!(matches!(write_pack(&h, &values(8)), Err(PackError::BadDimensions(_))));
        let mut h = header(2, 2, 2);
        h.grid.db_deg = bad;
        assert!(matches!(write_pack(&h, &values(8)), Err(PackError::BadDimensions(_))));
        assert!(read_header(&forged(|h| h.grid.dl_deg = f64::NAN)).is_err());
    }
    // A descending longitude axis spanning 360 deg and rows reaching both poles are valid.
    let mut h = header(2, 2, 2);
    h.grid.dl_deg = -180.0;
    (h.grid.b0_deg, h.grid.db_deg) = (90.0, -180.0);
    assert!(write_pack(&h, &values(8)).is_ok());
}

#[test]
fn rejects_unknown_dtype_on_read() {
    let bytes = forged(|h| h.dtype = "float32".into());
    assert!(matches!(
        read_header(&bytes),
        Err(PackError::UnknownDtype(d)) if d == "float32"
    ));
}

#[test]
fn rejects_misaligned_data_offset() {
    let good = write_pack(&header(2, 2, 2), &values(8)).unwrap();
    let len = u32::from_le_bytes(good[8..12].try_into().unwrap()) as usize;
    // drop one padding space (or the JSON's last byte) and fix the length: offset no longer 8-aligned
    let mut bad = good[..12 + len - 1].to_vec();
    bad[8..12].copy_from_slice(&((len - 1) as u32).to_le_bytes());
    bad.extend_from_slice(&good[12 + len..]);
    assert!(matches!(read_header(&bad), Err(PackError::Misaligned)));
}

/// The committed coarse HI4PI pack (see `tests/fixtures/README.md`) parses, holds only finite
/// values, and shows a bright Galactic-plane HI profile at (l, b) = (32, 0) deg.
#[test]
fn committed_hi4pi_test_pack() {
    let cube = HiCube::parse(include_bytes!("../tests/fixtures/hi4pi-test.rtpack")).unwrap();
    let h = &cube.header;
    assert_eq!((h.name.as_str(), h.version, h.unit.as_str()), ("hi4pi-sky-test", 1, "K"));
    let g = &h.grid;
    assert_eq!((g.l0_deg, g.dl_deg, g.nl, g.b0_deg, g.db_deg, g.nb), (0.0, 4.0, 90, -88.0, 4.0, 45));
    assert_eq!(h.velocity.nv, 171);
    assert!((h.velocity.dv_kms - 2.0 * 1.28821496912415).abs() < 1e-9);
    let r = &h.resolution;
    assert_eq!((r.fwhm_deg, r.source_beam_fwhm_deg, r.velocity_bin), (10.0, 1.5, 2));
    assert!((r.kernel_fwhm_deg - (10.0f64 * 10.0 - 1.5 * 1.5).sqrt()).abs() < 1e-12);
    assert_eq!(h.source.attribution, ATTRIBUTION);
    assert_eq!(h.source.md5, "b66067c52605414310ba55ce6229053d");
    for ib in 0..g.nb {
        for il in 0..g.nl {
            assert!(cube.spectrum(ib, il).iter().all(|v| v.is_finite()), "ib {ib} il {il}");
        }
    }

    let (ib, il) = (22, 8);
    assert_eq!((cube.grid_l(il), cube.grid_b(ib)), (32.0, 0.0));
    let s = cube.spectrum(ib, il);
    let (k, &peak) = s.iter().enumerate().max_by(|a, b| a.1.total_cmp(b.1)).unwrap();
    // First-quadrant inner Galaxy: emission between local gas (~0 km/s) and the tangent point (~+100 km/s).
    let v = cube.velocity_kms(k);
    assert!((1.0..200.0).contains(&peak), "peak {peak} K");
    assert!((-20.0..130.0).contains(&v), "peak at {v} km/s");
}

#[test]
fn from_parts_refuses_a_wrong_length() {
    let h = header(4, 3, 2);
    assert_eq!(HiCube::from_parts(h.clone(), vec![0; 23]), Err(PackError::SizeMismatch { expected: 24, found: 23 }));
    let cube = HiCube::from_parts(h, vec![0x3C00; 24]).unwrap();
    assert_eq!(cube.spectrum(0, 0), vec![1.0, 1.0]);
}
