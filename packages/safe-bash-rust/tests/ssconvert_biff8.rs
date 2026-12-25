use safe_bash_rust::vfs::{
    fuse_runtime::{run_fuse_future, write_fuse_file},
    stream_string_to_bytes,
};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn xml(cells: &str) -> String {
    format!(
        r#"<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Audit"><Table><Row>{cells}</Row></Table></Worksheet></Workbook>"#
    )
}

fn reference(name: &str) -> serde_json::Value {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ssconvert-biff8-reference.json")).unwrap();
    fixture["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|case| case["name"] == name)
        .unwrap()
        .clone()
}

fn shell(input: &str) -> Shell {
    let fs = Arc::new(MemoryVfs::new().fuse());
    for (path, bytes) in [
        (b"/input.xml".as_slice(), input.as_bytes()),
        (b"/output.xls", b"existing output"),
    ] {
        run_fuse_future(write_fuse_file(&*fs, path, bytes, &Default::default())).unwrap();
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

// Read the compound-file FAT and directory independently of the exporter.
fn workbook(bytes: &[u8]) -> Vec<u8> {
    assert_eq!(
        &bytes[..8],
        &[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
    );
    assert_eq!(u16_at(bytes, 26), 3);
    let sector_size = 1 << u16_at(bytes, 30);
    let mut fat = Vec::new();
    for i in 0..u32_at(bytes, 44) {
        let start = (u32_at(bytes, 76 + 4 * i) + 1) * sector_size;
        fat.extend(
            bytes[start..start + sector_size]
                .chunks_exact(4)
                .map(|b| u32_at(b, 0)),
        );
    }
    let chain = |mut sector: usize| {
        let mut data = Vec::new();
        while sector < 0xffff_fffa {
            assert!(data.len() < bytes.len());
            let start = (sector + 1) * sector_size;
            data.extend_from_slice(&bytes[start..start + sector_size]);
            sector = fat[sector];
        }
        data
    };
    let directory = chain(u32_at(bytes, 48));
    let entry = directory
        .chunks_exact(128)
        .find(|e| {
            let length = u16_at(e, 64) as usize;
            e[66] == 2
                && String::from_utf16(
                    &e[..length - 2]
                        .chunks_exact(2)
                        .map(|b| u16_at(b, 0))
                        .collect::<Vec<_>>(),
                )
                .unwrap()
                    == "Workbook"
        })
        .unwrap();
    let size = u32_at(entry, 120);
    assert!(size >= 4096);
    let mut stream = chain(u32_at(entry, 116));
    stream.truncate(size);
    stream
}

fn records(bytes: &[u8]) -> Vec<(u16, &[u8])> {
    let mut result = Vec::new();
    let mut at = 0;
    while at + 4 <= bytes.len() {
        let kind = u16_at(bytes, at);
        let size = u16_at(bytes, at + 2) as usize;
        if kind == 0 {
            break;
        }
        result.push((kind, &bytes[at + 4..at + 4 + size]));
        at += 4 + size;
    }
    result
}

#[test]
fn biff8_exports_numeric_cells_through_native_virtual_filesystem() {
    let captured = reference("numbers");
    let mut shell = shell(captured["input"].as_str().unwrap());
    let result = shell.exec("ssconvert -I Gnumeric_Excel:excel_xml -T Gnumeric_Excel:excel_biff8 input.xml output.xls").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!((result.stdout.as_str(), result.stderr.as_str()), ("", ""));
    assert!(!result.used_typescript_bridge);
    let bytes = stream_string_to_bytes(&shell.exec("cat output.xls").unwrap().stdout);
    let stream = workbook(&bytes);
    let records = records(&stream);
    assert_eq!(records.iter().filter(|(kind, _)| *kind == 0xe0).count(), 16);
    let numbers: Vec<_> = records
        .iter()
        .filter(|(kind, _)| *kind == 0x203)
        .map(|(_, cell)| {
            assert_eq!(u16_at(cell, 4), 15);
            (
                u16_at(cell, 0),
                u16_at(cell, 2),
                f64::from_le_bytes(cell[6..14].try_into().unwrap()),
            )
        })
        .collect();
    // Gnumeric 1.12.56 recorded values; the 1.12.61 runtime was not used.
    assert_eq!(numbers, [(0, 0, 42.5), (0, 1, -2.0)]);
    assert_eq!(
        format!("{},{}\n", numbers[0].2, numbers[1].2),
        captured["csv"].as_str().unwrap()
    );
    let bound = records.iter().find(|(kind, _)| *kind == 0x85).unwrap().1;
    let sheet = u32_at(bound, 0);
    assert_eq!(u16_at(&stream, sheet), 0x809);
    assert_eq!(u16_at(&stream, sheet + 6), 0x10);
}

#[test]
fn biff8_preserves_unicode_strings_and_formula_tokens_and_cache() {
    let captured = reference("strings-formula");
    let mut shell = shell(captured["input"].as_str().unwrap());
    let result = shell.exec("ssconvert input.xml output.xls").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    let bytes = stream_string_to_bytes(&shell.exec("cat output.xls").unwrap().stdout);
    let stream = workbook(&bytes);
    let records = records(&stream);
    let sst = records.iter().find(|(kind, _)| *kind == 0xfc).unwrap().1;
    let length = u16_at(sst, 8) as usize;
    assert_eq!(sst[10], 1);
    let text = String::from_utf16(
        &sst[11..11 + 2 * length]
            .chunks_exact(2)
            .map(|b| u16_at(b, 0))
            .collect::<Vec<_>>(),
    )
    .unwrap();
    assert_eq!(text, "Café 東京 😀");
    let formula = records.iter().find(|(kind, _)| *kind == 6).unwrap().1;
    assert_eq!(f64::from_le_bytes(formula[6..14].try_into().unwrap()), 40.5);
    assert_eq!(
        format!("\"{text}\",42.5,-2,40.5\n"),
        captured["csv"].as_str().unwrap()
    );
    // ptgArea(B1:C1) followed by SUM; retaining tokens permits recalculation.
    assert_eq!(
        &formula[22..],
        &[0x25, 0, 0, 0, 0, 1, 0xc0, 2, 0xc0, 0x42, 1, 4, 0]
    );
}

#[test]
fn biff8_refusals_leave_existing_output_unchanged() {
    for cells in [
        r#"<Cell><Data ss:Type="Number">broken</Data></Cell>"#,
        r#"<Cell ss:Index="257"><Data ss:Type="Number">1</Data></Cell>"#,
        r#"<Cell ss:Formula="=UNSUPPORTED(1)"><Data ss:Type="Number">1</Data></Cell>"#,
    ] {
        let mut shell = shell(&xml(cells));
        let result = shell.exec("ssconvert -I Gnumeric_Excel:excel_xml -T Gnumeric_Excel:excel_biff8 input.xml output.xls").unwrap();
        assert_eq!(result.exit_code, 1, "{cells}: {result:?}");
        assert!(!result.used_typescript_bridge);
        assert!(!result.stderr.contains("Unknown exporter"), "{result:?}");
        assert_eq!(
            shell.exec("cat output.xls").unwrap().stdout,
            "existing output"
        );
    }
    let captured = reference("truncated");
    let mut shell = shell(captured["input"].as_str().unwrap());
    let result = shell.exec("ssconvert -I Gnumeric_Excel:excel_xml -T Gnumeric_Excel:excel_biff8 input.xml output.xls").unwrap();
    assert_eq!(
        result.exit_code,
        captured["exitCode"].as_i64().unwrap() as i32,
        "{result:?}"
    );
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        shell.exec("cat output.xls").unwrap().stdout,
        "existing output"
    );
}

#[test]
fn biff8_enforces_output_budget_before_publication() {
    let mut shell = shell(&xml(r#"<Cell><Data ss:Type="Number">42.5</Data></Cell>"#));
    shell.set_limits(ShellLimits {
        max_output_bytes: 4096,
        ..Default::default()
    });
    let result = shell.exec("ssconvert input.xml output.xls").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        shell.exec("cat output.xls").unwrap().stdout,
        "existing output"
    );
}

#[test]
fn biff8_continues_long_unicode_strings_across_records_and_fat_sectors() {
    let text = "東京".repeat(16000);
    let mut shell = shell(&xml(&format!(
        r#"<Cell><Data ss:Type="String">{text}</Data></Cell>"#
    )));
    let result = shell.exec("ssconvert input.xml output.xls").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(!result.used_typescript_bridge);
    let bytes = stream_string_to_bytes(&shell.exec("cat output.xls").unwrap().stdout);
    assert!(u32_at(&bytes, 44) > 1);
    let stream = workbook(&bytes);
    let records = records(&stream);
    let start = records.iter().position(|(kind, _)| *kind == 0xfc).unwrap();
    let sst = records[start].1;
    assert_eq!(u16_at(sst, 8), 32000);
    let mut units: Vec<_> = sst[11..].chunks_exact(2).map(|b| u16_at(b, 0)).collect();
    for (_, payload) in records[start + 1..]
        .iter()
        .take_while(|(kind, _)| *kind == 0x3c)
    {
        assert_eq!(payload[0], 1);
        units.extend(payload[1..].chunks_exact(2).map(|b| u16_at(b, 0)));
    }
    assert_eq!(String::from_utf16(&units).unwrap(), text);
}

#[test]
fn biff8_rejects_oversized_cell_strings_and_small_memory_budgets() {
    for (length, memory) in [(32768, 64 * 1024 * 1024), (2000, 4096)] {
        let text = "a".repeat(length);
        let mut shell = shell(&xml(&format!(
            r#"<Cell><Data ss:Type="String">{text}</Data></Cell>"#
        )));
        shell.set_limits(ShellLimits {
            max_memory_bytes: memory,
            ..Default::default()
        });
        let result = shell.exec("ssconvert input.xml output.xls").unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(!result.used_typescript_bridge);
        shell.set_limits(ShellLimits::default());
        assert_eq!(
            shell.exec("cat output.xls").unwrap().stdout,
            "existing output"
        );
    }
}

#[test]
fn biff8_retains_absolute_and_relative_formula_references() {
    let mut shell = shell(&xml(
        r#"<Cell><Data ss:Type="Number">1</Data></Cell><Cell><Data ss:Type="Number">2</Data></Cell><Cell ss:Formula="=R1C1+RC[-1]"><Data ss:Type="Number">3</Data></Cell>"#,
    ));
    let result = shell.exec("ssconvert input.xml output.xls").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let stream = workbook(&stream_string_to_bytes(
        &shell.exec("cat output.xls").unwrap().stdout,
    ));
    let records = records(&stream);
    let formula = records.iter().find(|(kind, _)| *kind == 6).unwrap().1;
    assert_eq!(&formula[22..], &[0x24, 0, 0, 0, 0, 0x24, 0, 0, 1, 0xc0, 3]);
}

#[test]
fn biff8_preserves_boolean_error_and_text_formula_caches() {
    let mut shell = shell(&xml(
        r#"<Cell><Data ss:Type="Boolean">true</Data></Cell><Cell><Data ss:Type="Error">#DIV/0!</Data></Cell><Cell ss:Formula="=&quot;hello&quot;"><Data ss:Type="String">hello</Data></Cell><Cell ss:Formula="=1=1"><Data ss:Type="Boolean">true</Data></Cell><Cell ss:Formula="=1/0"><Data ss:Type="Error">#DIV/0!</Data></Cell>"#,
    ));
    let result = shell.exec("ssconvert input.xml output.xls").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(!result.used_typescript_bridge);
    let stream = workbook(&stream_string_to_bytes(
        &shell.exec("cat output.xls").unwrap().stdout,
    ));
    let records = records(&stream);
    let values: Vec<_> = records
        .iter()
        .filter(|(kind, _)| *kind == 0x205)
        .map(|(_, payload)| &payload[6..8])
        .collect();
    assert_eq!(values, [&[1, 0], &[7, 1]]);
    let caches: Vec<_> = records
        .iter()
        .filter(|(kind, _)| *kind == 6)
        .map(|(_, payload)| &payload[6..14])
        .collect();
    assert_eq!(
        caches,
        [
            &[0, 0, 0, 0, 0, 0, 255, 255],
            &[1, 0, 1, 0, 0, 0, 255, 255],
            &[2, 0, 7, 0, 0, 0, 255, 255],
        ]
    );
    let string = records.iter().find(|(kind, _)| *kind == 0x207).unwrap().1;
    assert_eq!(
        string,
        &[5, 0, 1, b'h', 0, b'e', 0, b'l', 0, b'l', 0, b'o', 0]
    );
}
