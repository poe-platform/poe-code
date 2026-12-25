use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn local_info_matches_recorded_output_and_neighboring_controls() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell.exec("mkdir -p r/empty; printf a > r/a.txt; printf b > r/b.js; printf 'a.txt\\n\\tnote\\n' > r/.info").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    // Outputs recorded with tree 2.2.1, LC_ALL=C, TZ=UTC0.
    for (args, expected) in [
        (
            "--info r",
            "r\n|-- a.txt\n|    [ note\n|-- b.js\n`-- empty\n\n2 directories, 2 files\n",
        ),
        (
            "r",
            "r\n|-- a.txt\n|-- b.js\n`-- empty\n\n2 directories, 2 files\n",
        ),
        (
            "--info -P '*.js' r",
            "r\n|-- b.js\n`-- empty\n\n2 directories, 1 file\n",
        ),
        (
            "--info -i r",
            "r\na.txt\n|    [ note\nb.js\nempty\n\n2 directories, 2 files\n",
        ),
        ("--info -d r", "r\n`-- empty\n\n2 directories\n"),
        ("--info r/empty", "r/empty\n\n0 directories, 0 files\n"),
    ] {
        let result = shell
            .exec(&format!("LC_ALL=C TZ=UTC0 tree {args}"))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{args}"
        );
        assert_eq!(result.stdout, expected, "{args}");
        assert!(!result.used_typescript_bridge, "{args}");
        assert_eq!(fs.export_entries().unwrap(), before, "{args}");
    }
}

#[test]
fn local_info_reads_obey_input_limits_and_are_opt_in() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec("mkdir r; touch r/a.txt; printf 'a.txt\\n\\tnote\\n' > r/.info")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    shell.set_limits(ShellLimits {
        max_input_bytes: 4,
        ..Default::default()
    });
    let plain = shell.exec("LC_ALL=C tree r").unwrap();
    assert_eq!((plain.exit_code, plain.stderr.as_str()), (0, ""));
    assert_eq!(plain.stdout, "r\n`-- a.txt\n\n1 directory, 1 file\n");
    assert!(!plain.used_typescript_bridge);
    let error = shell.exec("LC_ALL=C tree --info r").unwrap_err();
    assert!(error.contains("maxInputBytes"), "{error}");
}

#[test]
fn local_info_comments_keep_each_operand_scope() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell.exec("mkdir r s; touch r/a.txt s/a.txt; printf '*.txt\\n\\tfirst\\n' > r/.info; printf '*.txt\\n\\tsecond\\n' > s/.info").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    let result = shell.exec("LC_ALL=C TZ=UTC0 tree --info r s").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    // Recorded tree 2.2.1 output; both operands contain the same filename.
    assert_eq!(
        result.stdout,
        "r\n`-- a.txt\n     [ first\ns\n`-- a.txt\n     [ second\n\n2 directories, 2 files\n"
    );
    assert!(!result.used_typescript_bridge);
    assert_eq!(fs.export_entries().unwrap(), before);
}
