use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn ignore_prefixes_match_recorded_gnu_results() {
    // Recorded GNU coreutils 9.7, C locale, one-CPU affinity, OMP_NUM_THREADS=7.
    // The virtual baseline and in-memory filesystem keep this host-independent.
    for args in ["--i=2", "--ign 2"] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                env: [
                    ("LC_ALL".into(), "C".into()),
                    ("NPROC".into(), "1".into()),
                    ("OMP_NUM_THREADS".into(), "7".into()),
                ]
                .into(),
                ..Default::default()
            },
        );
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
fn ignore_prefixes_preserve_option_and_operand_grammar() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            env: [
                ("NPROC".into(), "1".into()),
                ("OMP_NUM_THREADS".into(), "7".into()),
            ]
            .into(),
            ..Default::default()
        },
    );
    for prefix in ["--i", "--ig", "--ign", "--igno", "--ignor", "--ignore"] {
        for args in [format!("{prefix}=2"), format!("{prefix} +2 --")] {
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
    for (args, stderr) in [
        (
            "--i",
            "nproc: option '--i' requires an argument\nTry 'nproc --help' for more information.\n",
        ),
        (
            "--ignore",
            "nproc: option '--ignore' requires an argument\nTry 'nproc --help' for more information.\n",
        ),
        ("--i=", "nproc: invalid number: ''\n"),
        ("--i --", "nproc: invalid number: '--'\n"),
        ("--i=2=3", "nproc: invalid number: '2=3'\n"),
        ("--i=-1", "nproc: invalid number: '-1'\n"),
        (
            "--i=18446744073709551616",
            "nproc: invalid number: '18446744073709551616'\n",
        ),
        (
            "-- --i=2",
            "nproc: extra operand '--i=2'\nTry 'nproc --help' for more information.\n",
        ),
        (
            "--i=2 -- --ign",
            "nproc: extra operand '--ign'\nTry 'nproc --help' for more information.\n",
        ),
        (
            "--igx=2",
            "nproc: unrecognized option '--igx=2'\nTry 'nproc --help' for more information.\n",
        ),
        (
            "--ignorex=2",
            "nproc: unrecognized option '--ignorex=2'\nTry 'nproc --help' for more information.\n",
        ),
        (
            "--=2",
            "nproc: unrecognized option '--=2'\nTry 'nproc --help' for more information.\n",
        ),
        (
            "-i=2",
            "nproc: unrecognized option '-i=2'\nTry 'nproc --help' for more information.\n",
        ),
    ] {
        let result = shell.exec(&format!("nproc {args}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (1, "", stderr),
            "{args}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
