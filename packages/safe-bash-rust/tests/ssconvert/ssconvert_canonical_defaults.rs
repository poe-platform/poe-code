use safe_bash_rust::commands::codecs::parse_zip_archive;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn canonical_gnumeric_defaults_export_without_expanding_blank_cells() {
    // Recorded Gnumeric 1.12.61 workbook, five values and partitioned defaults.
    let input = include_bytes!("../fixtures/ssconvert-canonical-defaults.gnumeric");
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.gnumeric",
        input,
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
    let result = shell
        .exec("ssconvert -I Gnumeric_XmlIO:sax -T Gnumeric_Excel:xlsx /input.gnumeric /output.xlsx")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!((result.stdout.as_str(), result.stderr.as_str()), ("", ""));
    assert!(!result.used_typescript_bridge);
    let output = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/output.xlsx",
        &Default::default(),
    ))
    .unwrap();
    assert!(output.len() < 16_384, "{} bytes", output.len());
    let entries = parse_zip_archive(&output).unwrap();
    let sheet = entries
        .iter()
        .find(|e| e.name == "xl/worksheets/sheet1.xml")
        .unwrap();
    let xml = std::str::from_utf8(&sheet.content).unwrap();
    assert_eq!(xml.matches("<c ").count(), 5, "{xml}");
    assert!(xml.contains("<v>12.5</v>"));
    assert!(xml.contains("<v>-12.5</v>"));
    assert!(xml.contains("<v>0</v>"));
    assert!(xml.contains("<t>item</t>"));
    assert!(xml.contains("<v>7</v>"));
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/input.gnumeric",
            &Default::default()
        ))
        .unwrap(),
        input
    );
}
