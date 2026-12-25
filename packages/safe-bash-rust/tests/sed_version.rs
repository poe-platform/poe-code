use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn version_requirements_match_recorded_gnu_49() {
    // Recorded GNU sed 4.9 results. No reference executable runs in the suite.
    for (program, status, stdout) in [
        ("v", 0, "a\nb\n"),
        ("v 4.0", 0, "a\nb\n"),
        ("v 4.9", 0, "a\nb\n"),
        ("v 4.9.0", 1, ""),
        ("v 4.10", 1, ""),
        ("v 4.9a", 1, ""),
        ("v 40", 1, ""),
        ("v 4a", 1, ""),
        ("v 4.9007199254740993", 1, ""),
        ("v 4.09.1", 0, "a\nb\n"),
        ("v 4.8a", 0, "a\nb\n"),
        ("v 4.09", 0, "a\nb\n"),
        ("v 04.99", 0, "a\nb\n"),
        ("v 4.0999999999999999999999999", 0, "a\nb\n"),
        ("v 3.9999999999999999999999999", 0, "a\nb\n"),
        ("1,2v 4.9", 0, "a\nb\n"),
        ("1!v 4.9", 0, "a\nb\n"),
        ("v 4.9 # comment", 0, "a\nb\n"),
        ("v # comment", 0, "a\nb\n"),
        ("v 4.9;s/a/A/", 0, "A\nb\n"),
        ("v 4.9 p", 0, "a\na\nb\nb\n"),
        ("3{v 4.9.0;}", 1, ""),
        ("q;v 4.9.0", 1, ""),
    ] {
        let result = shell()
            .exec_with_options(
                &format!("sed '{program}'"),
                ExecOptions {
                    stdin: Some("a\nb\n".into()),
                    env: [("LC_ALL".into(), "C".into())].into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, status, "{program}: {result:?}");
        assert_eq!(result.stdout, stdout, "{program}");
        if status == 0 {
            assert_eq!(result.stderr, "", "{program}");
        } else {
            assert!(
                result.stderr.contains("expected newer version of sed"),
                "{result:?}"
            );
        }
        assert!(!result.used_typescript_bridge, "{program}");
    }
}

#[test]
fn version_failure_precedes_input_reads_and_output_publication() {
    for command in [
        "sed -i.bak 'v 4.9.0' input",
        "sed 'w output\n3v 4.9.0' input",
        "sed 'v 4.9.0' missing",
        "sed -e 'w output' -e 'v 4.9.0' input",
    ] {
        let mut shell = shell();
        let setup = shell.exec("printf 'a\\nb\\n' >input; chmod 640 input; printf 'backup\\n' >input.bak; printf 'old\\n' >output").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let before = shell
            .exec("stat -c '%i %a %s' input input.bak output; cat input input.bak output; ls -1A")
            .unwrap();
        assert_eq!(before.exit_code, 0, "{before:?}");
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 1, "{command}: {result:?}");
        assert_eq!(result.stdout, "", "{command}");
        assert!(
            result.stderr.contains("expected newer version of sed"),
            "{result:?}"
        );
        assert!(!result.used_typescript_bridge);
        let after = shell
            .exec("stat -c '%i %a %s' input input.bak output; cat input input.bak output; ls -1A")
            .unwrap();
        assert_eq!(after.exit_code, 0, "{after:?}");
        assert_eq!(after.stdout, before.stdout, "{command}");
    }
}

#[test]
fn posix_mode_rejects_version_extension() {
    for program in ["v", "v 4.9", "{v 4.9;}"] {
        let result = shell().exec(&format!("sed --posix '{program}'")).unwrap();
        assert_eq!(result.exit_code, 1, "{program}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
    }
}
