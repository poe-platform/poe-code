use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn parse_diagnostics_match_recorded_gnu_results() {
    // Recorded GNU coreutils 9.7, C locale, one-CPU affinity, OMP_NUM_THREADS=7.
    // Use a virtual processor count and filesystem; no host commands are run.
    for (args, posix, stderr) in [
        (
            "--ignore",
            None,
            "nproc: option '--ignore' requires an argument\nTry 'nproc --help' for more information.\n",
        ),
        (
            "--unknown",
            None,
            "nproc: unrecognized option '--unknown'\nTry 'nproc --help' for more information.\n",
        ),
        (
            "operand --unknown",
            None,
            "nproc: unrecognized option '--unknown'\nTry 'nproc --help' for more information.\n",
        ),
        (
            "-- --ignore=2",
            None,
            "nproc: extra operand '--ignore=2'\nTry 'nproc --help' for more information.\n",
        ),
        (
            "operand --unknown",
            Some(""),
            "nproc: extra operand 'operand'\nTry 'nproc --help' for more information.\n",
        ),
    ] {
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
        let result = shell.exec(&format!("nproc {args}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (1, "", stderr),
            "{args}, POSIXLY_CORRECT={posix:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
