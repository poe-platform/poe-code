use mcp_protocol_rust::json;
use safe_bash_rust::commands::{codecs::{parse_zip_archive, serialize_zip_archive}, spreadsheet::{Spreadsheet, XlsxPackage}};
const LIMIT: usize = 64 * 1024 * 1024;

#[test]
fn unchanged_imports_keep_bytes_but_edits_drop_obsolete_source_records() {
    let input = fixture();
    let mut book = Spreadsheet::import_xlsx(&input, LIMIT).unwrap();
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), input);
    let saved = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    assert_eq!(saved.export_xlsx(LIMIT).unwrap(), input);
    book.edit(&[(0, 1, 0, "Replacement")], LIMIT).unwrap();
    assert!(book.to_json().get("xlsx_package").is_none());
    let saved = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    let output = saved.export_xlsx(LIMIT).unwrap();
    let reopened = Spreadsheet::import_xlsx(&output, LIMIT).unwrap();
    assert_eq!(reopened.input(0, 1, 0), "Replacement");
    assert!(!parse_zip_archive(&output).unwrap().iter().any(|part| part.name == "customXml/item1.xml"));
}

fn fixture() -> Vec<u8> {
    let mut book = Spreadsheet::new();
    book.edit(
        &[(0, 0, 0, "1.1"), (0, 0, 1, "=A1*2"), (0, 1, 0, "Hello")],
        LIMIT,
    )
    .unwrap();
    let mut parts = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
    // A producer-specific package part outside the editable cell model.
    let mut extra = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap())
        .unwrap()
        .remove(0);
    extra.name = "customXml/item1.xml".into();
    extra.content = br#"<?xml version='1.0'?><custom xmlns='urn:vendor' label='keep &amp; preserve'><!--spacing-->  &#65; </custom>"#.to_vec();
    parts.push(extra);
    parts.reverse();
    serialize_zip_archive(&parts)
}

#[test]
fn package_ast_preserves_independent_record_order_and_edits_named_xml() {
    let mut input = fixture();
    let end = input.len() - 22;
    let start = u32::from_le_bytes(input[end + 16..end + 20].try_into().unwrap()) as usize;
    let mut position = start;
    let mut records = Vec::new();
    while position < end {
        let size = 46
            + [28, 30, 32]
                .into_iter()
                .map(|i| {
                    u16::from_le_bytes(input[position + i..position + i + 2].try_into().unwrap())
                        as usize
                })
                .sum::<usize>();
        records.push(input[position..position + size].to_vec());
        position += size;
    }
    let central: Vec<_> = records.into_iter().rev().flatten().collect();
    input[start..end].copy_from_slice(&central);
    input[end + 20..end + 22].copy_from_slice(&7u16.to_le_bytes());
    input.extend_from_slice(b"comment");
    let ast = XlsxPackage::parse(&input, LIMIT).unwrap();
    assert!(ast.names().any(|name| name == "customXml/item1.xml"));
    assert_eq!(
        ast.xml("customXml/item1.xml", LIMIT).unwrap().nodes.len(),
        1
    );
    let saved = json::stringify(&ast.to_json());
    drop(ast);
    let value = json::parse(saved.as_bytes(), json::Limits::default()).unwrap();
    let mut ast = XlsxPackage::from_json(&value, LIMIT).unwrap();
    assert_eq!(ast.write(LIMIT).unwrap(), input);
    let before = ast.to_json();
    let unchanged = ast.part("xl/worksheets/sheet1.xml", LIMIT).unwrap();
    ast.replace_part(
        "customXml/item1.xml",
        br#"<custom xmlns="urn:vendor">Changed</custom>"#.to_vec(),
        LIMIT,
    )
    .unwrap();
    let output = ast.write(LIMIT).unwrap();
    let parsed = XlsxPackage::parse(&output, LIMIT).unwrap();
    let after = parsed.to_json();
    let (Some(json::Value::Array(before_parts)), Some(json::Value::Array(after_parts))) =
        (before.get("parts"), after.get("parts"))
    else {
        panic!("package parts");
    };
    for (name, (a, b)) in ast.names().zip(before_parts.iter().zip(after_parts)) {
        if name != "customXml/item1.xml" {
            assert_eq!(
                a.get("local"),
                b.get("local"),
                "unchanged compressed record {name}"
            );
        }
    }
    assert_eq!(
        parsed.part("xl/worksheets/sheet1.xml", LIMIT).unwrap(),
        unchanged
    );
    assert_eq!(
        parsed.part("customXml/item1.xml", LIMIT).unwrap(),
        br#"<custom xmlns="urn:vendor">Changed</custom>"#
    );
    assert!(output.ends_with(b"comment"));
    assert!(
        ast.replace_part("customXml/item1.xml", b"<broken>".to_vec(), LIMIT)
            .is_err()
    );
    assert_eq!(ast.write(LIMIT).unwrap(), output);
}

