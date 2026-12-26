use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn ignore_trailing_space_matches_recorded_gnu_result() {
    // Recorded GNU coreutils 9.7 result; the reference binary is not run here.
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            env: [
                ("LC_ALL".into(), "C".into()),
                ("NPROC".into(), "1".into()),
                ("OMP_NUM_THREADS".into(), "7".into()),
                ("OMP_THREAD_LIMIT".into(), "".into()),
            ]
            .into(),
            ..Default::default()
        },
    );
    for args in ["--ignore=' 2 '", "--ignore ' 2 '"] {
        let result = shell.exec(&format!("nproc {args}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (1, "", "nproc: invalid number: ' 2 '\n"),
            "{args}"
        );
        assert!(!result.used_typescript_bridge);
    }
    for args in ["--ignore=2", "--ignore=+2", "--ignore=' 2'"] {
        let result = shell.exec(&format!("nproc {args}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "5\n", ""),
            "{args}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn openmp_invalid_counts_match_recorded_gnu_results() {
    // GNU coreutils 9.7 in the C locale with one-CPU affinity ignored these
    // signed counts and counts surrounded by nonbreaking spaces.
    // NPROC fixes the virtual CPU baseline without consulting the host.
    for (threads, limit, stdout) in [
        ("+7", "", "1\n"),
        ("11", "+3", "11\n"),
        ("\u{a0}7\u{a0}", "", "1\n"),
        ("11", "\u{a0}3\u{a0}", "11\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                env: [
                    ("LC_ALL".into(), "C".into()),
                    ("NPROC".into(), "1".into()),
                    ("OMP_NUM_THREADS".into(), threads.into()),
                    ("OMP_THREAD_LIMIT".into(), limit.into()),
                ]
                .into(),
                ..Default::default()
            },
        );
        let result = shell.exec("nproc").unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, stdout, ""),
            "OMP_NUM_THREADS={threads:?} OMP_THREAD_LIMIT={limit:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn openmp_counts_and_ignore_keep_their_distinct_grammars() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            env: [("NPROC".into(), "1".into())].into(),
            ..Default::default()
        },
    );
    for (threads, limit, args, stdout) in [
        ("", "", "", "1\n"),
        ("7", "", "", "7\n"),
        ("11", "3", "", "3\n"),
        ("7,11", "", "", "7\n"),
        ("11,7", "3", "", "3\n"),
        (" \t7 ", "", "", "7\n"),
        ("11", " \t3 ", "", "3\n"),
        (" \t\n\r\u{b}\u{c}7 \t\n\r\u{b}\u{c}", "", "", "7\n"),
        ("11", " \t\n\r\u{b}\u{c}3 \t\n\r\u{b}\u{c}", "", "3\n"),
        (" \t7 \r,11", "", "", "7\n"),
        ("11", "\u{b}3\u{c},7", "", "3\n"),
        (" \t+7 ", "", "", "1\n"),
        ("11", " \t+3 ", "", "11\n"),
        ("+7,11", "", "", "1\n"),
        ("7,+11", "", "", "7\n"),
        ("11", "3", "--all", "1\n"),
        ("7", "", "--ignore=+2", "5\n"),
        ("11", "+3", "--ignore +2", "9\n"),
    ] {
        let script = format!("OMP_NUM_THREADS='{threads}' OMP_THREAD_LIMIT='{limit}' nproc {args}");
        let result = shell.exec(&script).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, stdout, ""),
            "{script}"
        );
        assert!(!result.used_typescript_bridge);
    }
    let result = shell.exec("nproc --ignore=18446744073709551616").unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "");
    assert_eq!(
        result.stderr,
        "nproc: invalid number: '18446744073709551616'\n"
    );
}
