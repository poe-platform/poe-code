use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

const NUMBERS: &[u8] = include_bytes!("fixtures/ssconvert-xls/numbers.xls");

fn shell(bytes: &[u8]) -> Shell {
    let fs = Arc::new(MemoryVfs::new().fuse());
    for (path, data) in [
        (b"/input.xls".as_slice(), bytes),
        (b"/output.csv", b"saved export"),
    ] {
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            path,
            data,
            &Default::default(),
        ))
        .unwrap();
    }
    Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn xls_explicit_and_detected_import_match_recorded_gnumeric_numbers() {
    // Original Gnumeric 1.12.56 BIFF8 fixture and CSV capture, not 1.12.61.
    for option in ["-I Gnumeric_Excel:excel", ""] {
        let mut shell = shell(NUMBERS);
        let result = shell
            .exec(&format!(
                "ssconvert {option} -T Gnumeric_stf:stf_csv input.xls output.csv"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("cat output.csv").unwrap().stdout, "42.5,-2\n");
    }
}

#[test]
fn xls_refuses_truncated_containers_without_replacing_output() {
    for size in [0, 7, 511, NUMBERS.len() - 1] {
        let mut shell = shell(&NUMBERS[..size]);
        let result = shell
            .exec("ssconvert -I Gnumeric_Excel:excel input.xls output.csv")
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert!(!result.used_typescript_bridge);
        assert!(result.stderr.contains("XLS"), "{result:?}");
        assert_eq!(shell.exec("cat output.csv").unwrap().stdout, "saved export");
    }
}

#[test]
fn xls_respects_input_budget_without_replacing_output() {
    let mut shell = shell(NUMBERS);
    shell.set_limits(ShellLimits {
        max_input_bytes: 1024,
        ..Default::default()
    });
    let error = shell
        .exec("ssconvert -I Gnumeric_Excel:excel input.xls output.csv")
        .unwrap_err();
    assert!(error.contains("maxInputBytes"), "{error}");
    shell.set_limits(ShellLimits::default());
    assert_eq!(shell.exec("cat output.csv").unwrap().stdout, "saved export");
}

#[test]
fn xls_strings_and_formulas_match_recorded_gnumeric_biff7_biff8_and_dsf() {
    let reference: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ssconvert-xls/reference.json")).unwrap();
    for (index, bytes) in [
        include_bytes!("fixtures/ssconvert-xls/text-formula-biff8.xls").as_slice(),
        include_bytes!("fixtures/ssconvert-xls/text-formula-biff7.xls").as_slice(),
        include_bytes!("fixtures/ssconvert-xls/text-formula-dsf.xls").as_slice(),
    ]
    .into_iter()
    .enumerate()
    {
        let mut shell = shell(bytes);
        let result = shell
            .exec("ssconvert -I Gnumeric_Excel:excel -T Gnumeric_stf:stf_csv input.xls output.csv")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{index}: {result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            shell.exec("cat output.csv").unwrap().stdout,
            reference["cases"][index]["csv"].as_str().unwrap()
        );
        let result = shell.exec("ssconvert input.xls output.gnumeric").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        let xml = shell.exec("gzip -dc output.gnumeric").unwrap().stdout;
        assert!(xml.contains("B1+3"), "{xml}");
    }
}

fn record(kind: u16, data: &[u8], bytes: &mut Vec<u8>) {
    bytes.extend_from_slice(&kind.to_le_bytes());
    bytes.extend_from_slice(&(data.len() as u16).to_le_bytes());
    bytes.extend_from_slice(data);
}

fn raw_workbook(cells: &[(u16, Vec<u8>)]) -> Vec<u8> {
    let mut bytes = Vec::new();
    record(0x809, &[0, 6, 16, 0], &mut bytes);
    for (kind, data) in cells {
        record(*kind, data, &mut bytes);
    }
    record(10, &[], &mut bytes);
    bytes
}

#[test]
fn xls_numeric_boolean_error_and_formula_cells_stay_typed() {
    let mut formula = vec![0; 22];
    formula[6..14].copy_from_slice(&99f64.to_le_bytes()); // Deliberately stale cache.
    let tokens = [0x1e, 1, 0, 0x1e, 2, 0, 3];
    formula[20..22].copy_from_slice(&(tokens.len() as u16).to_le_bytes());
    formula.extend_from_slice(&tokens);
    let bytes = raw_workbook(&[
        (6, formula),
        (0x205, vec![0, 0, 1, 0, 0, 0, 1, 0]),
        (0x205, vec![0, 0, 2, 0, 0, 0, 7, 1]),
        (0x27e, vec![0, 0, 3, 0, 0, 0, 0xf6, 0xff, 0xff, 0xff]), // -3 RK integer
        (0x27e, vec![0, 0, 4, 0, 0, 0, 0, 0, 0xf0, 0x7f]),       // Non-finite RK value.
    ]);
    let mut shell = shell(&bytes);
    let result = shell
        .exec("ssconvert --recalc input.xls output.csv")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        shell.exec("cat output.csv").unwrap().stdout,
        "3,TRUE,#DIV/0!,-3,#NUM!\n"
    );
}

