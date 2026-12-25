use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn undefined_labels_are_fatal_before_input() {
    // Recorded GNU sed 4.9, LC_ALL=C: status 4 and no stdout, even when
    // the branch is not selected or the input operand does not exist.
    for (command, input) in [
        ("sed -n 'b missing'", "a\nb\nc\n"),
        ("sed -n 't missing'", "a\nb\nc\n"),
        ("sed 'b missing'", "a\n"),
        ("sed 't missing'", "a\n"),
        ("sed 'T missing'", "a\n"),
        ("sed '2b missing'", "a\n"),
        ("sed '2{t missing;}'", "a\n"),
        ("sed 'b missing'", ""),
        ("sed 't missing'", ""),
        ("sed 'T missing'", ""),
        ("sed 'b missing' absent", ""),
        ("sed 't missing' absent", ""),
        ("sed 'T missing' absent", ""),
        ("sed '2b missing' absent", ""),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        let result = shell
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            result.exit_code, 4,
            "{command}, input {input:?}: {result:?}"
        );
        assert_eq!(result.stdout, "", "{command}");
        assert_eq!(result.stderr, "sed: undefined branch label 'missing'\n");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn valid_branches_and_label_definition_errors_keep_their_status() {
    for (program, status, stdout, stderr) in [
        ("b end;:end;p", 0, "a\n", ""),
        ("t end;:end;p", 0, "a\n", ""),
        ("T end;:end;p", 0, "a\n", ""),
        ("b", 0, "", ""),
        ("t", 0, "", ""),
        ("T", 0, "", ""),
        (
            ":same;:same",
            1,
            "",
            "sed: empty or duplicate branch label\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("sed -n '{program}'"),
                ExecOptions {
                    stdin: Some("a\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, status, "{program}: {result:?}");
        assert_eq!(result.stdout, stdout, "{program}");
        assert_eq!(result.stderr, stderr, "{program}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn undefined_labels_leave_in_place_input_and_backup_untouched() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("mkdir /work; cd /work; printf 'a\\n' >input; printf 'previous\\n' >input.bak")
            .unwrap()
            .exit_code,
        0
    );
    for program in ["b missing", "t missing", "T missing", "2b missing"] {
        let result = shell
            .exec(&format!("sed -i.bak '{program}' input"))
            .unwrap();
        assert_eq!(result.exit_code, 4, "{program}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "sed: undefined branch label 'missing'\n");
        assert!(!result.used_typescript_bridge);
        let files = shell.exec("cat input input.bak; ls -1A").unwrap();
        assert_eq!(files.exit_code, 0);
        assert_eq!(files.stdout, "a\nprevious\ninput\ninput.bak\n");
    }
}
