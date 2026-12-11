use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::commands::archive::base64_decode;
use safe_bash_rust::vfs::{fuse_runtime::*, stream_string_to_bytes};
use safe_bash_rust::Shell;

fn text(value: &Value) -> String {
    let Value::String(value) = value else { panic!("expected string") };
    String::from_utf16(value).unwrap()
}

#[test]
fn stream_filters_and_partial_predictor_rows_match_native_qpdf() {
    let fixture = json::parse(include_bytes!("fixtures/qpdf-filter-inspection.json"), Default::default()).unwrap();
    for name in ["filters", "predict", "edge"] {
        let (mut shell, fs) = Shell::with_memory_fs();
        shell.exec("cd /").unwrap();
        let bytes = base64_decode(&text(fixture.get("documents").unwrap().get(name).unwrap())).unwrap();
        let path = format!("/{name}.pdf");
        run_fuse_future(write_fuse_file(&fs.fuse(), path.as_bytes(), &bytes, &Default::default())).unwrap();
        let Value::Object(reports) = fixture.get(name).unwrap() else { panic!() };
        for (flags, report) in reports {
            let command = format!("qpdf {name}.pdf {}", String::from_utf16(flags).unwrap());
            let actual = shell.exec(&command).unwrap();
            let Value::Number(status) = report.get("status").unwrap() else { panic!() };
            assert_eq!((actual.exit_code, actual.stderr), (*status as i32, text(report.get("stderr").unwrap())), "{command}");
            assert_eq!(stream_string_to_bytes(&actual.stdout), base64_decode(&text(report.get("stdout").unwrap())).unwrap(), "{command}");
        }
        assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), path.as_bytes(), &Default::default())).unwrap(), bytes);
    }
}

#[test]
fn empty_page_inspection_has_no_output() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("qpdf --empty --show-pages").unwrap();
    assert_eq!((result.exit_code, result.stdout, result.stderr), (0, String::new(), String::new()));
}

#[test]
fn inline_page_rewrites_report_native_repair_warnings() {
    let fixture = json::parse(include_bytes!("fixtures/qpdf-inspection-corrections.json"), Default::default()).unwrap();
    for name in ["inline", "objects"] {
    let case = fixture.get("cases").unwrap().get(name).unwrap();
    let (mut shell, fs) = Shell::with_memory_fs();
    shell.exec("cd /").unwrap();
    let Value::Object(files) = case.get("files").unwrap() else { panic!() };
    for (name, bytes) in files {
        let path = format!("/{}", String::from_utf16(name).unwrap());
        run_fuse_future(write_fuse_file(&fs.fuse(), path.as_bytes(), &base64_decode(&text(bytes)).unwrap(), &Default::default())).unwrap();
    }
    let Value::Object(reports) = case.get("reports").unwrap() else { panic!() };
    for (flags, report) in reports {
        let flags = String::from_utf16(flags).unwrap();
        if name == "objects" && flags != "in.pdf --show-object=10" { continue; }
        let command = format!("qpdf {flags}");
        let result = shell.exec(&command).unwrap();
        let Value::Number(status) = report.get("status").unwrap() else { panic!() };
        assert_eq!((result.exit_code, result.stderr), (*status as i32, text(report.get("stderr").unwrap())), "{command}");
        if name == "objects" { assert_eq!(stream_string_to_bytes(&result.stdout), base64_decode(&text(report.get("stdout").unwrap())).unwrap()); }
    }
    }
}

#[test]
fn object_inspection_preserves_stray_hashes_and_escapes_name_bytes() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let input = b"%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n3 0 obj [/a#zz /a#23zz /a#232fb /a#ffb] endobj\ntrailer << /Root 1 0 R /Size 4 >>\n%%EOF\n";
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/in", input, &Default::default())).unwrap();
    let result = shell.exec("qpdf /in --show-object=3").unwrap();
    assert_eq!(result.stdout, "[ /a#zz /a#23zz /a#232fb /a#ffb ]\n");
}
