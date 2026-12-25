use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn workbook(encoding: &str, value: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="{encoding}"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="S"><Table><Row><Cell><Data ss:Type="String">{value}</Data></Cell></Row></Table></Worksheet></Workbook>"#
    )
}

fn utf16(xml: &str, big: bool) -> Vec<u8> {
    std::iter::once(0xfeff)
        .chain(xml.encode_utf16())
        .flat_map(|unit| {
            if big {
                unit.to_be_bytes()
            } else {
                unit.to_le_bytes()
            }
        })
        .collect()
}

fn convert(input: &[u8], explicit: bool, limit: usize, expected: Result<&str, &str>) {
    let fs = Arc::new(MemoryVfs::new().fuse());
    for (path, data) in [
        (b"/input.xml".as_slice(), input),
        (b"/output.csv".as_slice(), b"existing output".as_slice()),
    ] {
        run_fuse_future(write_fuse_file(&*fs, path, data, &Default::default())).unwrap();
    }
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_input_bytes: limit,
        ..Default::default()
    });
    let importer = if explicit {
        "-I Gnumeric_Excel:excel_xml"
    } else {
        ""
    };
    let result = shell
        .exec(&format!(
            "ssconvert {importer} -T Gnumeric_stf:stf_csv /input.xml /output.csv"
        ))
        .unwrap();
    assert!(!result.used_typescript_bridge, "{result:?}");
    assert_eq!(result.stdout, "", "{result:?}");
    assert_eq!(result.exit_code, i32::from(expected.is_err()), "{result:?}");
    assert_eq!(result.stderr, expected.err().unwrap_or(""), "{result:?}");
    let output =
        run_fuse_future(read_fuse_file(&*fs, b"/output.csv", &Default::default())).unwrap();
    assert_eq!(output, expected.unwrap_or("existing output").as_bytes());
}

#[test]
fn spreadsheetml_unicode_import_and_detection() {
    // Café Ω CSV recorded from native Gnumeric 1.12.61; the supplementary
    // character case additionally exercises UTF-16 surrogate-pair decoding.
    for (value, csv) in [("Café Ω", "\"Café Ω\"\n"), ("Café Ω 😀", "\"Café Ω 😀\"\n")] {
        let utf8 = workbook("UTF-8", value);
        let inputs = [
            utf8.as_bytes().to_vec(),
            [b"\xef\xbb\xbf".as_slice(), utf8.as_bytes()].concat(),
            utf16(&workbook("UTF-16", value), false),
            utf16(&workbook("UTF-16", value), true),
            utf16(&workbook("utf-16le", value), false),
            utf16(&workbook("UTF-16BE", value), true),
            utf16(utf8.split_once("?>").unwrap().1, false),
            utf16(utf8.split_once("?>").unwrap().1, true),
        ];
        for (index, input) in inputs.iter().enumerate() {
            for explicit in [true, false] {
                eprintln!("encoding case {index}, explicit={explicit}, value={value}");
                convert(input, explicit, 16_384, Ok(csv));
            }
        }
    }
}

#[test]
fn spreadsheetml_invalid_encoding_preserves_output() {
    let invalid = "ssconvert: invalid SpreadsheetML workbook\n";
    for big in [false, true] {
        let valid = utf16(&workbook("UTF-16", "Café Ω"), big);
        for tail in [
            vec![0],
            vec![0xd8, 0],
            vec![0xdc, 0],
            vec![0xd8, 0, 0, 0x41],
        ] {
            let mut input = valid.clone();
            input.extend(if big {
                tail
            } else {
                tail.chunks(2)
                    .flat_map(|p| p.iter().rev().copied())
                    .collect()
            });
            convert(&input, true, 16_384, Err(invalid));
        }
        convert(&valid[..valid.len() - 1], true, 16_384, Err(invalid));
        for declared in [
            "UTF-8",
            if big { "UTF-16LE" } else { "UTF-16BE" },
            "ISO-8859-1",
        ] {
            convert(
                &utf16(&workbook(declared, "Café Ω"), big),
                true,
                16_384,
                Err(invalid),
            );
        }
    }
    for declared in ["UTF-16", "UTF-16LE", "UTF-16BE", "ISO-8859-1"] {
        convert(
            workbook(declared, "Café Ω").as_bytes(),
            true,
            16_384,
            Err(invalid),
        );
    }
    for tail in [b"\xc3".as_slice(), b"\xff"] {
        let input = [workbook("UTF-8", "Café Ω").as_bytes(), tail].concat();
        convert(&input, true, 16_384, Err(invalid));
    }
}

#[test]
fn spreadsheetml_decoded_text_obeys_working_limit() {
    let input = utf16(&workbook("UTF-16", &"界".repeat(2048)), false);
    convert(
        &input,
        true,
        16_384,
        Ok(&format!("{}\n", "界".repeat(2048))),
    );
    convert(
        &input,
        true,
        input.len(),
        Err("ssconvert: SpreadsheetML workbook exceeds input limit\n"),
    );
}
