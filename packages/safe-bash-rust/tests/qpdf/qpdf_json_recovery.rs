use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::commands::archive::base64_decode;
use safe_bash_rust::vfs::{fuse_runtime::*, stream_string_to_bytes};
use safe_bash_rust::Shell;

fn text(value: &Value) -> String {
    let Value::String(value) = value else { panic!("expected string") };
    String::from_utf16(value).unwrap()
}

fn sorted(value: &mut Value) {
    match value {
        Value::Object(fields) => {
            fields.sort_by(|a, b| a.0.cmp(&b.0));
            for (_, value) in fields { sorted(value); }
        }
        Value::Array(values) => { for value in values { sorted(value); } }
        _ => {}
    }
}

fn compare(actual: &Value, expected: &Value, path: &str) {
    match (actual, expected) {
        (Value::Object(a), Value::Object(b)) => {
            assert_eq!(a.iter().map(|v| &v.0).collect::<Vec<_>>(), b.iter().map(|v| &v.0).collect::<Vec<_>>(), "{path}: keys");
            for ((key, a), (_, b)) in a.iter().zip(b) { compare(a, b, &format!("{path}/{}", String::from_utf16_lossy(key))); }
        }
        (Value::Array(a), Value::Array(b)) => {
            assert_eq!(a.len(), b.len(), "{path}: length");
            for (i, (a, b)) in a.iter().zip(b).enumerate() { compare(a, b, &format!("{path}/{i}")); }
        }
        _ => assert_eq!(actual, expected, "{path}"),
    }
}

fn verify(fixture: &[u8]) {
    let fixture = json::parse(fixture, Default::default()).unwrap();
    let Value::Object(cases) = fixture.get("cases").unwrap() else { panic!() };
    for (name, case) in cases {
        let (mut shell, fs) = Shell::with_memory_fs();
        shell.exec("cd /").unwrap();
        let bytes = base64_decode(&text(case.get("pdf").unwrap())).unwrap();
        run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.pdf", &bytes, &Default::default())).unwrap();
        let Value::Object(reports) = case.get("reports").unwrap() else { panic!() };
        for (flags, report) in reports {
            let flags = String::from_utf16(flags).unwrap();
            let label = format!("{}: {flags}", String::from_utf16(name).unwrap());
            let actual = shell.exec(&format!("qpdf in.pdf {flags}")).unwrap();
            let Value::Number(status) = report.get("status").unwrap() else { panic!() };
            assert_eq!((actual.exit_code, actual.stderr), (*status as i32, text(report.get("stderr").unwrap())), "{label}");
            let expected = base64_decode(&text(report.get("stdout").unwrap())).unwrap();
            if !flags.split_whitespace().any(|flag| flag == "--json" || flag.starts_with("--json=")) {
                assert_eq!(stream_string_to_bytes(&actual.stdout), expected, "{label}");
                continue;
            }
            let mut actual = json::parse(&stream_string_to_bytes(&actual.stdout), Default::default()).unwrap();
            let mut expected = json::parse(&expected, Default::default()).unwrap();
            sorted(&mut actual);
            sorted(&mut expected);
            compare(&actual, &expected, &label);
        }
        assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(), bytes);
    }
}

#[test]
fn repaired_attachment_name_trees_match_native_json() {
    verify(include_bytes!("../fixtures/repaired-name-trees.json"));
}

#[test]
fn attachment_warnings_match_native_json() {
    verify(include_bytes!("../fixtures/attachment-json.json"));
}

#[test]
fn recovered_objects_match_native_json() {
    verify(include_bytes!("../fixtures/recovered-json.json"));
}

#[test]
fn missing_rows_are_omitted_after_reconstructing_the_object_index() {
    verify(include_bytes!("../fixtures/json-null-references.json"));
}

