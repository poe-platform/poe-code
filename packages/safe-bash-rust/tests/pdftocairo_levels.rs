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
fn cairo_levels_match_poppler_without_replacing_output_on_error() {
    // Recorded Poppler 24.02.0 PS/EPS, other vector, and raster controls.
    let input = include_bytes!("../../safe-bash-command-pdftoppm/src/fixtures/cairo-levels.pdf");
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-pdftoppm/src/fixtures/cairo-levels.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("expected cases")
    };
    for case in cases {
        let Value::Array(args) = case.get("args").unwrap() else {
            panic!("expected arguments")
        };
        let args = args.iter().map(text).collect::<Vec<_>>().join(" ");
        let output = format!("/{}", text(case.get("output").unwrap()));
        let fs = Arc::new(MemoryVfs::new());
        for (path, bytes) in [("/in.pdf", input.as_slice()), (output.as_str(), b"KEEP")] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path.as_bytes(),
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
            .exec(&format!("TMPDIR=/scratch pdftocairo {args}"))
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            Value::Number(result.exit_code as f64),
            *case.get("exitCode").unwrap(),
            "{args}"
        );
        assert_eq!(result.stderr, text(case.get("stderr").unwrap()), "{args}");
        assert_eq!(result.stdout, "", "{args}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
        let bytes = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            output.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        if result.exit_code != 0 {
            assert_eq!(bytes, b"KEEP", "{args}");
        } else {
            assert!(bytes.len() > 4, "{args}");
            if output.ends_with(".ps") || output.ends_with(".eps") {
                assert!(String::from_utf8_lossy(&bytes).contains("%%EOF"), "{args}");
            }
        }
    }
}
