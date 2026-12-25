use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn missing_data_operands_keep_valid_output_and_return_status_two() {
    // Recorded GNU sed 4.9, LC_ALL=C. No reference executable or host files.
    for (args, expected) in [
        ("p missing a", "one\none\ntwo\ntwo\n"),
        ("-n p missing a", "one\ntwo\n"),
        ("-n p a missing b", "one\ntwo\nthree\nfour\n"),
        ("-sn p a missing b", "one\ntwo\nthree\nfour\n"),
        ("-n p a b missing", "one\ntwo\nthree\nfour\n"),
        ("-sn p missing a", "one\ntwo\n"),
        ("-sn p a b missing", "one\ntwo\nthree\nfour\n"),
        ("-n '1p;$p' a missing b", "one\nfour\n"),
        ("-sn '1p;$p' a missing b", "one\ntwo\nthree\nfour\n"),
        ("q7 missing a", "one\n"),
        ("-s q7 missing a", "one\n"),
        ("-n p missing", ""),
        ("-sn p missing", ""),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        let setup = shell.exec("mkdir /work; cd /work; printf 'one\\ntwo\\n' >a; printf 'three\\nfour\\n' >b; printf 's/o/O/g\\n' >script; chmod 644 a b script").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let before = shell.exec("stat -c '%i %a %s' a b script; ls -1A").unwrap();
        assert_eq!(before.exit_code, 0, "{before:?}");
        let result = shell.exec(&format!("sed {args}")).unwrap();
        assert_eq!(result.exit_code, 2, "{args}: {result:?}");
        assert_eq!(result.stdout, expected, "{args}");
        assert_eq!(
            result.stderr, "sed: ENOENT: no such file or directory, readStream '/work/missing'\n",
            "{args}"
        );
        assert!(!result.used_typescript_bridge, "{args}");
        let after = shell.exec("stat -c '%i %a %s' a b script; ls -1A").unwrap();
        assert_eq!(after.exit_code, 0, "{after:?}");
        assert_eq!(after.stdout, before.stdout, "{args}");
        let contents = shell.exec("cat a b script").unwrap();
        assert_eq!(contents.exit_code, 0, "{contents:?}");
        assert_eq!(
            contents.stdout, "one\ntwo\nthree\nfour\ns/o/O/g\n",
            "{args}"
        );
    }
}

#[test]
fn missing_in_place_operands_allow_valid_files_and_backups() {
    // Recorded GNU sed 4.9: valid operands are edited, missing ones stay absent.
    for (args, input, expected, entries, backup) in [
        ("-i 's/old/new/' missing a", "old\n", "new\n", "a\n", ""),
        ("-i 's/a/A/' missing a", "a\n", "A\n", "a\n", ""),
        ("-i 's/old/new/' a missing", "old\n", "new\n", "a\n", ""),
        (
            "-i.bak 's/old/new/' missing a",
            "old\n",
            "new\n",
            "a\na.bak\n",
            "old\n",
        ),
        ("-i q7 missing a", "old\n", "old\n", "a\n", ""),
        ("-i 's/old/new/' missing", "old\n", "old\n", "a\n", ""),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        let setup = shell
            .exec(&format!(
                "mkdir /work; cd /work; printf '{input}' >a; chmod 644 a"
            ))
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec_with_options(
                &format!("sed {args}"),
                ExecOptions {
                    stdin: Some("stdin\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 2, "{args}: {result:?}");
        assert_eq!(result.stdout, "", "{args}");
        assert_eq!(
            result.stderr, "sed: ENOENT: no such file or directory, lstat '/work/missing'\n",
            "{args}"
        );
        assert!(!result.used_typescript_bridge, "{args}");
        let contents = shell.exec("cat a; stat -c '%a' a; ls -1A").unwrap();
        assert_eq!(contents.exit_code, 0, "{contents:?}");
        assert_eq!(
            contents.stdout,
            format!("{expected}644\n{entries}"),
            "{args}"
        );
        if !backup.is_empty() {
            let contents = shell.exec("cat a.bak").unwrap();
            assert_eq!(contents.exit_code, 0, "{contents:?}");
            assert_eq!(contents.stdout, backup, "{args}");
        }
    }
}

#[test]
fn multiple_missing_operands_keep_each_diagnostic_and_continue() {
    for mode in ["", "-s", "-i.bak"] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        let setup = shell
            .exec("mkdir /work; cd /work; printf 'old\\n' >a; printf 'old\\n' >b")
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec(&format!(
                "sed {mode} 's/old/new/' missing a missing-parent/file b absent"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 2, "{mode}: {result:?}");
        assert_eq!(
            result.stdout,
            if mode == "-i.bak" { "" } else { "new\nnew\n" },
            "{mode}"
        );
        let diagnostics: Vec<_> = result.stderr.lines().collect();
        assert_eq!(diagnostics.len(), 3, "{mode}: {result:?}");
        for (diagnostic, operand) in diagnostics
            .iter()
            .zip(["missing", "missing-parent", "absent"])
        {
            assert!(diagnostic.starts_with("sed: ENOENT:"), "{diagnostic}");
            assert!(diagnostic.contains(operand), "{diagnostic}");
        }
        assert!(!result.used_typescript_bridge);
        let contents = shell.exec("cat a b; ls -1A").unwrap();
        assert_eq!(contents.exit_code, 0, "{contents:?}");
        assert_eq!(
            contents.stdout,
            if mode == "-i.bak" {
                "new\nnew\na\na.bak\nb\nb.bak\n"
            } else {
                "old\nold\na\nb\n"
            },
            "{mode}"
        );
        if mode == "-i.bak" {
            let backups = shell.exec("cat a.bak b.bak").unwrap();
            assert_eq!(backups.exit_code, 0, "{backups:?}");
            assert_eq!(backups.stdout, "old\nold\n");
        }
    }
}
