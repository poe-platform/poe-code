use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn form_default_justification_preserves_field_overrides() {
    let default = include_str!("../../pdf-ast/src/fixtures/form-default-justification/default.pdf");
    let local = include_str!("../../pdf-ast/src/fixtures/form-default-justification/local.pdf");
    let absent = default.replace("/Q 2", "    ");
    let data = include_bytes!("../../pdf-ast/src/fixtures/form-default-justification/data.fdf");
    for (input, x) in [
        (default, "117.98"),
        (local, "117.98"),
        (absent.as_str(), "2"),
    ] {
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
        for (path, bytes) in [
            (b"/in".as_slice(), input.as_bytes()),
            (b"/data", data.as_slice()),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        for (command, path) in [
            (
                "pdftk /in fill_form /data output /out uncompress",
                b"/out".as_slice(),
            ),
            (
                "qpdf /out --generate-appearances --stream-data=uncompress /regenerated",
                b"/regenerated",
            ),
        ] {
            let result = shell.exec(command).unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{result:?}"
            );
            let bytes =
                run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap();
            let output = String::from_utf8_lossy(&bytes);
            for (value, expected_x) in [("RIGHT VALUE", x), ("LEFT CONTROL", "2")] {
                let appearance = output
                    .split("stream\n")
                    .find(|s| s.contains(&format!("({value}) Tj")))
                    .unwrap();
                let tokens: Vec<_> = appearance.split_whitespace().collect();
                let td = tokens.iter().position(|t| *t == "Td").unwrap();
                assert_eq!(tokens[td - 2], expected_x, "{appearance}");
                assert!(output.contains(&format!("/V ({value})")));
            }
            assert_eq!(output.matches("/DV (OLD)").count(), 2);
            assert!(output.contains("/Q 0"));
            assert!(output.contains("(DEFAULT ALIGNMENT) Tj"));
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
            input.as_bytes()
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/data", &Default::default())).unwrap(),
            data
        );
    }
}
