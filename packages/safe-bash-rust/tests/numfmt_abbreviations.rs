use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn numfmt_accepts_unambiguous_long_options() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU coreutils 9.7 tests/misc/numfmt.pl, round-1-to-zero,
    // plus neighboring exact, separated, optional, and flag arguments.
    for (command, expected) in [
        (
            "numfmt --ro=towards-zero --to-u=1024 -- 6000 -6000",
            "5\n-5\n",
        ),
        (
            "numfmt --round=towards-zero --to-unit=1024 -- 6000 -6000",
            "5\n-5\n",
        ),
        (
            "numfmt --ro towards-zero --to-u 1024 -- 6000 -6000",
            "5\n-5\n",
        ),
        ("numfmt --from=si --to=iec 1K", "1000\n"),
        ("numfmt --from-u=1024 --to=si 2", "2.1k\n"),
        (
            "printf 'title\\n1000\\n' | numfmt --head --to=si",
            "title\n1.0k\n",
        ),
        (
            "printf 'title\\nunits\\n1000\\n' | numfmt --head=2 --to=si",
            "title\nunits\n1.0k\n",
        ),
        ("numfmt --z --to=si 1000", "1.0k\0"),
        ("numfmt --suff='=B' 5", "5=B\n"),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{command}"
        );
        assert!(!result.used_typescript_bridge, "{command}");
    }
}

#[test]
fn numfmt_rejects_ambiguous_and_unknown_long_options() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU coreutils 9.4 getopt_long diagnostics.
    for (option, diagnostic) in [
        (
            "--fr=si",
            "option '--fr=si' is ambiguous; possibilities: '--from' '--from-unit'",
        ),
        (
            "--t=si",
            "option '--t=si' is ambiguous; possibilities: '--to' '--to-unit'",
        ),
        (
            "--he",
            "option '--he' is ambiguous; possibilities: '--header' '--help'",
        ),
        ("--unknown=1", "unrecognized option '--unknown=1'"),
        ("--rounding=up", "unrecognized option '--rounding=up'"),
        ("--ro", "option '--round' requires an argument"),
        (
            "--z=1",
            "option '--zero-terminated' doesn't allow an argument",
        ),
    ] {
        let command = format!("numfmt {option}");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 1, "{command}");
        assert_eq!(result.stdout, "", "{command}");
        assert_eq!(
            result.stderr,
            format!("numfmt: {diagnostic}\nTry 'numfmt --help' for more information.\n"),
            "{command}"
        );
        assert!(!result.used_typescript_bridge, "{command}");
    }
}
