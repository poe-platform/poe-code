use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn unreadable_scripts_return_recorded_gnu_fatal_status() {
    // Recorded GNU sed 4.9, LC_ALL=C: missing scripts exit 4 without output
    // or file changes. The first two rows retain the reported input fixtures.
    for (setup, stdin, args, files, expected) in [
        (
            "printf 'one\\ntwo\\n' >a; printf 'three\\nfour\\n' >b; printf 's/o/O/g\\n' >script; chmod 644 a b script",
            "",
            "-f missing a",
            "a b script",
            "one\ntwo\nthree\nfour\ns/o/O/g\n",
        ),
        (
            "printf 'a\\n' >a; printf 'b\\n' >b; chmod 644 a b",
            "a\n",
            "-f missing a",
            "a b",
            "a\nb\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        let setup = shell.exec(setup).unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let before = shell
            .exec(&format!("stat -c '%i %a %s %F' {files}; ls -1A"))
            .unwrap();
        assert_eq!(before.exit_code, 0, "{before:?}");
        let result = shell
            .exec_with_options(
                &format!("sed {args}"),
                ExecOptions {
                    stdin: Some(stdin.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 4, "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.starts_with("sed: "), "{result:?}");
        assert!(!result.used_typescript_bridge);
        let after = shell
            .exec(&format!("stat -c '%i %a %s %F' {files}; ls -1A"))
            .unwrap();
        assert_eq!(after.exit_code, 0, "{after:?}");
        assert_eq!(after.stdout, before.stdout);
        let bytes = shell.exec(&format!("cat {files}")).unwrap();
        assert_eq!(bytes.exit_code, 0, "{bytes:?}");
        assert_eq!(bytes.stdout, expected);
    }
}

#[test]
fn every_file_option_aborts_before_execution_or_publication() {
    for option in [
        "-f missing",
        "--file missing",
        "-fmissing",
        "--file=missing",
        "-nf missing",
        "-nfmissing",
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let setup = shell.exec("printf 'a\\n' >a; chmod 640 a; printf 'backup\\n' >a.bak; chmod 600 a.bak; printf 'retained\\n' >written").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let before = shell
            .exec("stat -c '%i %a %s' a a.bak written; ls -1A; cat a a.bak written")
            .unwrap();
        assert_eq!(before.exit_code, 0, "{before:?}");
        let result = shell
            .exec(&format!(
                "LC_ALL=C sed -i.bak -e 'p; s/a/A/; w written' {option} a"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 4, "{option}: {result:?}");
        assert_eq!(result.stdout, "", "{option}");
        assert!(result.stderr.starts_with("sed: "), "{result:?}");
        assert!(!result.used_typescript_bridge, "{option}");
        let after = shell
            .exec("stat -c '%i %a %s' a a.bak written; ls -1A; cat a a.bak written")
            .unwrap();
        assert_eq!(after.exit_code, 0, "{after:?}");
        assert_eq!(after.stdout, before.stdout, "{option}");
    }
}
