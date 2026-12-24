use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn date_preserves_gnu_colon_formats_without_a_bridge() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Original GNU coreutils 9.7 tests/date/date.pl tz-5wf.
    for (zone, format, expected) in [
        ("XXX0:01", "%:8z", "%:8z"),
        // Supported native timezone controls, with recorded GNU output.
        ("UTC0", "%:z", "+00:00"),
        ("UTC0", "%::z", "+00:00:00"),
        ("UTC0", "%:::z", "+00"),
        ("UTC0", "%8:z", "+0000:00"),
        // Recorded GNU outputs for neighboring malformed colon spellings.
        (
            "XXX0:01",
            "%::8z|%::::z|%:Y|%:_z|%:☃|%:",
            "%::8z|%::::z|%:Y|%:_z|%:☃|%:",
        ),
        ("UTC0", "%:8z%:z", "%:8z+00:00"),
    ] {
        let result = shell
            .exec(&format!("LC_ALL=C TZ={zone} date -d @0 '+{format}'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{format}: {result:?}");
        assert_eq!(result.stdout, format!("{expected}\n"), "{format}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn literal_colon_formats_retain_resource_limits() {
    use safe_bash_rust::commands::coreutils::try_run_coreutil;
    use safe_bash_rust::{ExecutionBudget, ShellLimits};

    let fs = MemoryVfs::new().fuse();
    let args = ["-u".into(), "-d".into(), "@0".into(), "+%:8z".into()];
    for (output, memory, cancelled, error) in [
        (4, 8192, false, "maxOutputBytes"),
        (5, 0, false, "Memory budget exceeded"),
        (5, 8192, true, "cancelled"),
        (5, 8192, false, ""),
    ] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_output_bytes: output,
                max_memory_bytes: memory,
                ..Default::default()
            },
            None,
        );
        if cancelled {
            budget.cancel_token.cancel();
        }
        let result =
            try_run_coreutil("date", &args, "", "/", &Default::default(), &fs, &budget).unwrap();
        if error.is_empty() {
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "%:8z\n");
            assert_eq!(result.stderr, "");
        } else {
            assert_eq!(result.exit_code, 1, "{result:?}");
            assert!(result.stderr.contains(error), "{result:?}");
            assert_eq!(result.stdout, "");
        }
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
