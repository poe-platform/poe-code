use safe_bash_rust::commands::{
    codecs::parse_zip_archive,
    spreadsheet::{Spreadsheet, Value},
};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn html_tables_match_recorded_gnumeric_1_12_61_csv() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ssconvert-html.json")).unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/input.html",
            case["html"].as_str().unwrap().as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec("ssconvert -I Gnumeric_html:html -T Gnumeric_stf:stf_csv input.html output.csv")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}: {result:?}", case["id"]);
        assert_eq!(result.stderr, "", "{}", case["id"]);
        assert!(!result.used_typescript_bridge);
        let output =
            run_fuse_future(read_fuse_file(&*fs, b"/output.csv", &Default::default())).unwrap();
        assert_eq!(
            String::from_utf8(output).unwrap(),
            case["csv"].as_str().unwrap(),
            "{}",
            case["id"]
        );
        // Autodetection uses the same importer; XLSX also exposes nested sheets,
        // sparse cell coordinates, and merges hidden by first-sheet CSV output.
        let result = shell.exec("ssconvert input.html output.xlsx").unwrap();
        assert_eq!(result.exit_code, 0, "{}: {result:?}", case["id"]);
        assert!(!result.used_typescript_bridge);
        let output =
            run_fuse_future(read_fuse_file(&*fs, b"/output.xlsx", &Default::default())).unwrap();
        let book = Spreadsheet::import_xlsx(&output, 1024 * 1024).unwrap();
        let sheets = case["sheets"].as_array().unwrap();
        assert_eq!(book.sheets.len(), sheets.len(), "{}", case["id"]);
        let parts = parse_zip_archive(&output).unwrap();
        for (index, sheet) in sheets.iter().enumerate() {
            assert_eq!(book.sheets[index].name, sheet["name"].as_str().unwrap());
            let cells = sheet["cells"].as_array().unwrap();
            assert_eq!(
                book.sheets[index].cells.len(),
                cells.len(),
                "{}",
                case["id"]
            );
            for cell in cells {
                let row = cell["attributes"]["Row"].as_str().unwrap().parse().unwrap();
                let column = cell["attributes"]["Col"].as_str().unwrap().parse().unwrap();
                let expected = match cell["attributes"]["ValueType"].as_str().unwrap() {
                    "40" => Value::Number(cell["text"].as_str().unwrap().parse().unwrap()),
                    "60" => Value::Text(cell["text"].as_str().unwrap().to_owned()),
                    kind => panic!("unexpected reference cell type {kind}"),
                };
                assert_eq!(
                    book.sheets[index].cells[&(row, column)].value,
                    Some(expected),
                    "{}",
                    case["id"]
                );
                assert_eq!(
                    book.display(index, row, column, 1024 * 1024).unwrap(),
                    cell["text"].as_str().unwrap(),
                    "{}",
                    case["id"]
                );
            }
            let merges = sheet["merges"].as_array().unwrap();
            assert_eq!(book.sheets[index].merges.len(), merges.len());
            let part = parts
                .iter()
                .find(|part| part.name == format!("xl/worksheets/sheet{}.xml", index + 1))
                .unwrap();
            let xml = std::str::from_utf8(&part.content).unwrap();
            for range in merges {
                assert!(
                    xml.contains(&format!("<mergeCell ref=\"{}\"", range.as_str().unwrap())),
                    "{xml}"
                );
            }
        }
    }
}

#[test]
fn html_refusals_preserve_existing_output() {
    use safe_bash_rust::ShellLimits;
    for (html, limits, error) in [
        (
            "<table><tr><td colspan='16385'>wide</td></tr></table>".to_owned(),
            ShellLimits::default(),
            "dimensions",
        ),
        (
            format!("{}x{}", "<div>".repeat(100), "</div>".repeat(100)),
            ShellLimits::default(),
            "depth",
        ),
        (
            "<table><tr><td>value</td></tr></table>".to_owned(),
            ShellLimits {
                max_memory_bytes: 1024,
                ..Default::default()
            },
            "Memory budget",
        ),
        (
            "<table><tr><td colspan='16383'>A</td><td>B</td></tr></table>".to_owned(),
            ShellLimits {
                max_memory_bytes: 128 * 1024,
                ..Default::default()
            },
            "Memory budget",
        ),
        (
            format!("<table>{}</table>", "<tr><td>x</td></tr>".repeat(20)),
            ShellLimits {
                max_loop_iterations: 16,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        for (path, content) in [
            (b"/input.html".as_slice(), html.as_bytes()),
            (b"/output.csv".as_slice(), b"KEEP".as_slice()),
        ] {
            run_fuse_future(write_fuse_file(&*fs, path, content, &Default::default())).unwrap();
        }
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.set_limits(limits);
        match shell.exec("ssconvert -I Gnumeric_html:html input.html output.csv") {
            Ok(result) => {
                assert_ne!(result.exit_code, 0);
                assert!(result.stderr.contains(error), "{result:?}");
                assert!(!result.used_typescript_bridge);
            }
            Err(message) => assert!(message.contains(error), "{message}"),
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/output.csv", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
}

#[test]
fn html_resources_are_inert_and_cancellation_preserves_output() {
    use safe_bash_rust::{CancellationToken, ExecOptions};
    let fs = Arc::new(MemoryVfs::new().fuse());
    let input = b"<table><tr><td><a href='file:///secret'>Link</a><img src='https://example.invalid/pixel'><script>throw Error('executed')</script></td></tr></table>";
    for (path, bytes) in [
        (b"/input.html".as_slice(), input.as_slice()),
        (b"/secret".as_slice(), b"PRIVATE".as_slice()),
        (b"/output.csv".as_slice(), b"KEEP".as_slice()),
    ] {
        run_fuse_future(write_fuse_file(&*fs, path, bytes, &Default::default())).unwrap();
    }
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let token = CancellationToken::new();
    token.cancel();
    assert!(
        shell
            .exec_cancellable(
                "ssconvert -I Gnumeric_html:html input.html output.csv",
                ExecOptions::default(),
                token
            )
            .unwrap_err()
            .contains("cancelled")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(&*fs, b"/output.csv", &Default::default())).unwrap(),
        b"KEEP"
    );
    let result = shell
        .exec("ssconvert -I Gnumeric_html:html input.html output.csv")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        run_fuse_future(read_fuse_file(&*fs, b"/output.csv", &Default::default())).unwrap(),
        b"Link\n"
    );
}
