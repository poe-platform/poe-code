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
