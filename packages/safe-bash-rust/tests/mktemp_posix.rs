use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn posix_ordering_rejects_every_argument_after_the_template() {
    for value in ["1", ""] {
        let fs = MemoryVfs::new();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(shell.exec("mkdir /dir").unwrap().exit_code, 0);
        let before = fs.export_entries().unwrap();
        // Recorded GNU coreutils 9.7/9.10 results; no host reference execution.
        for trailing in ["-d", "--help", "--version", "-V", "-p dir", "--", "--d"] {
            let command = format!("POSIXLY_CORRECT='{value}' mktemp a.XXX {trailing}");
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 1, "{command}: {result:?}");
            assert_eq!(result.stdout, "", "{command}");
            assert!(
                result.stderr.contains("too many templates"),
                "{command}: {result:?}"
            );
            assert!(!result.used_typescript_bridge, "{command}");
            assert_eq!(fs.export_entries().unwrap(), before, "{command}");
        }
    }
}

#[test]
fn permutation_and_leading_options_preserve_creation_and_bsd_prefixes() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("mkdir /dir").unwrap().exit_code, 0);
    for env in ["", "POSIXLY_CORRECT=1 ", "POSIXLY_CORRECT='' "] {
        for (args, kind) in [
            ("-d a.XXX", "d"),
            ("-p /dir a.XXX", "f"),
            ("-t -p /dir prefix", "f"),
        ] {
            let result = shell.exec(&format!("{env}mktemp {args}")).unwrap();
            assert_eq!(result.exit_code, 0, "{env}{args}: {result:?}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
            let path = result.stdout.trim_end();
            assert_eq!(
                shell
                    .exec(&format!("test -{kind} {path}"))
                    .unwrap()
                    .exit_code,
                0
            );
            if args.starts_with("-t") {
                let random = path.strip_prefix("/dir/prefix.").unwrap();
                assert_eq!(random.len(), 10);
                assert!(random.bytes().all(|byte| byte.is_ascii_alphanumeric()));
            }
        }
    }
    for (args, kind) in [("a.XXX -d", "d"), ("a.XXX -p /dir", "f")] {
        let result = shell.exec(&format!("mktemp {args}")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            shell
                .exec(&format!("test -{kind} {}", result.stdout.trim()))
                .unwrap()
                .exit_code,
            0
        );
    }
    for option in ["--help", "--version"] {
        let expected = shell
            .exec(&format!("POSIXLY_CORRECT=1 mktemp {option}"))
            .unwrap();
        let result = shell.exec(&format!("mktemp a.XXX {option}")).unwrap();
        assert_eq!(expected.exit_code, 0);
        assert_eq!(result.exit_code, 0);
        assert_eq!(result.stdout, expected.stdout);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}
