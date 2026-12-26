use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn openmp_overflow_saturates_at_unsigned_64_bit_maximum() {
    // Recorded GNU coreutils 9.7 result with one-CPU affinity:
    // OMP_NUM_THREADS=18446744073709551616 prints 18446744073709551615.
    // The other cases guard the boundary, syntax, and option interactions.
    let long_count = "9".repeat(4096);
    let invalid_long_count = format!("{long_count}x");
    for (threads, limit, args, stdout) in [
        ("18446744073709551616", "", "", "18446744073709551615\n"),
        ("18446744073709551615", "", "", "18446744073709551615\n"),
        ("4294967296", "", "", "4294967296\n"),
        (long_count.as_str(), "", "", "18446744073709551615\n"),
        (invalid_long_count.as_str(), "", "", "1\n"),
        ("+18446744073709551616", "", "", "1\n"),
        ("18446744073709551616x", "", "", "1\n"),
        ("0", "", "", "1\n"),
        ("18446744073709551616", "3", "", "3\n"),
        ("11", "18446744073709551616", "", "11\n"),
        (
            "18446744073709551616",
            "18446744073709551616",
            "",
            "18446744073709551615\n",
        ),
        ("18446744073709551616", "", "--all", "1\n"),
        (
            "18446744073709551616",
            "",
            "--ignore=1",
            "18446744073709551614\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                env: [
                    ("NPROC".into(), "1".into()),
                    ("OMP_NUM_THREADS".into(), threads.into()),
                    ("OMP_THREAD_LIMIT".into(), limit.into()),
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
            (0, stdout, ""),
            "OMP_NUM_THREADS={threads:?} OMP_THREAD_LIMIT={limit:?} nproc {args}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
