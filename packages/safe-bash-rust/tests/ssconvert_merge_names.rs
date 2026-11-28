use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};
use safe_bash_rust::{BackendMode, MemoryVfs, SafeBashFs, Shell, ShellOptions};
use std::sync::Arc;

const LIMIT: usize = 64 * 1024 * 1024;
const COVER: &[u8] = include_bytes!("fixtures/ssconvert-names/cover.xlsx");
const CONTRACT: &[u8] = include_bytes!("fixtures/ssconvert-names/contract.xlsx");

fn replace_xml(bytes: &[u8], replacements: &[(&str, &str)]) -> Vec<u8> {
    let mut entries = parse_zip_archive(bytes).unwrap();
    for entry in &mut entries {
        if entry.name.ends_with(".xml") {
            let mut xml = String::from_utf8(entry.content.clone()).unwrap();
            for (from, to) in replacements {
                xml = xml.replace(from, to);
            }
            entry.content = xml.into_bytes();
        }
    }
    serialize_zip_archive(&entries)
}

fn shell(first: &[u8], second: &[u8]) -> (Arc<MemoryVfs>, Shell) {
    let fs = Arc::new(MemoryVfs::new());
    fs.write_file("/first.xlsx", first).unwrap();
    fs.write_file("/second.xlsx", second).unwrap();
    let shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (fs, shell)
}

#[test]
fn merged_contract_keeps_its_name_and_recalculates_after_saving() {
    let (fs, mut shell) = shell(COVER, CONTRACT);
    let result = shell
        .exec("ssconvert --merge-to=/merged.xlsx /first.xlsx /second.xlsx")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let mut book = Spreadsheet::import_xlsx(&fs.read_file("/merged.xlsx").unwrap(), LIMIT).unwrap();
    let name = book
        .options
        .names
        .iter()
        .find(|n| n.name == "ContractAmount")
        .expect("merged contract name");
    assert_eq!(name.sheet, None);
    assert_eq!(book.display(2, 0, 1, LIMIT).unwrap(), "80");
    assert_eq!(fs.read_file("/first.xlsx").unwrap(), COVER);
    assert_eq!(fs.read_file("/second.xlsx").unwrap(), CONTRACT);
    book.edit(&[(1, 0, 0, "41")], LIMIT).unwrap();
    assert_eq!(book.display(2, 0, 1, LIMIT).unwrap(), "82");
}

#[test]
fn merge_keeps_local_scopes_and_renames_references_with_the_sheet() {
    let first = replace_xml(
        CONTRACT,
        &[(
            "name=\"ContractAmount\"",
            "name=\"ContractAmount\" localSheetId=\"1\"",
        )],
    );
    let second = replace_xml(&first, &[(">40<", ">50<")]);
    let (fs, mut shell) = shell(&first, &second);
    let result = shell
        .exec("ssconvert --merge-to=/merged.xlsx /first.xlsx /second.xlsx")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let mut book = Spreadsheet::import_xlsx(&fs.read_file("/merged.xlsx").unwrap(), LIMIT).unwrap();
    assert_eq!(
        book.options
            .names
            .iter()
            .filter(|n| n.name == "ContractAmount")
            .map(|n| n.sheet)
            .collect::<Vec<_>>(),
        [Some(1), Some(3)]
    );
    book.edit(&[(0, 0, 0, "41"), (2, 0, 0, "51")], LIMIT)
        .unwrap();
    assert_eq!(book.display(1, 0, 1, LIMIT).unwrap(), "82");
    assert_eq!(book.display(3, 0, 1, LIMIT).unwrap(), "102");
}

#[test]
fn duplicate_workbook_names_reject_merge_without_changing_files() {
    let (fs, mut shell) = shell(CONTRACT, CONTRACT);
    fs.write_file("/merged.xlsx", b"existing output").unwrap();
    let before = fs.export_entries().unwrap();
    let result = shell
        .exec("ssconvert --merge-to=/merged.xlsx /first.xlsx /second.xlsx")
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "");
    assert_eq!(
        result.stderr,
        "Adding sheets from file:///first.xlsx\nAdding sheets from file:///second.xlsx\nName conflict during merge: 'ContractAmount' appears twice at workbook scope.\n"
    );
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn merge_rewrites_global_definitions_but_preserves_string_literals() {
    let second = replace_xml(
        CONTRACT,
        &[
            ("ContractAmount", "OtherAmount"),
            (
                "Invoices!$A$1</ns0:definedName>",
                "Invoices!$A$1+IF(&quot;Invoices&quot;=&quot;Invoices&quot;,10,0)</ns0:definedName>",
            ),
        ],
    );
    let (fs, mut shell) = shell(CONTRACT, &second);
    let result = shell
        .exec("ssconvert --merge-to=/merged.xlsx /first.xlsx /second.xlsx")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let mut book = Spreadsheet::import_xlsx(&fs.read_file("/merged.xlsx").unwrap(), LIMIT).unwrap();
    book.edit(&[(0, 0, 0, "41"), (2, 0, 0, "51")], LIMIT)
        .unwrap();
    assert_eq!(book.display(1, 0, 1, LIMIT).unwrap(), "82");
    assert_eq!(book.display(3, 0, 1, LIMIT).unwrap(), "122");
    let name = book
        .options
        .names
        .iter()
        .find(|n| n.name == "OtherAmount")
        .unwrap();
    assert!(name.expression.contains("\"Invoices\""));
}