#[test]
fn xls_refuses_encryption_missing_eof_bad_records_and_unknown_formulas() {
    let mut encrypted = Vec::new();
    record(0x809, &[0, 6, 5, 0], &mut encrypted);
    record(0x2f, &[1, 0], &mut encrypted);
    record(10, &[], &mut encrypted);
    let mut no_eof = raw_workbook(&[]);
    no_eof.truncate(no_eof.len() - 4);
    let mut formula = vec![0; 23];
    formula[20] = 1;
    formula[22] = 0xff;
    for bytes in [
        encrypted,
        no_eof,
        raw_workbook(&[(0x203, vec![0; 7])]),
        raw_workbook(&[(6, formula)]),
    ] {
        let mut shell = shell(&bytes);
        let result = shell
            .exec("ssconvert -I Gnumeric_Excel:excel input.xls output.csv")
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert!(result.stderr.contains("XLS"), "{result:?}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("cat output.csv").unwrap().stdout, "saved export");
    }
}

#[test]
fn xls_bounds_cell_expansion_and_rejects_container_cycles() {
    let cells = (0..100)
        .map(|row| {
            let mut data = vec![0; 14];
            data[..2].copy_from_slice(&(row as u16).to_le_bytes());
            (0x203, data)
        })
        .collect::<Vec<_>>();
    let bytes = raw_workbook(&cells);
    let mut limited = shell(&bytes);
    limited.set_limits(ShellLimits {
        max_input_bytes: bytes.len() + 1024,
        ..Default::default()
    });
    let result = limited.exec("ssconvert input.xls output.csv").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert!(result.stderr.contains("limit"), "{result:?}");
    assert_eq!(
        limited.exec("cat output.csv").unwrap().stdout,
        "saved export"
    );

    let mut bytes = NUMBERS.to_vec();
    let fat = u32::from_le_bytes(bytes[76..80].try_into().unwrap()) as usize;
    let directory = u32::from_le_bytes(bytes[48..52].try_into().unwrap()) as usize;
    let at = (fat + 1) * 512 + directory * 4;
    bytes[at..at + 4].copy_from_slice(&(directory as u32).to_le_bytes());
    let mut cyclic = shell(&bytes);
    let result = cyclic.exec("ssconvert input.xls output.csv").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(
        cyclic.exec("cat output.csv").unwrap().stdout,
        "saved export"
    );
}

#[test]
fn xls_obeys_caller_memory_and_work_limits() {
    for limits in [
        ShellLimits {
            max_memory_bytes: 2048,
            ..Default::default()
        },
        ShellLimits {
            max_loop_iterations: 5,
            ..Default::default()
        },
    ] {
        let mut shell = shell(NUMBERS);
        shell.set_limits(limits);
        match shell.exec("ssconvert input.xls output.csv") {
            Ok(result) => {
                assert_ne!(result.exit_code, 0, "{result:?}");
                assert!(!result.used_typescript_bridge);
            }
            Err(error) => assert!(error.contains("limit"), "{error}"),
        }
        shell.set_limits(ShellLimits::default());
        assert_eq!(shell.exec("cat output.csv").unwrap().stdout, "saved export");
    }
}

#[test]
fn xls_continued_shared_strings_switch_unicode_width() {
    let mut bytes = Vec::new();
    record(0x809, &[0, 6, 5, 0], &mut bytes);
    let binding = bytes.len();
    record(0x85, &[0, 0, 0, 0, 0, 0, 1, 0, b'S'], &mut bytes);
    record(0xfc, &[1, 0, 0, 0, 1, 0, 0, 0, 3, 0, 0, b'A'], &mut bytes);
    record(0x3c, &[1, 0xa9, 3, b'B', 0], &mut bytes);
    record(10, &[], &mut bytes);
    let sheet = bytes.len() as u32;
    bytes[binding + 4..binding + 8].copy_from_slice(&sheet.to_le_bytes());
    bytes.extend_from_slice(&raw_workbook(&[(0xfd, vec![0; 10])]));
    let mut shell = shell(&bytes);
    let result = shell.exec("ssconvert input.xls output.csv").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(shell.exec("cat output.csv").unwrap().stdout, "AΩB\n");
}

#[test]
fn xls_cancellation_preserves_existing_output() {
    use safe_bash_rust::{CancellationToken, ExecOptions};
    let mut shell = shell(NUMBERS);
    let token = CancellationToken::new();
    token.cancel();
    let error = shell
        .exec_cancellable(
            "ssconvert input.xls output.csv",
            ExecOptions::default(),
            token,
        )
        .unwrap_err();
    assert!(error.contains("cancelled"), "{error}");
    assert_eq!(shell.exec("cat output.csv").unwrap().stdout, "saved export");
}

#[test]
fn xls_admits_sparse_row_storage_before_export() {
    let mut data = vec![0; 14];
    data[0..2].copy_from_slice(&65535u16.to_le_bytes());
    data[2..4].copy_from_slice(&255u16.to_le_bytes());
    let mut shell = shell(&raw_workbook(&[(0x203, data)]));
    shell.set_limits(ShellLimits {
        max_input_bytes: 4096,
        ..Default::default()
    });
    let result = shell.exec("ssconvert input.xls output.csv").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert!(result.stderr.contains("limit"), "{result:?}");
    shell.set_limits(ShellLimits::default());
    assert_eq!(shell.exec("cat output.csv").unwrap().stdout, "saved export");
}

#[test]
fn xls_reads_regular_fat_workbook_streams() {
    let mut cell = vec![0; 14];
    cell[6..14].copy_from_slice(&42.5f64.to_le_bytes());
    let stream = raw_workbook(&[(0x203, cell)]);
    let mut bytes = vec![0; 11 * 512];
    bytes[..8].copy_from_slice(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1");
    for (at, value) in [(24, 0x3eu16), (26, 3), (28, 0xfffe), (30, 9), (32, 6)] {
        bytes[at..at + 2].copy_from_slice(&value.to_le_bytes());
    }
    bytes[76..512].fill(255);
    for (at, value) in [
        (44, 1u32),
        (48, 8),
        (56, 4096),
        (60, 0xffff_fffe),
        (68, 0xffff_fffe),
        (76, 9),
    ] {
        bytes[at..at + 4].copy_from_slice(&value.to_le_bytes());
    }
    bytes[512..512 + stream.len()].copy_from_slice(&stream);
    for (index, name, kind, start, size, child) in [
        (0, "Root Entry", 5, 0xffff_fffeu32, 0u32, 1u32),
        (1, "Workbook", 2, 0, 4096, 0xffff_ffff),
    ] {
        let at = 9 * 512 + index * 128;
        for (i, unit) in name.encode_utf16().enumerate() {
            bytes[at + i * 2..at + i * 2 + 2].copy_from_slice(&unit.to_le_bytes());
        }
        bytes[at + 64..at + 66].copy_from_slice(&((name.len() as u16 + 1) * 2).to_le_bytes());
        bytes[at + 66] = kind;
        bytes[at + 68..at + 76].fill(255);
        for (offset, value) in [(76, child), (116, start), (120, size)] {
            bytes[at + offset..at + offset + 4].copy_from_slice(&value.to_le_bytes());
        }
    }
    bytes[10 * 512..].fill(255);
    for id in 0..10 {
        let value = match id {
            0..=6 => id + 1,
            7 | 8 => 0xffff_fffeu32,
            _ => 0xffff_fffd,
        };
        let at = 10 * 512 + id as usize * 4;
        bytes[at..at + 4].copy_from_slice(&value.to_le_bytes());
    }
    let mut shell = shell(&bytes);
    let result = shell.exec("ssconvert input.xls output.csv").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(shell.exec("cat output.csv").unwrap().stdout, "42.5\n");
}

#[test]
fn xls_variable_function_tokens_keep_their_argument_count() {
    let mut formula = vec![0; 22];
    let tokens = [0x1e, 1, 0, 0x1e, 2, 0, 0x42, 2, 4, 0];
    formula[20..22].copy_from_slice(&(tokens.len() as u16).to_le_bytes());
    formula.extend_from_slice(&tokens);
    let mut shell = shell(&raw_workbook(&[(6, formula)]));
    let result = shell
        .exec("ssconvert --recalc input.xls output.csv")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(shell.exec("cat output.csv").unwrap().stdout, "3\n");
}
