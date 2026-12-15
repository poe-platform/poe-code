use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn terminal_widget_links_are_checked_before_filling() {
    let fixtures = json::parse(
        include_bytes!("../../safe-bash-command-pdftk/src/fixtures/terminal-widgets.json"),
        Default::default(),
    )
    .unwrap();
    let bytes = |name: &str| {
        let Value::String(text) = fixtures.get(name).unwrap() else {
            panic!("fixture string")
        };
        text.iter()
            .map(|c| u8::try_from(*c).unwrap())
            .collect::<Vec<_>>()
    };
    for mode in ["empty", "linked"] {
        let fs = Arc::new(MemoryVfs::new());
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.set_limits(ShellLimits {
            max_memory_bytes: 64 * 1024 * 1024,
            max_output_bytes: 8 * 1024 * 1024,
            ..Default::default()
        });
        let input = bytes(mode);
        let data = bytes("data");
        for (path, data) in [
            (b"/in".as_slice(), input.as_slice()),
            (b"/data", data.as_slice()),
            (b"/out", b"KEEP"),
        ] {
            run_fuse_future(write_fuse_file(&fs.fuse(), path, data, &Default::default())).unwrap();
        }
        let result = shell.exec("pdftk /in fill_form /data output /out").unwrap();
        if mode == "empty" {
            assert_ne!(result.exit_code, 0, "{result:?}");
            assert!(result.stderr.contains("invalid PDF form"), "{result:?}");
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
                b"KEEP"
            );
        } else {
            assert_eq!(result.exit_code, 0, "{result:?}");
            for (object, expected) in [
                (8, "/V (NEW)"),
                (8, "/Kids [ 10 0 R ]"),
                (10, "/Parent 8 0 R"),
                (4, "/Annots [ 10 0 R ]"),
                (11, "/NeedAppearances false"),
            ] {
                let inspected = shell
                    .exec(&format!("qpdf /out --show-object={object}"))
                    .unwrap();
                assert_eq!(inspected.exit_code, 0, "{inspected:?}");
                assert!(inspected.stdout.contains(expected), "{inspected:?}");
            }
            let uncompressed = shell
                .exec("qpdf /out --qdf --stream-data=uncompress /plain")
                .unwrap();
            assert_eq!(uncompressed.exit_code, 0, "{uncompressed:?}");
            let output =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/plain", &Default::default()))
                    .unwrap();
            assert!(output.windows(5).any(|w| w == b"(NEW)"));
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
            input
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/data", &Default::default())).unwrap(),
            data
        );
    }
}