#[test]
fn package_json_rejects_mismatched_names_bad_base64_and_out_of_budget_data() {
    let input = fixture();
    let ast = XlsxPackage::parse(&input, LIMIT).unwrap();
    let saved = json::stringify(&ast.to_json());
    for altered in [
        saved.replace("customXml/item1.xml", "other.xml"),
        saved.replacen("\"prefix\":\"\"", "\"prefix\":\"!!!!\"", 1),
    ] {
        assert_ne!(altered, saved);
        let value = json::parse(altered.as_bytes(), json::Limits::default()).unwrap();
        assert!(XlsxPackage::from_json(&value, LIMIT).is_err());
    }
    assert!(XlsxPackage::parse(&input, 10).is_err());
    assert!(ast.write(10).is_err());
    let mut corrupt = input;
    let at = corrupt
        .windows(8)
        .position(|bytes| bytes == b"preserve")
        .unwrap();
    corrupt[at] ^= 1;
    assert!(
        XlsxPackage::parse(&corrupt, LIMIT).is_err(),
        "CRC checked before retaining source records"
    );
}

#[test]
fn compressed_descriptors_and_zip64_records_survive_json_and_part_replacement() {
    use safe_bash_rust::commands::codecs::crc32_ieee;
    for wide in [false, true] {
        let name = b"part.xml";
        let data = b"<root>original</root>";
        // A valid raw DEFLATE stored block, preserving its original representation.
        let mut compressed = vec![1];
        compressed.extend_from_slice(&(data.len() as u16).to_le_bytes());
        compressed.extend_from_slice(&(!(data.len() as u16)).to_le_bytes());
        compressed.extend_from_slice(data);
        let mut wire = Vec::new();
        macro_rules! n {
            ($value:expr) => {
                wire.extend_from_slice(&$value.to_le_bytes())
            };
        }
        n!(0x04034b50u32);
        n!(if wide { 45u16 } else { 20u16 });
        n!(8u16);
        n!(8u16);
        n!(0u32);
        n!(0u32);
        n!(if wide { u32::MAX } else { 0u32 });
        n!(if wide { u32::MAX } else { 0u32 });
        n!(name.len() as u16);
        n!(if wide { 20u16 } else { 0u16 });
        wire.extend_from_slice(name);
        if wide {
            n!(1u16);
            n!(16u16);
            n!(data.len() as u64);
            n!(compressed.len() as u64);
        }
        wire.extend_from_slice(&compressed);
        n!(0x08074b50u32);
        n!(crc32_ieee(data));
        if wide {
            n!(compressed.len() as u64);
            n!(data.len() as u64);
        } else {
            n!(compressed.len() as u32);
            n!(data.len() as u32);
        }
        let offset = wire.len();
        n!(0x02014b50u32);
        n!(45u16);
        n!(if wide { 45u16 } else { 20u16 });
        n!(8u16);
        n!(8u16);
        n!(0u32);
        n!(crc32_ieee(data));
        n!(if wide {
            u32::MAX
        } else {
            compressed.len() as u32
        });
        n!(if wide { u32::MAX } else { data.len() as u32 });
        n!(name.len() as u16);
        n!(if wide { 28u16 } else { 0u16 });
        n!(0u16);
        n!(0u16);
        n!(0u16);
        n!(0u32);
        n!(if wide { u32::MAX } else { 0u32 });
        wire.extend_from_slice(name);
        if wide {
            n!(1u16);
            n!(24u16);
            n!(data.len() as u64);
            n!(compressed.len() as u64);
            n!(0u64);
        }
        let size = wire.len() - offset;
        let end = wire.len();
        if wide {
            n!(0x06064b50u32);
            n!(44u64);
            n!(45u16);
            n!(45u16);
            n!(0u64);
            n!(1u64);
            n!(1u64);
            n!(size as u64);
            n!(offset as u64);
            n!(0x07064b50u32);
            n!(0u32);
            n!(end as u64);
            n!(1u32);
        }
        n!(0x06054b50u32);
        n!(0u32);
        n!(if wide { u16::MAX } else { 1u16 });
        n!(if wide { u16::MAX } else { 1u16 });
        n!(if wide { u32::MAX } else { size as u32 });
        n!(if wide { u32::MAX } else { offset as u32 });
        n!(0u16);
        let package = XlsxPackage::parse(&wire, LIMIT).unwrap();
        let mut package = XlsxPackage::from_json(&package.to_json(), LIMIT).unwrap();
        assert_eq!(package.write(LIMIT).unwrap(), wire);
        assert_eq!(package.part("part.xml", LIMIT).unwrap(), data);
        package
            .replace_part("part.xml", data.to_vec(), LIMIT)
            .unwrap();
        assert_eq!(
            package.write(LIMIT).unwrap(),
            wire,
            "identical replacement preserves compression"
        );
        package
            .replace_part(
                "part.xml",
                b"<root>edited content with a different size</root>".to_vec(),
                LIMIT,
            )
            .unwrap();
        let output = package.write(LIMIT).unwrap();
        let parsed = XlsxPackage::parse(&output, LIMIT).unwrap();
        assert_eq!(
            parsed.part("part.xml", LIMIT).unwrap(),
            b"<root>edited content with a different size</root>"
        );
        let reopened = XlsxPackage::from_json(&package.to_json(), LIMIT).unwrap();
        assert_eq!(reopened.write(LIMIT).unwrap(), output);
        assert!(!String::from_utf8_lossy(&output).contains("original"));
    }
}

