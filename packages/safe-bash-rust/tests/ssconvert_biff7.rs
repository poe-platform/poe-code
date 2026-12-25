use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use serde_json::{Value, json};
use std::sync::Arc;

fn shell(input: &str) -> Shell {
    let fs = Arc::new(MemoryVfs::new().fuse());
    for (path, bytes) in [
        (b"/input.xml".as_slice(), input.as_bytes()),
        (b"/output.xls", b"saved output"),
    ] {
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            path,
            bytes,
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

fn short(bytes: &[u8], at: usize) -> u16 {
    u16::from_le_bytes(bytes[at..at + 2].try_into().unwrap())
}
fn long(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap())
}

// Inspect the public CFB chain and BIFF records independently of the exporter.
fn book(bytes: &[u8]) -> Vec<u8> {
    assert_eq!(
        &bytes[..8],
        &[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
    );
    assert_eq!(short(bytes, 30), 9);
    let sector = |id: u32| &bytes[(id as usize + 1) * 512..(id as usize + 2) * 512];
    let fat: Vec<_> = (0..long(bytes, 44) as usize)
        .flat_map(|i| {
            sector(long(bytes, 76 + i * 4))
                .chunks_exact(4)
                .map(|b| long(b, 0))
        })
        .collect();
    let chain = |mut id: u32| {
        let mut output = Vec::new();
        let mut count = 0;
        while id != 0xffff_fffe {
            assert!(count < fat.len(), "cyclic CFB chain");
            count += 1;
            output.extend(sector(id));
            id = fat[id as usize];
        }
        output
    };
    let directory = chain(long(bytes, 48));
    let entry = directory
        .chunks_exact(128)
        .find(|entry| entry[66] == 2 && &entry[..10] == b"B\0o\0o\0k\0\0\0")
        .unwrap();
    let size = long(entry, 120) as usize;
    assert!(size >= 4096);
    let mut stream = chain(long(entry, 116));
    stream.truncate(size);
    stream
}

fn records(bytes: &[u8]) -> Vec<(u16, &[u8])> {
    let mut at = 0;
    let mut result = Vec::new();
    while at + 4 <= bytes.len() {
        let id = short(bytes, at);
        if id == 0 {
            assert!(bytes[at..].iter().all(|b| *b == 0));
            break;
        }
        let end = at + 4 + short(bytes, at + 2) as usize;
        result.push((id, &bytes[at + 4..end]));
        at = end;
    }
    result
}

fn fixtures() -> Value {
    serde_json::from_str(include_str!("fixtures/ssconvert-biff7-reference.json")).unwrap()
}

#[test]
fn biff7_matches_recorded_gnumeric_numeric_string_and_formula_cells() {
    for case in fixtures()["cases"].as_array().unwrap() {
        let mut shell = shell(case["input"].as_str().unwrap());
        let result = shell.exec("ssconvert -I Gnumeric_Excel:excel_xml -T Gnumeric_Excel:excel_biff7 input.xml output.xls").unwrap();
        assert_eq!(
            result.exit_code,
            case["status"].as_i64().unwrap() as i32,
            "{}: {result:?}",
            case["name"]
        );
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        let bytes = safe_bash_rust::vfs::stream_string_to_bytes(
            &shell.exec("cat output.xls").unwrap().stdout,
        );
        let stream = book(&bytes);
        let records = records(&stream);
        let bounds = records.iter().find(|(id, _)| *id == 0x85).unwrap().1;
        assert_eq!(&bounds[6..], b"\x05Audit");
        let start = long(bounds, 0) as usize;
        assert_eq!(short(&stream, start), 0x809);
        assert_eq!(short(&stream, start + 4), 0x500);
        let mut cells = Vec::new();
        let mut formulas = Vec::new();
        for (id, data) in &records {
            match id {
                0x203 | 6 => {
                    assert_eq!(short(data, 0), 0);
                    assert_eq!(short(data, 2) as usize, cells.len());
                    cells.push(json!(f64::from_le_bytes(data[6..14].try_into().unwrap())));
                    if *id == 6 {
                        formulas.push(&data[22..]);
                    }
                }
                0x204 => {
                    let count = short(data, 6) as usize;
                    let (text, _, errors) = encoding_rs::WINDOWS_1252.decode(&data[8..8 + count]);
                    assert!(!errors);
                    cells.push(json!(text));
                }
                _ => {}
            }
        }
        assert_eq!(json!(cells), case["cells"], "{}", case["name"]);
        if case["name"] == "formulas" {
            assert_eq!(
                formulas.len(),
                2,
                "cached values must retain their formulas"
            );
            assert_eq!(formulas[0], &[0x24, 0, 0xc0, 0, 0x24, 0, 0xc0, 1, 3]);
            assert_eq!(formulas[1], &[0x25, 0, 0xc0, 0, 0xc0, 0, 1, 0x42, 1, 4, 0]);
        }
    }
}

#[test]
fn biff7_refusals_preserve_existing_output_and_do_not_use_a_bridge() {
    let input = fixtures()["cases"][0]["input"].as_str().unwrap().to_owned();
    for (input, options, limit) in [
        (
            fixtures()["malformed"]["input"]
                .as_str()
                .unwrap()
                .to_owned(),
            "",
            None,
        ),
        (input.clone(), "-O unknown=value", None),
        (
            input.replace("<Cell>", "<Cell ss:Formula=\"=UNSUPPORTED(1)\">"),
            "",
            None,
        ),
        (input.clone(), "", Some(4096)),
        (input.replace("<Row>", "<Row ss:Index=\"16385\">"), "", None),
    ] {
        let mut shell = shell(&input);
        if let Some(limit) = limit {
            shell.set_limits(ShellLimits {
                max_output_bytes: limit,
                ..Default::default()
            });
        }
        let result = shell.exec(&format!("ssconvert -I Gnumeric_Excel:excel_xml -T Gnumeric_Excel:excel_biff7 {options} input.xml output.xls")).unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert!(!result.used_typescript_bridge);
        assert!(!result.stderr.contains("Unknown exporter"), "{result:?}");
        assert_eq!(shell.exec("cat output.xls").unwrap().stdout, "saved output");
        assert_eq!(shell.exec("cat input.xml").unwrap().stdout, input);
    }
}

#[test]
fn biff7_keeps_multiple_sheets_and_continued_text_across_fat_sectors() {
    let text = "a".repeat(4000);
    let cells = format!("<Cell><Data ss:Type=\"String\">{text}</Data></Cell>").repeat(25);
    let input = format!(
        r#"<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="First"><Table><Row>{cells}</Row></Table></Worksheet><Worksheet ss:Name="Second"><Table><Row><Cell><Data ss:Type="Number">7</Data></Cell></Row></Table></Worksheet></Workbook>"#
    );
    let mut shell = shell(&input);
    let result = shell
        .exec("ssconvert -T Gnumeric_Excel:excel_biff7 input.xml output.xls")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(!result.used_typescript_bridge);
    let bytes =
        safe_bash_rust::vfs::stream_string_to_bytes(&shell.exec("cat output.xls").unwrap().stdout);
    assert!(long(&bytes, 44) > 1, "exercise more than one FAT sector");
    let stream = book(&bytes);
    let records = records(&stream);
    let bounds: Vec<_> = records.iter().filter(|(id, _)| *id == 0x85).collect();
    assert_eq!(bounds.len(), 2);
    for bound in bounds {
        let start = long(bound.1, 0) as usize;
        assert_eq!(short(&stream, start), 0x809);
        assert_eq!(short(&stream, start + 6), 16);
    }
    let mut labels: Vec<Vec<u8>> = Vec::new();
    for (id, bytes) in records {
        match id {
            0x204 => {
                assert_eq!(short(bytes, 6), 4000);
                labels.push(bytes[8..].to_vec());
            }
            0x3c => labels.last_mut().unwrap().extend(bytes),
            _ => {}
        }
    }
    assert_eq!(labels.len(), 25);
    assert!(labels.iter().all(|label| label == text.as_bytes()));
}

#[test]
fn biff7_obeys_caller_memory_and_work_limits_before_publication() {
    for limits in [
        ShellLimits {
            max_memory_bytes: 16000,
            ..Default::default()
        },
        ShellLimits {
            max_loop_iterations: 12,
            ..Default::default()
        },
    ] {
        let mut shell = shell(fixtures()["cases"][0]["input"].as_str().unwrap());
        shell.set_limits(limits);
        match shell.exec("ssconvert -T Gnumeric_Excel:excel_biff7 input.xml output.xls") {
            Ok(result) => {
                assert_ne!(result.exit_code, 0, "{result:?}");
                assert!(!result.used_typescript_bridge);
            }
            Err(error) => assert!(error.contains("limit"), "{error}"),
        }
        shell.set_limits(ShellLimits::default());
        assert_eq!(shell.exec("cat output.xls").unwrap().stdout, "saved output");
    }
}