#[test]
fn attachment_stream_keys_preserve_pdf_name_bytes() {
    let fixture = json::parse(include_bytes!("../fixtures/attachment-json.json"), Default::default()).unwrap();
    let case = fixture.get("cases").unwrap().get("custom-stream").unwrap();
    let original = base64_decode(&text(case.get("pdf").unwrap())).unwrap();
    let at = original.windows(7).position(|bytes| bytes == b"/Custom").unwrap() + 1;
    for (key, name, preferred) in [(b"\xfffffff".as_slice(), b"/\xfffffff".as_slice(), "null"), (b"Cu#20m", b"/Cu m", "null"), (b"#55#46", b"/UF", "6 0 R")] {
        let mut input = original.clone();
        input[at..at+6].copy_from_slice(key);
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(&fs.fuse(), b"/in", &input, &Default::default())).unwrap();
        let result = shell.exec("qpdf /in --json --json-key=attachments").unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        let output = stream_string_to_bytes(&result.stdout);
        assert!(output.windows(name.len()).any(|bytes| bytes == name));
        assert!(result.stdout.contains(&format!("\"preferredcontents\": \"{preferred}\"")));
    }
}

#[test]
fn incomplete_flate_json_retains_usable_decoded_output() {
    let fixture = json::parse(include_bytes!("../fixtures/qpdf-filter-inspection.json"), Default::default()).unwrap();
    let bytes = base64_decode(&text(fixture.get("documents").unwrap().get("edge").unwrap())).unwrap();
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/edge.pdf", &bytes, &Default::default())).unwrap();
    let result = shell.exec("cd /; qpdf edge.pdf --json --json-key=qpdf --json-object=4 --json-stream-data=inline").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (3, "WARNING: edge.pdf (offset 247): input stream is complete but output may still be valid\nqpdf: operation succeeded with warnings\n"));
    let report = json::parse(&stream_string_to_bytes(&result.stdout), Default::default()).unwrap();
    let Value::Array(qpdf) = report.get("qpdf").unwrap() else { panic!() };
    let stream = qpdf[1].get("obj:4 0 R").unwrap().get("stream").unwrap();
    assert_eq!(text(stream.get("data").unwrap()), "");
    assert_eq!(stream.get("dict"), Some(&Value::Object(vec![])));
}

#[test]
fn recovered_inspection_records_match_native_qpdf() {
    let mut failures = Vec::new();
    for data in [include_bytes!("../fixtures/recovery-object-bodies.json").as_slice(), include_bytes!("../fixtures/catalog-direct-pages.json").as_slice()] {
        let fixture = json::parse(data, Default::default()).unwrap();
        let Value::Object(cases) = fixture.get("cases").unwrap() else { panic!() };
        for (name, case) in cases {
            let name = String::from_utf16(name).unwrap();
            let (mut shell, fs) = Shell::with_memory_fs();
            shell.exec("cd /").unwrap();
            let input = base64_decode(&text(case.get("pdf").unwrap())).unwrap();
            run_fuse_future(write_fuse_file(&fs.fuse(), format!("/{name}").as_bytes(), &input, &Default::default())).unwrap();
            let Value::Object(reports) = case.get("reports").unwrap() else { panic!() };
            for (flags, expected) in reports {
                let flags = String::from_utf16(flags).unwrap();
                let command = format!("qpdf {name} {flags}");
                let actual = shell.exec(&command).unwrap();
                let Value::Number(status) = expected.get("status").unwrap() else { panic!() };
                if actual.exit_code != *status as i32 || actual.stderr != text(expected.get("stderr").unwrap()) {
                    failures.push(format!("{command}: status {} stderr {:?}", actual.exit_code, actual.stderr));
                }
                let wanted = base64_decode(&text(expected.get("stdout").unwrap())).unwrap();
                if wanted.starts_with(b"%PDF-") { continue; }
                let got = stream_string_to_bytes(&actual.stdout);
                if flags.starts_with("--json") && *status != 2. {
                    let mut got = json::parse(&got, Default::default()).unwrap();
                    let mut wanted = json::parse(&wanted, Default::default()).unwrap();
                    sorted(&mut got); sorted(&mut wanted);
                    if got != wanted { failures.push(format!("{command}: JSON differs")); }
                } else if got != wanted {
                    failures.push(format!("{command}: stdout {:?}, expected {:?}", String::from_utf8_lossy(&got), String::from_utf8_lossy(&wanted)));
                }
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
