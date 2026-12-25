use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn dbf(fields: &[(&str, u8, u8)], records: &[&[u8]], codepage: u8) -> Vec<u8> {
    let header = 33 + fields.len() * 32;
    let width = 1 + fields
        .iter()
        .map(|field| usize::from(field.2))
        .sum::<usize>();
    let mut bytes = vec![0; header];
    bytes[0] = 3;
    bytes[4..8].copy_from_slice(&(records.len() as u32).to_le_bytes());
    bytes[8..10].copy_from_slice(&(header as u16).to_le_bytes());
    bytes[10..12].copy_from_slice(&(width as u16).to_le_bytes());
    bytes[29] = codepage;
    for (index, &(name, kind, size)) in fields.iter().enumerate() {
        let at = 32 + index * 32;
        bytes[at..at + name.len()].copy_from_slice(name.as_bytes());
        bytes[at + 11] = kind;
        bytes[at + 16] = size;
    }
    bytes[header - 1] = 13;
    for record in records {
        assert_eq!(record.len(), width);
        bytes.extend_from_slice(record);
    }
    bytes.push(26);
    bytes
}

fn shell(bytes: &[u8]) -> Shell {
    let fs = Arc::new(MemoryVfs::new().fuse());
    for (path, data) in [
        (b"/input.dbf".as_slice(), bytes),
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
fn xbase_explicit_and_detected_import_match_recorded_gnumeric_ascii_csv() {
    // Gnumeric 1.12.56 and 1.12.61 independently recorded this exact CSV.
    let bytes = dbf(&[("Value", b'C', 5)], &[b" Alpha", b" Beta "], 3);
    for option in ["-I Gnumeric_xbase:xbase", ""] {
        let mut shell = shell(&bytes);
        let result = shell
            .exec(&format!(
                "ssconvert {option} -T Gnumeric_stf:stf_csv input.dbf output.csv"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            shell.exec("cat output.csv").unwrap().stdout,
            "Value\nAlpha\nBeta\n"
        );
    }
}

#[test]
fn xbase_preserves_field_types_and_compacts_deleted_records() {
    let bytes = dbf(
        &[("Name", b'C', 5), ("Amount", b'N', 5), ("Active", b'L', 1)],
        &[
            b" Caf\xe9  12.5T",
            b"*Gone     9F",
            b" Bob   -2.5n",
            b" 001       ?",
            b" =1+1     0Y",
        ],
        3,
    );
    let mut shell = shell(&bytes);
    let result = shell
        .exec("ssconvert -I Gnumeric_xbase:xbase input.dbf output.csv")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.stderr, "");
    assert_eq!(
        shell.exec("cat output.csv").unwrap().stdout,
        "Name,Amount,Active\nCafé,12.5,TRUE\nBob,-2.5,FALSE\n001,0,\n=1+1,0,TRUE\n"
    );
}

#[test]
fn xbase_decodes_codepages_and_trims_only_character_padding() {
    for (codepage, record, expected) in [
        (1, b" Caf\x82 \t".as_slice(), "Café"),
        (2, b" Caf\x82 \t", "Café"),
        (3, b" \x80 \0xyz", "€"),
        (0xc9, b" \xcf\xf0\xe8\xe2\xe5\xf2", "Привет"),
        (0x7b, b" \x93\xfa\x96\x7b  ", "日本"),
        (3, b"   A   ", "\"  A\""),
    ] {
        let mut shell = shell(&dbf(&[("Value", b'C', 6)], &[record], codepage));
        let result = shell.exec("ssconvert input.dbf output.csv").unwrap();
        assert_eq!(result.exit_code, 0, "{codepage}: {result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(
            shell.exec("cat output.csv").unwrap().stdout,
            format!("Value\n{expected}\n")
        );
    }
}

#[test]
fn xbase_numeric_prefixes_match_recorded_gnumeric_values() {
    // Gnumeric gnm_strto cases retained by the TypeScript DBF provider tests.
    for (text, expected) in [
        ("12.5tail", "12.5"),
        ("garbage", "0"),
        ("0x1.8p+2", "0"),
        ("-1e-999", "0"),
        ("1e999", "#NUM!"),
        ("-INFINITYtail", "#NUM!"),
        ("nan", "#NUM!"),
    ] {
        let record = format!(" {text:16}");
        let mut shell = shell(&dbf(&[("Amount", b'N', 16)], &[record.as_bytes()], 3));
        let result = shell.exec("ssconvert input.dbf output.csv").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(
            shell.exec("cat output.csv").unwrap().stdout,
            format!("Amount\n{expected}\n")
        );
    }
}

#[test]
fn xbase_refuses_truncated_or_malformed_input_without_replacing_output() {
    let original = dbf(&[("Value", b'C', 5)], &[b" Alpha", b" Beta "], 3);
    let mut invalid = (0..original.len() - 1)
        .map(|length| original[..length].to_vec())
        .collect::<Vec<_>>();
    for (at, value) in [
        (0, 0xff),
        (8, 32),
        (10, 0),
        (10, 5),
        (43, b'Z'),
        (48, 0),
        (48, 6),
        (64, 0),
        (65, b'?'),
    ] {
        let mut bytes = original.clone();
        bytes[at] = value;
        invalid.push(bytes);
    }
    let mut too_many = original.clone();
    too_many[4..8].copy_from_slice(&u32::MAX.to_le_bytes());
    invalid.push(too_many);
    for bytes in invalid {
        let mut shell = shell(&bytes);
        let result = shell
            .exec("ssconvert -I Gnumeric_xbase:xbase input.dbf output.csv")
            .unwrap();
        assert_eq!(result.exit_code, 1, "accepted {bytes:?}: {result:?}");
        assert!(result.stderr.contains("DBF"), "{result:?}");
        assert!(!result.used_typescript_bridge);
        assert!(result.stdout.is_empty());
        assert_eq!(shell.exec("cat output.csv").unwrap().stdout, "saved export");
    }
}

#[test]
fn xbase_bounds_decoded_cells_before_publishing() {
    let bytes = dbf(&[("Value", b'C', 5)], &[b" Alpha", b" Beta "], 3);
    let mut shell = shell(&bytes);
    shell.set_limits(ShellLimits {
        max_input_bytes: 512,
        ..Default::default()
    });
    let result = shell
        .exec("ssconvert -I Gnumeric_xbase:xbase input.dbf output.csv")
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert!(result.stderr.contains("limit"), "{result:?}");
    assert_eq!(shell.exec("cat output.csv").unwrap().stdout, "saved export");
}

#[test]
fn xbase_empty_and_deleted_tables_keep_the_header() {
    for records in [vec![], vec![b"*Alpha".as_slice(), b"*Beta "]] {
        let mut shell = shell(&dbf(&[("Value", b'C', 5)], &records, 3));
        let result = shell.exec("ssconvert input.dbf output.csv").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(shell.exec("cat output.csv").unwrap().stdout, "Value\n");
    }
}

#[test]
fn xbase_missing_codepage_warns_and_retains_latin1_text() {
    let mut shell = shell(&dbf(&[("Value", b'C', 5)], &[b" Caf\xe9 "], 0));
    let result = shell.exec("ssconvert input.dbf output.csv").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(
        result
            .stderr
            .contains("unknown or missing code page information (0)")
    );
    assert_eq!(
        shell.exec("cat output.csv").unwrap().stdout,
        "Value\nCafé\n"
    );
}

#[test]
fn xbase_refuses_invalid_logical_values_and_character_sequences() {
    for bytes in [
        dbf(&[("Value", b'L', 1)], &[b" X"], 3),
        dbf(&[("Value", b'L', 2)], &[b" TT"], 3),
        dbf(&[("Value", b'C', 1)], &[b" \x93"], 0x7b),
        dbf(&[("Value", b'C', 1)], &[b" A"], 0x68),
    ] {
        let mut shell = shell(&bytes);
        let result = shell.exec("ssconvert input.dbf output.csv").unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert!(result.stderr.contains("DBF"), "{result:?}");
        assert_eq!(shell.exec("cat output.csv").unwrap().stdout, "saved export");
    }
}
