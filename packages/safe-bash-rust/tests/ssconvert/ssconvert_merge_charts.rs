use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const LIMIT: usize = 64 * 1024 * 1024;
const EAST: &[u8] = include_bytes!("../fixtures/ssconvert-charts/east.xlsx");
const WEST: &[u8] = include_bytes!("../fixtures/ssconvert-charts/west.xlsx");

#[test]
fn merge_keeps_both_regional_charts_and_their_sources() {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/east.xlsx",
        EAST,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/west.xlsx",
        WEST,
        &Default::default(),
    ))
    .unwrap();
    let mut unquoted = parse_zip_archive(EAST).unwrap();
    for entry in &mut unquoted {
        if entry.name.starts_with("xl/charts/") && entry.name.ends_with(".xml") {
            entry.content = String::from_utf8(entry.content.clone())
                .unwrap()
                .replace("'East'!", "East!")
                .into_bytes();
        }
    }
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/unquoted.xlsx",
        &serialize_zip_archive(&unquoted),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (inputs, names) in [
        ("/east.xlsx /west.xlsx", ["East", "West"]),
        ("/west.xlsx /west.xlsx", ["West", "West(2)"]),
        ("/east.xlsx /unquoted.xlsx", ["East", "East(2)"]),
    ] {
        let result = shell
            .exec(&format!("ssconvert --merge-to=/regional.xlsx {inputs}"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let bytes = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/regional.xlsx",
            &Default::default(),
        ))
        .unwrap();
        let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        assert_eq!(
            book.options.drawings.len(),
            2,
            "both sheets must retain their chart"
        );
        let entries = parse_zip_archive(&bytes).unwrap();
        for (sheet, name) in names.iter().enumerate() {
            assert_eq!(&book.sheets[sheet].name, name);
            let chart = book.options.drawings[&sheet]
                .charts
                .values()
                .next()
                .unwrap();
            assert!(chart.contains(if name.starts_with("East") {
                "EAST SALES"
            } else {
                "WEST SALES"
            }));
            assert!(chart.contains(&format!("{name}'!$B$2:$B$3")), "{chart}");
            let expected = if name.starts_with("East") {
                ["40", "60"]
            } else {
                ["650", "950"]
            };
            for (row, value) in expected.iter().enumerate() {
                assert_eq!(book.display(sheet, row + 1, 1, LIMIT).unwrap(), *value);
            }
            for path in [
                format!("xl/charts/chart{}.xml", sheet + 1),
                format!("xl/drawings/drawing{}.xml", sheet + 1),
            ] {
                assert!(entries.iter().any(|entry| entry.name == path), "{path}");
            }
        }
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/east.xlsx",
            &Default::default()
        ))
        .unwrap(),
        EAST
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/west.xlsx",
            &Default::default()
        ))
        .unwrap(),
        WEST
    );
}
