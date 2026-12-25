use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use serde_json::{Value, json};
use std::sync::Arc;

fn shell(input: &str) -> Shell {
    let fs = Arc::new(MemoryVfs::new().fuse());
    for (path, data) in [
        (b"/input.xml".as_slice(), input.as_bytes()),
        (b"/output.xls", b"saved export"),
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

fn u16_at(bytes: &[u8], at: usize) -> u16 {
    u16::from_le_bytes(bytes[at..at + 2].try_into().unwrap())
}
fn u32_at(bytes: &[u8], at: usize) -> usize {
    u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap()) as usize
}

// Independently traverse the CFB FAT/directory, including the two-stream tree.
fn streams(bytes: &[u8]) -> Vec<(String, Vec<u8>)> {
    assert_eq!(&bytes[..8], b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1");
    assert_eq!(u16_at(bytes, 26), 3);
    let sector_size = 1 << u16_at(bytes, 30);
    let mut fat_ids = (0..109)
        .map(|i| u32_at(bytes, 76 + i * 4))
        .filter(|&id| id != 0xffff_ffff)
        .collect::<Vec<_>>();
    let mut difat = u32_at(bytes, 68);
    for _ in 0..u32_at(bytes, 72) {
        let at = (difat + 1) * sector_size;
        fat_ids.extend(
            (0..127)
                .map(|i| u32_at(bytes, at + i * 4))
                .filter(|&id| id != 0xffff_ffff),
        );
        difat = u32_at(bytes, at + 508);
    }
    assert_eq!(fat_ids.len(), u32_at(bytes, 44));
    let fat = fat_ids
        .into_iter()
        .flat_map(|id| {
            let at = (id + 1) * sector_size;
            bytes[at..at + sector_size]
                .chunks_exact(4)
                .map(|b| u32_at(b, 0))
        })
        .collect::<Vec<_>>();
    let chain = |mut id: usize| {
        let mut out = Vec::new();
        while id != 0xffff_fffe {
            assert!(out.len() < bytes.len());
            let at = (id + 1) * sector_size;
            out.extend_from_slice(&bytes[at..at + sector_size]);
            id = fat[id];
        }
        out
    };
    let directory = chain(u32_at(bytes, 48));
    let mut pending = vec![u32_at(&directory, 76)];
    let mut result = Vec::new();
    while let Some(index) = pending.pop() {
        assert!(result.len() < 2, "directory cycle or unexpected stream");
        let entry = &directory[index * 128..index * 128 + 128];
        assert_eq!(entry[66], 2);
        for at in [68, 72] {
            let child = u32_at(entry, at);
            if child != 0xffff_ffff {
                pending.push(child);
            }
        }
        let name = String::from_utf16(
            &entry[..u16_at(entry, 64) as usize - 2]
                .chunks_exact(2)
                .map(|b| u16_at(b, 0))
                .collect::<Vec<_>>(),
        )
        .unwrap();
        let mut stream = chain(u32_at(entry, 116));
        let size = u32_at(entry, 120);
        assert!(size >= 4096);
        stream.truncate(size);
        result.push((name, stream));
    }
    result.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(
        result.iter().map(|s| s.0.as_str()).collect::<Vec<_>>(),
        ["Book", "Workbook"]
    );
    result
}

fn records(bytes: &[u8]) -> Vec<(u16, &[u8])> {
    let mut at = 0;
    let mut out = Vec::new();
    while at + 4 <= bytes.len() && u16_at(bytes, at) != 0 {
        let size = u16_at(bytes, at + 2) as usize;
        out.push((u16_at(bytes, at), &bytes[at + 4..at + 4 + size]));
        at += 4 + size;
    }
    out
}

fn values(records: &[(u16, &[u8])]) -> Vec<Value> {
    let mut strings = Vec::new();
    if let Some((_, sst)) = records.iter().find(|r| r.0 == 0xfc) {
        let mut at = 8;
        for _ in 0..u32_at(sst, 4) {
            let length = u16_at(sst, at) as usize;
            assert_eq!(sst[at + 2], 1);
            strings.push(
                String::from_utf16(
                    &sst[at + 3..at + 3 + length * 2]
                        .chunks_exact(2)
                        .map(|b| u16_at(b, 0))
                        .collect::<Vec<_>>(),
                )
                .unwrap(),
            );
            at += 3 + length * 2;
        }
    }
    records
        .iter()
        .filter_map(|(kind, data)| match kind {
            0x203 | 6 => Some(json!(f64::from_le_bytes(data[6..14].try_into().unwrap()))),
            0x204 => Some(json!(
                encoding_rs::WINDOWS_1252
                    .decode(&data[8..8 + u16_at(data, 6) as usize])
                    .0
            )),
            0xfd => Some(json!(strings[u32_at(data, 6)])),
            _ => None,
        })
        .collect()
}

#[test]
fn dsf_both_streams_match_recorded_gnumeric_values_and_keep_formulas() {
    let reference: Value =
        serde_json::from_str(include_str!("fixtures/ssconvert-dsf-reference.json")).unwrap();
    for case in reference["cases"].as_array().unwrap() {
        let mut shell = shell(case["input"].as_str().unwrap());
        let result = shell.exec("ssconvert -I Gnumeric_Excel:excel_xml -T Gnumeric_Excel:excel_dsf input.xml output.xls").unwrap();
        assert_eq!(
            result.exit_code as i64,
            case["exit_code"].as_i64().unwrap(),
            "{}: {result:?}",
            case["name"]
        );
        assert!(!result.used_typescript_bridge);
        if result.exit_code != 0 {
            assert_eq!(shell.exec("cat output.xls").unwrap().stdout, "saved export");
            continue;
        }
        assert!(result.stderr.is_empty(), "{result:?}");
        let bytes = stream_string_to_bytes(&shell.exec("cat output.xls").unwrap().stdout);
        for (name, stream) in streams(&bytes) {
            let records = records(&stream);
            assert_eq!(records[0].0, 0x809);
            assert_eq!(records.iter().filter(|r| r.0 == 0xe0).count(), 16);
            assert_eq!(
                u16_at(records[0].1, 0),
                if name == "Book" { 0x500 } else { 0x600 }
            );
            if name == "Workbook" {
                assert!(
                    records.iter().any(|r| r.0 == 0x161 && r.1 == [1, 0]),
                    "missing DSF record"
                );
            }
            let expected = case["values"].as_array().unwrap();
            let actual = values(&records);
            for (actual, expected) in actual.iter().zip(expected) {
                if expected.is_number() {
                    assert_eq!(actual.as_f64(), expected.as_f64());
                } else {
                    assert_eq!(actual, expected);
                }
            }
            assert_eq!(actual.len(), expected.len());
            if case["name"] == "formula" {
                let formula = records.iter().find(|r| r.0 == 6).unwrap().1;
                assert!(u16_at(formula, 20) > 0, "formula replaced by cached value");
                assert_eq!(formula.last(), Some(&5), "missing multiply token");
            }
        }
    }
}

#[test]
fn dsf_refusal_preserves_existing_output() {
    let reference: Value =
        serde_json::from_str(include_str!("fixtures/ssconvert-dsf-reference.json")).unwrap();
    let input = reference["cases"][0]["input"].as_str().unwrap();
    for limits in [
        ShellLimits {
            max_input_bytes: 128,
            ..Default::default()
        },
        ShellLimits {
            max_output_bytes: 8192,
            ..Default::default()
        },
        ShellLimits {
            max_memory_bytes: 8192,
            ..Default::default()
        },
    ] {
        let mut shell = shell(input);
        shell.set_limits(limits);
        match shell.exec("ssconvert -I Gnumeric_Excel:excel_xml -T Gnumeric_Excel:excel_dsf input.xml output.xls") {
            Ok(result) => {
                assert_ne!(result.exit_code, 0, "{result:?}");
                assert!(!result.used_typescript_bridge);
            }
            Err(error) => assert!(error.contains("limit") || error.contains("budget"), "{error}"),
        }
        shell.set_limits(ShellLimits::default());
        assert_eq!(shell.exec("cat output.xls").unwrap().stdout, "saved export");
    }
}

#[test]
fn dsf_keeps_sheet_offsets_when_streams_have_different_sector_counts() {
    let input = format!(
        r#"<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Text"><Table><Row><Cell><Data ss:Type="String">{}</Data></Cell></Row></Table></Worksheet><Worksheet ss:Name="Numbers"><Table><Row><Cell><Data ss:Type="Number">42.5</Data></Cell></Row></Table></Worksheet></Workbook>"#,
        "a".repeat(9000)
    );
    let mut shell = shell(&input);
    let result = shell.exec("ssconvert -I Gnumeric_Excel:excel_xml -T Gnumeric_Excel:excel_dsf input.xml output.xls").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(!result.used_typescript_bridge);
    let bytes = stream_string_to_bytes(&shell.exec("cat output.xls").unwrap().stdout);
    let streams = streams(&bytes);
    assert!(streams[0].1.len() > 9000);
    assert!(streams[1].1.len() > 18000);
    for (_, stream) in streams {
        let records = records(&stream);
        let bounds = records.iter().filter(|r| r.0 == 0x85).collect::<Vec<_>>();
        assert_eq!(bounds.len(), 2);
        for bound in bounds {
            let offset = u32_at(bound.1, 0);
            assert_eq!(u16_at(&stream, offset), 0x809);
            assert_eq!(u16_at(&stream, offset + 6), 0x10);
        }
        assert_eq!(records.iter().filter(|r| r.0 == 0xa).count(), 3);
        assert!(records.iter().any(|r| r.0 == 0x3c));
    }
}
