use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn zip_strict_missing_input_returns_status_18_without_publishing_or_moving() {
    for flags in ["-q -X -MM", "-qXMM", "-q -X --must-match", "-qmMM"] {
        for existing in [false, true] {
            let fs = MemoryVfs::new();
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            assert_eq!(
                shell.exec("printf 'hello\\n' > a.txt").unwrap().exit_code,
                0
            );
            let original = if existing {
                assert_eq!(shell.exec("zip -q out.zip a.txt").unwrap().exit_code, 0);
                Some(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.zip", &Default::default()))
                        .unwrap(),
                )
            } else {
                None
            };
            let files = shell.exec("ls").unwrap().stdout;
            let result = shell
                .exec(&format!("zip {flags} out.zip a.txt missing"))
                .unwrap();
            // Recorded Info-ZIP Zip 3.0 diagnostic; no reference executable is needed.
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (
                    18,
                    "zip I/O error: No such file or directory\nzip error: File not found or no read permission (missing)\n",
                    ""
                ),
                "flags={flags}, existing={existing}"
            );
            assert!(!result.used_typescript_bridge);
            let archive =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.zip", &Default::default()));
            if let Some(original) = original {
                assert_eq!(archive.unwrap(), original);
            } else {
                assert!(archive.unwrap_err().starts_with("ENOENT:"));
            }
            assert_eq!(shell.exec("cat a.txt").unwrap().stdout, "hello\n");
            assert_eq!(shell.exec("ls").unwrap().stdout, files);
        }
    }
}

#[test]
fn zip_strict_mode_accepts_present_inputs_and_default_mode_skips_missing_inputs() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("printf hello > a.txt").unwrap().exit_code, 0);
    for command in ["zip -q -MM out.zip a.txt", "zip -q out.zip a.txt missing"] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            shell.exec("unzip -p out.zip a.txt").unwrap().stdout,
            "hello"
        );
        assert_eq!(shell.exec("rm out.zip").unwrap().exit_code, 0);
    }
}

#[test]
fn zip_strict_missing_diagnostics_keep_archive_stdout_empty() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let diagnostic = concat!(
        "\tzip warning: name not matched: missing\n",
        "zip I/O error: No such file or directory\n",
        "zip error: File not found or no read permission (missing)\n"
    );
    let files = shell.exec("ls").unwrap().stdout;
    for (archive, stdout, stderr) in [("out.zip", diagnostic, ""), ("-", "", diagnostic)] {
        let result = shell.exec(&format!("zip -MM {archive} missing")).unwrap();
        assert_eq!(result.exit_code, 18);
        assert_eq!(result.stdout, stdout);
        assert_eq!(result.stderr, stderr);
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("ls").unwrap().stdout, files);
    }
}
