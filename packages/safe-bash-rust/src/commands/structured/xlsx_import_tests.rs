use crate::commands::{collect_operand, write_operand};
use crate::vfs::fuse::FuseCreateFlag;
use crate::ExecutionBudget;
use super::*;

#[test]
fn in2csv_xlsx_skipping_at_eof_has_no_columns() {
    let fs = crate::MemoryVfs::new().fuse();
    let bytes = include_bytes!("../../../tests/fixtures/skip-rows.xlsx");
    write_operand(&fs, &ExecutionBudget::default(), "/input.xlsx", bytes, FuseCreateFlag::Write).unwrap();
    for skip in ["3", "999"] {
        for no_header in [false, true] {
            for no_inference in [false, true] {
                let mut args = vec!["--skip-lines", skip];
                if no_header { args.push("--no-header-row"); }
                if no_inference { args.push("--no-inference"); }
                args.push("/input.xlsx");
                let args = args.into_iter().map(String::from).collect::<Vec<_>>();
                let result = try_run_structured_command("in2csv", &args, "", "/", &Default::default(), &fs, &ExecutionBudget::default()).unwrap();
                assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (0, "\n", ""), "{args:?}");
            }
        }
    }
    for (options, expected) in [
        (vec!["--sheet", "Values", "--skip-lines", "999", "--linenumbers", "--add-bom"], "\u{feff}line_number\n"),
        (vec!["--sheet", "Empty"], "\n"),
        (vec!["--skip-lines", "0"], "Left,Right\nA,B\nC,D\n"),
        (vec!["--skip-lines", "1"], "A,B\nC,D\n"),
        (vec!["--skip-lines", "1", "--no-header-row"], "a,b\nA,B\nC,D\n"),
    ] {
        let args = options.into_iter().chain(["/input.xlsx"]).map(String::from).collect::<Vec<_>>();
        let result = try_run_structured_command("in2csv", &args, "", "/", &Default::default(), &fs, &ExecutionBudget::default()).unwrap();
        assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (0, expected, ""), "{args:?}");
    }
    assert_eq!(collect_operand(&fs, &ExecutionBudget::default(), "/input.xlsx").unwrap(), bytes);
}

#[test]
fn in2csv_infers_boolean_columns_without_changing_mixed_text() {
    let fs = crate::MemoryVfs::new().fuse();
    write_operand(&fs, &ExecutionBudget::default(), "/input.xlsx", include_bytes!("../../../tests/fixtures/boolean-inference.xlsx"), FuseCreateFlag::Write).unwrap();
    for (options, rows) in [
        (vec![], "True,true,True,true,True,True,True\nFalse,ordinary,,MISSING,,False,\nTrue,false,False,false,False,True,False\nFalse,TRUE,,true,True,False,True\n"),
        (vec!["--blanks"], "True,true,true,true,True,True,true\nFalse,ordinary,null,MISSING,,False,\nTrue,false,false,false,False,True,false\nFalse,TRUE,NA,true,True,False,true\n"),
        (vec!["--no-inference"], "True,true,true,true,true, TRUE ,true\nFalse,ordinary,,MISSING,,false,\nTrue,false,false,false,false,yes,false\nFalse,TRUE,,true,true,no,true\n"),
    ] {
        let args = options.into_iter().chain(["/input.xlsx"]).map(String::from).collect::<Vec<_>>();
        let result = try_run_structured_command("in2csv", &args, "", "/", &Default::default(), &fs, &ExecutionBudget::default()).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, format!("Boolean,Mixed,Nullable,CustomNull,Blank,Case,EmptyText\n{rows}"));
    }
}

#[test]
fn xlsx_empty_text_coordinates_follow_overwrites_and_are_budgeted() {
    let xml = r#"<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t/></is></c><c r="C1" t="str"><v></v></c><c r="D1" t="inlineStr"/><c r="E1" t="inlineStr"><is><t/></is></c></row><row><c r="B1"><v>2</v></c></row></sheetData></worksheet>"#;
    let storage = 5 * std::mem::size_of::<String>() + std::mem::size_of::<Vec<String>>() + 1 + 2 * std::mem::size_of::<(usize, usize)>();
    let mut empty = Vec::new();
    assert!(parse_xlsx_worksheet_xml(xml, &[String::new()], ["False", "True"], &mut (storage - 1), &mut empty).is_err());
    let mut remaining = storage;
    let rows = parse_xlsx_worksheet_xml(xml, &[String::new()], ["False", "True"], &mut remaining, &mut empty).unwrap();
    assert_eq!(rows, vec![vec!["", "2", "", "", ""]]);
    assert_eq!(empty, [(0, 0), (0, 4)]);
    assert_eq!(remaining, 0);
}

#[test]
fn xlsx_archive_validates_the_directory_crc_and_aggregate_expansion() {
    let original = include_bytes!("../../../tests/fixtures/xml-prefixes.xlsx");
    assert!(read_xlsx_all_sheets(&original[..original.len() - 22], "Sheet1", ["FALSE", "TRUE"], 65536).is_err());
    assert!(read_xlsx_all_sheets(original, "Sheet1", ["FALSE", "TRUE"], 1024).err().unwrap().contains("input limit"));
    let expanded = include_bytes!("../../../tests/fixtures/expanded-workbook.xlsx");
    assert!(expanded.len() < 8192);
    assert!(read_xlsx_all_sheets(expanded, "Sheet1", ["FALSE", "TRUE"], 8192).err().unwrap().contains("input limit"));
    let streamed = include_bytes!("../../../tests/fixtures/streamed-workbook.xlsx");
    let sheets = read_xlsx_all_sheets(streamed, "Sheet1", ["FALSE", "TRUE"], 65536).unwrap();
    assert_eq!(sheets[0].rows[1], ["café 🚀 & <tag>", " lead bold tail "]);
    let mut crc = original.to_vec();
    let central = crc.windows(4).position(|bytes| bytes == b"PK\x01\x02").unwrap();
    let local = u32::from_le_bytes(crc[central + 42..central + 46].try_into().unwrap()) as usize;
    crc[central + 16] ^= 1;
    crc[local + 14] ^= 1;
    assert!(read_xlsx_all_sheets(&crc, "Sheet1", ["FALSE", "TRUE"], 65536).err().unwrap().contains("CRC32"));
}

