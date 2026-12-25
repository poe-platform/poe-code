use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn wdiff_diff_input_splits_prefixes_from_files_and_stdin() {
    // GNU wdiff 1.2.2, LC_ALL=C. File headers are prefixed lines too;
    // hunk headers and other unprefixed lines belong to both sides.
    for (input, expected, status) in [
        (
            "--- old\n+++ new\n@@ -1 +1 @@\n-a old z\n+a new z\n",
            "[--- old-]{+++ new+}\n@@ -1 +1 @@\na [-old-] {+new+} z\n",
            1,
        ),
        (" same\r\n@@ hunk @@\n", "same\r\n@@ hunk @@\n", 0),
        (
            "\\ No newline at end of file\n",
            "\\ No newline at end of file\n",
            0,
        ),
        ("", "", 0),
        ("-old\n+new", "[-old-]{+new+}", 1),
        ("-old\r\n+new\r\n", "[-old-]\n{+new+}\r\n", 1),
        ("-old\r+new\r", "[-old-]{+new+}\r", 1),
        ("  space\n\ttab\n", " space\n\ttab\n", 0),
    ] {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input",
            input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for command in [
            "wdiff -d input",
            "wdiff --diff-input input",
            "wdiff -d < input",
            "wdiff --diff-input - < input",
            "wdiff -d '' < input",
            "wdiff input -d",
            "wdiff -d -- input",
        ] {
            let result = shell.exec(command).unwrap();
            assert_eq!(result.exit_code, status, "{command}: {input:?}: {result:?}");
            assert_eq!(result.stdout, expected, "{command}: {input:?}");
            assert_eq!(result.stderr, "", "{command}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn wdiff_diff_input_rejects_malformed_operands_and_options() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for command in [
        "wdiff -d old new",
        "wdiff --diff-input - -",
        "wdiff -d -- old new",
        "wdiff --diff-input=input",
        "wdiff -d missing",
        "wdiff -d -- -missing",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 2, "{command}: {result:?}");
        assert_eq!(result.stdout, "", "{command}");
        assert!(!result.stderr.is_empty(), "{command}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn wdiff_diff_input_composes_with_output_options() {
    for (input, options, expected) in [
        (
            "-a old z\n+a new z\n",
            "-ds",
            "a [-old-] {+new+} z\n(null): 3 words  2 67% common  0 0% deleted  1 33% changed\n(null): 3 words  2 67% common  0 0% inserted  1 33% changed\n",
        ),
        (" a old z\n-a\n+b\n", "-d1", "a old z\n{+b+}\n"),
        ("-a\n-b\n+c\n+d\n", "-dn", "[-a-]\n[-b-]{+c+}\n{+d+}\n"),
        ("-a\n+b\n", "-d -w '<' -x '>' -y '[' -z ']'", "<a>[b]\n"),
    ] {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input",
            input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell.exec(&format!("wdiff {options} input")).unwrap();
        assert_eq!(result.exit_code, 1, "{options}: {result:?}");
        assert_eq!(result.stdout, expected, "{options}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn wdiff_diff_input_preserves_binary_bytes() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input",
        b" \xff\0\n",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("wdiff -d input").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
        b"\xff\0\n"
    );
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}
