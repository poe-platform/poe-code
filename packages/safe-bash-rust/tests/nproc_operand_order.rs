use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn operand_option_order_matches_recorded_gnu_profiles() {
    // Recorded GNU coreutils 9.7, C locale, one-CPU affinity, OMP_NUM_THREADS=7.
    for posix in [None, Some("1"), Some("")] {
        let mut env = [
            ("LC_ALL".into(), "C".into()),
            ("NPROC".into(), "1".into()),
            ("OMP_NUM_THREADS".into(), "7".into()),
        ]
        .into_iter()
        .collect::<std::collections::BTreeMap<String, String>>();
        if let Some(value) = posix {
            env.insert("POSIXLY_CORRECT".into(), value.into());
        }
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                env,
                ..Default::default()
            },
        );
        let result = shell.exec("nproc operand --unknown").unwrap();
        let diagnostic = if posix.is_some() {
            "nproc: extra operand 'operand'\nTry 'nproc --help' for more information.\n"
        } else {
            "nproc: unrecognized option '--unknown'\nTry 'nproc --help' for more information.\n"
        };
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (1, "", diagnostic),
            "POSIXLY_CORRECT={posix:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn option_permutation_preserves_first_operand_and_terminator() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            env: [("NPROC".into(), "1".into())].into(),
            ..Default::default()
        },
    );
    for (args, stderr) in [
        (
            "operand second",
            "nproc: extra operand 'operand'\nTry 'nproc --help' for more information.\n",
        ),
        (
            "operand --all",
            "nproc: extra operand 'operand'\nTry 'nproc --help' for more information.\n",
        ),
        (
            "operand --ignore 2",
            "nproc: extra operand 'operand'\nTry 'nproc --help' for more information.\n",
        ),
        (
            "operand --ignore",
            "nproc: option '--ignore' requires an argument\nTry 'nproc --help' for more information.\n",
        ),
        ("operand --ignore=bad", "nproc: invalid number: 'bad'\n"),
        (
            "operand -- --unknown",
            "nproc: extra operand 'operand'\nTry 'nproc --help' for more information.\n",
        ),
        (
            "-- operand --unknown",
            "nproc: extra operand 'operand'\nTry 'nproc --help' for more information.\n",
        ),
        (
            "-- --unknown",
            "nproc: extra operand '--unknown'\nTry 'nproc --help' for more information.\n",
        ),
        (
            "--unknown operand",
            "nproc: unrecognized option '--unknown'\nTry 'nproc --help' for more information.\n",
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
    let result = shell.exec("nproc --").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "1\n", "")
    );
}
