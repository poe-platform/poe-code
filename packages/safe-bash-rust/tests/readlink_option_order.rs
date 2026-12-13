use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, symlink_fuse_path};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    let fs = MemoryVfs::new();
    for name in [
        "link",
        "-",
        "-n",
        "--no-newline",
        "--unknown",
        "--help",
        "--version",
        "--",
    ] {
        run_fuse_future(symlink_fuse_path(
            &fs.fuse(),
            if name == "link" { b"file" } else { b"literal" },
            format!("/{name}").as_bytes(),
            &Default::default(),
        ))
        .unwrap();
    }
    Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn readlink_stops_parsing_options_at_the_first_posix_operand() {
    let mut shell = shell();
    for value in ["1", ""] {
        for (args, stdout) in [
            ("link -n", "file\nliteral\n"),
            ("link --no-newline", "file\nliteral\n"),
            ("link --unknown", "file\nliteral\n"),
            ("link --help", "file\nliteral\n"),
            ("link --version", "file\nliteral\n"),
            ("link -- -n", "file\nliteral\nliteral\n"),
            ("- -n", "literal\nliteral\n"),
            ("-z link -n", "file\0literal\0"),
        ] {
            let script = format!("POSIXLY_CORRECT='{value}' readlink {args}");
            let result = shell.exec(&script).unwrap();
            assert_eq!(result.exit_code, 0, "{script}: {result:?}");
            assert_eq!(result.stdout, stdout, "{script}");
            assert_eq!(result.stderr, "", "{script}");
            assert!(!result.used_typescript_bridge, "{script}");
        }
    }
}

#[test]
fn readlink_preserves_permutation_leading_options_and_explicit_terminators() {
    let mut shell = shell();
    for (args, stdout) in [
        ("link -n", "file"),
        ("link --no-newline", "file"),
        ("link -z", "file\0"),
        ("link --", "file\n"),
    ] {
        let script = format!("unset POSIXLY_CORRECT; readlink {args}");
        let result = shell.exec(&script).unwrap();
        assert_eq!(result.exit_code, 0, "{script}: {result:?}");
        assert_eq!(result.stdout, stdout, "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert!(!result.used_typescript_bridge, "{script}");
    }
    for environment in [
        "unset POSIXLY_CORRECT;",
        "POSIXLY_CORRECT=1",
        "POSIXLY_CORRECT=''",
    ] {
        for (args, stdout) in [
            ("-n link", "file"),
            ("--no-newline link", "file"),
            ("-- link -n", "file\nliteral\n"),
            ("-- -n", "literal\n"),
            ("-n -- -n", "literal"),
        ] {
            let script = format!("{environment} readlink {args}");
            let result = shell.exec(&script).unwrap();
            assert_eq!(result.exit_code, 0, "{script}: {result:?}");
            assert_eq!(result.stdout, stdout, "{script}");
            assert_eq!(result.stderr, "", "{script}");
            assert!(!result.used_typescript_bridge, "{script}");
        }
    }
}
