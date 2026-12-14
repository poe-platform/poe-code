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
    let fixture = json::parse(include_bytes!("../fixtures/qpdf-filter-inspection.json"), Default::default()).unwrap();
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
    let fixture = json::parse(include_bytes!("../fixtures/qpdf-inspection-corrections.json"), Default::default()).unwrap();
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
    let input = b"%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n3 0 obj [/a#zz /a#23zz /a#232fb /a#ffb] endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000110 00000 n \ntrailer << /Root 1 0 R /Size 4 >>\nstartxref\n157\n%%EOF\n";
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/in", input, &Default::default())).unwrap();
    for (flags, status, quiet) in [
        ("", 3, false),
        ("--warning-exit-0", 0, false),
        ("--no-warn", 3, true),
        ("--no-warn --warning-exit-0", 0, true),
    ] {
        let result = shell.exec(&format!("qpdf /in --show-object=3 {flags}")).unwrap();
        assert_eq!(result.exit_code, status, "{flags}");
        assert_eq!(result.stdout, "[ /a#zz /a#23zz /a#232fb /a#ffb ]\n", "{flags}");
        assert_eq!(
            result.stderr,
            if quiet { "" } else {
                "WARNING: /in (object 3 0, offset 119): name with stray # will not work with PDF >= 1.2\nqpdf: operation succeeded with warnings\n"
            },
            "{flags}"
        );
    }
}

#[test]
fn object_inspection_warns_for_nested_names_in_source_order() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let input = b"%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj\n4 0 obj\n<< /first# /value# /second# [/nested# /valid#23] /literal (/#not-a-name) >>\nendobj\nxref\n0 5\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n0000000186 00000 n \ntrailer << /Size 5 /Root 1 0 R >>\nstartxref\n277\n%%EOF\n";
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/in", input, &Default::default())).unwrap();
    let result = shell.exec("qpdf /in --show-object=4").unwrap();
    assert_eq!(result.exit_code, 3);
    assert_eq!(result.stdout, "<< /first# /value# /literal (/#not-a-name) /second# [ /nested# /valid#23 ] >>\n");
    let mut expected = String::new();
    for name in [b"/first#".as_slice(), b"/value#", b"/second#", b"/nested#"] {
        let offset = input.windows(name.len()).position(|bytes| bytes == name).unwrap();
        expected.push_str(&format!("WARNING: /in (object 4 0, offset {offset}): name with stray # will not work with PDF >= 1.2\n"));
    }
    expected.push_str("qpdf: operation succeeded with warnings\n");
    assert_eq!(result.stderr, expected);
}