#[test]
fn xlsx_xml_part_failures_preserve_exports() {
    let source = include_bytes!("../../../tests/fixtures/xml-prefixes.xlsx");
    for part in ["xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/sharedStrings.xml", "xl/worksheets/sheet1.xml"] {
        let mut entries = read_office_archive(source);
        entries.insert(part.to_string(), b"<broken>".to_vec());
        let bytes = write_zip_stored(&entries.iter().map(|(name, bytes)| (name.as_str(), bytes.as_slice())).collect::<Vec<_>>());
        let fs = crate::MemoryVfs::new().fuse();
        write_operand(&fs, &ExecutionBudget::default(), "/input.xlsx", &bytes, FuseCreateFlag::Write).unwrap();
        write_operand(&fs, &ExecutionBudget::default(), "/output", b"saved export", FuseCreateFlag::Write).unwrap();
        for (command, args) in [("ssconvert", vec!["/input.xlsx", "/output"]), ("pandoc", vec!["-f", "xlsx", "-t", "json", "/input.xlsx", "-o", "/output"]), ("in2csv", vec!["/input.xlsx"])] {
            let args = args.into_iter().map(String::from).collect::<Vec<_>>();
            let result = try_run_structured_command(command, &args, "", "/", &Default::default(), &fs, &ExecutionBudget::default()).unwrap();
            assert_ne!(result.exit_code, 0, "{command} accepted malformed {part}");
            assert_eq!(collect_operand(&fs, &ExecutionBudget::default(), "/output").unwrap(), b"saved export");
            assert!(result.stdout.is_empty());
        }
    }
}

#[test]
fn xlsx_selection_uses_active_view_names_and_checks_every_name_before_publication() {
    let fs = crate::MemoryVfs::new().fuse();
    write_operand(&fs, &ExecutionBudget::default(), "/input.xlsx", include_bytes!("../../../tests/fixtures/selected-sheets.xlsx"), FuseCreateFlag::Write).unwrap();
    for (options, expected) in [(vec![], "Step,Due\nShip,Friday\n"), (vec!["-O", "sheet=STRASSE"], "Unicode\n"), (vec!["-O", "sheet=plan"], "Item,Owner\nPrototype,Ada\n")] {
        let args = options.into_iter().chain(["/input.xlsx", "/output.csv"]).map(String::from).collect::<Vec<_>>();
        let result = try_run_structured_command("ssconvert", &args, "", "/", &Default::default(), &fs, &ExecutionBudget::default()).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(collect_operand(&fs, &ExecutionBudget::default(), "/output.csv").unwrap(), expected.as_bytes());
    }
    write_operand(&fs, &ExecutionBudget::default(), "/out-0.csv", b"saved export", FuseCreateFlag::Write).unwrap();
    let args = ["-S", "-O", "sheet=Plan sheet=Missing", "/input.xlsx", "/out-%n.csv"].map(String::from);
    let result = try_run_structured_command("ssconvert", &args, "", "/", &Default::default(), &fs, &ExecutionBudget::default()).unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(collect_operand(&fs, &ExecutionBudget::default(), "/out-0.csv").unwrap(), b"saved export");
}

#[test]
fn xlsx_boolean_formatting_applies_only_to_boolean_cells() {
    let xml = r#"<worksheet><sheetData><row><c t="b"><v>1</v></c><c t="inlineStr"><is><t>True</t></is></c><c t="b"><v>0</v></c><c t="s"><v>0</v></c></row></sheetData></worksheet>"#;
    for spelling in [["FALSE", "TRUE"], ["false", "true"], ["False", "True"]] {
        assert_eq!(parse_xlsx_worksheet_xml(xml, &["False".into()], spelling, &mut 8192, &mut Vec::new()).unwrap(), vec![vec![spelling[1], "True", spelling[0], "False"]]);
    }
}

#[test]
fn xlsx_selection_reuses_sheet_storage_for_repeated_exports() {
    let fs = std::sync::Arc::new(crate::MemoryVfs::new().fuse());
    let mut shell = crate::shell::Shell::new(fs.clone(), Default::default());
    shell.set_limits(crate::budget::ShellLimits { max_input_bytes: 700, ..Default::default() });
    write_operand(fs.as_ref(), &ExecutionBudget::default(), "/input.csv", b"Label\nValue\n", FuseCreateFlag::Write).unwrap();
    write_operand(fs.as_ref(), &ExecutionBudget::default(), "/output.txt", b"saved export", FuseCreateFlag::Write).unwrap();
    let options = "sheet=input.csv ".repeat(8);
    let result = shell.exec(&format!("ssconvert -O '{options}' /input.csv /output.txt")).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(collect_operand(fs.as_ref(), &ExecutionBudget::default(), "/output.txt").unwrap(), b"Label\nValue\n".repeat(8));
}