#[test]
fn local_name_does_not_collide_with_a_workbook_name() {
    let second = replace_xml(
        CONTRACT,
        &[(
            "name=\"ContractAmount\"",
            "name=\"ContractAmount\" localSheetId=\"1\"",
        )],
    );
    let (fs, mut shell) = shell(CONTRACT, &second);
    let result = shell
        .exec("ssconvert --merge-to=/merged.xlsx /first.xlsx /second.xlsx")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let mut book = Spreadsheet::import_xlsx(&fs.read_file("/merged.xlsx").unwrap(), LIMIT).unwrap();
    book.edit(&[(0, 0, 0, "41"), (2, 0, 0, "51")], LIMIT)
        .unwrap();
    assert_eq!(book.display(1, 0, 1, LIMIT).unwrap(), "82");
    assert_eq!(book.display(3, 0, 1, LIMIT).unwrap(), "102");
}

#[test]
fn workbook_name_collisions_are_case_sensitive_like_gnumeric() {
    let second = replace_xml(
        CONTRACT,
        &[("ContractAmount", "contractamount"), (">40<", ">50<")],
    );
    let (fs, mut shell) = shell(CONTRACT, &second);
    let result = shell
        .exec("ssconvert --merge-to=/merged.xlsx /first.xlsx /second.xlsx")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let entries = parse_zip_archive(&fs.read_file("/merged.xlsx").unwrap()).unwrap();
    let workbook = entries
        .iter()
        .find(|e| e.name == "xl/workbook.xml")
        .unwrap();
    let xml = std::str::from_utf8(&workbook.content).unwrap();
    assert!(xml.contains("name=\"ContractAmount\""));
    assert!(xml.contains("name=\"contractamount\""));
    let result = shell
        .exec("ssconvert --recalc -S /merged.xlsx /sheet-%n.csv")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(fs.read_file("/sheet-1.csv").unwrap(), b"Net,80\n");
    assert_eq!(fs.read_file("/sheet-3.csv").unwrap(), b"Net,100\n");
}

#[test]
fn merge_remaps_imported_name_metadata_with_its_definition() {
    let second = replace_xml(
        CONTRACT,
        &[
            ("ContractAmount", "OtherAmount"),
            (
                "name=\"OtherAmount\"",
                "name=\"OtherAmount\" xmlns:ssc=\"urn:poe-code:ssconvert:formulas:1\" ssc:array-string-literals=\"1\" ssc:openformula=\"of:=[$'Invoices'.$A$1]\" ssc:openformula-origin=\"[&quot;Invoices&quot;,0,0]\"",
            ),
            (">40<", ">50<"),
        ],
    );
    let (fs, mut shell) = shell(CONTRACT, &second);
    let original = shell
        .exec("ssconvert --recalc -S /second.xlsx /before-%n.csv")
        .unwrap();
    assert_eq!(original.exit_code, 0, "{}", original.stderr);
    assert_eq!(fs.read_file("/before-1.csv").unwrap(), b"Net,100\n");
    let result = shell
        .exec("ssconvert --merge-to=/merged.xlsx /first.xlsx /second.xlsx")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let entries = parse_zip_archive(&fs.read_file("/merged.xlsx").unwrap()).unwrap();
    let workbook = entries
        .iter()
        .find(|e| e.name == "xl/workbook.xml")
        .unwrap();
    let xml = std::str::from_utf8(&workbook.content).unwrap();
    let name = xml
        .split("<definedName name=\"OtherAmount\"")
        .nth(1)
        .unwrap()
        .split("</definedName>")
        .next()
        .unwrap();
    assert!(name.contains("ssc:array-string-literals=\"1\""), "{name}");
    assert!(
        name.contains("ssc:openformula=\"of:=[$'Invoices(2)'.$A$1]\""),
        "{name}"
    );
    assert!(
        name.contains("ssc:openformula-origin=\"[&quot;Invoices(2)&quot;,0,0]\""),
        "{name}"
    );
    let result = shell
        .exec("ssconvert --recalc -S /merged.xlsx /sheet-%n.csv")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(fs.read_file("/sheet-3.csv").unwrap(), b"Net,100\n");
}
