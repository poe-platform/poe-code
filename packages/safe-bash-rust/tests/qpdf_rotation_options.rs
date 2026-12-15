use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn text(value: &Value) -> String {
    let Value::String(value) = value else {
        panic!("expected string")
    };
    String::from_utf16(value).unwrap()
}

#[test]
fn rotation_options_match_qpdf_range_key_collection() {
    // QPDF 12.4.3 recorded results plus range-key identity controls from its parser.
    // Page 2 inherits its initial 90-degree rotation.
    let input = include_bytes!("../../safe-bash-command-qpdf/src/fixtures/rotation-options.pdf");
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-qpdf/src/fixtures/rotation-options.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("expected cases")
    };
    let mut failures = Vec::new();
    for case in cases {
        let name = text(case.get("name").unwrap());
        let Value::Array(args) = case.get("args").unwrap() else {
            panic!("expected args")
        };
        let flags = args.iter().map(text).collect::<Vec<_>>().join(" ");
        let expected = case.get("rotations").unwrap();
        let fs = Arc::new(MemoryVfs::new());
        for (path, bytes) in [
            (b"/in.pdf".as_slice(), input.as_slice()),
            (b"/out.pdf", b"KEEP"),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        run_fuse_future(mkdir_fuse_path(
            &fs.fuse(),
            b"/scratch",
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!("TMPDIR=/scratch qpdf in.pdf {flags} out.pdf"))
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.stdout, "");
        if let Value::Array(expected) = expected {
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{name}"
            );
            let report = shell
                .exec("qpdf out.pdf --json --json-key=pages --json-key=qpdf")
                .unwrap();
            assert_eq!(report.exit_code, 0, "{}", report.stderr);
            let report = json::parse(report.stdout.as_bytes(), Default::default()).unwrap();
            let Value::Array(pages) = report.get("pages").unwrap() else {
                panic!("expected pages")
            };
            let Value::Array(qpdf) = report.get("qpdf").unwrap() else {
                panic!("expected objects")
            };
            let actual: Vec<_> = pages
                .iter()
                .map(|page| {
                    let mut reference = page.get("object").unwrap();
                    loop {
                        let object = qpdf[1]
                            .get(&format!("obj:{}", text(reference)))
                            .unwrap()
                            .get("value")
                            .unwrap();
                        if let Some(rotation) = object.get("/Rotate") {
                            break rotation.clone();
                        }
                        let Some(parent) = object.get("/Parent") else {
                            break Value::Number(0.);
                        };
                        reference = parent;
                    }
                })
                .collect();
            if &actual != expected {
                failures.push(format!("{name}: {actual:?} != {expected:?}"));
            }
        } else {
            assert_eq!(result.exit_code, 2, "{name}");
            assert!(result.stderr.contains("angle must be a multiple of 90"));
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                    .unwrap(),
                b"KEEP"
            );
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
        assert!(
            read_fuse_directory(&fs.fuse(), b"/scratch", &Default::default())
                .unwrap()
                .is_empty()
        );
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
