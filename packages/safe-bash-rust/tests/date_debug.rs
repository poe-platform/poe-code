use safe_bash_rust::commands::coreutils::try_run_coreutil;
use safe_bash_rust::{BackendMode, ExecutionBudget, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn date_debug_reports_the_parsed_instant_without_changing_stdout() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU coreutils 9.4 output, including the original diagnostics.
    let diagnostics = concat!(
        "date: parsed number of seconds part: number of seconds: 0\n",
        "date: input timezone: '@timespec' - always UTC\n",
        "date: timezone: TZ=\"UTC\" environment value\n",
        "date: final: 0.000000000 (epoch-seconds)\n",
        "date: final: (Y-M-D) 1970-01-01 00:00:00 (UTC)\n",
        "date: final: (Y-M-D) 1970-01-01 00:00:00 (UTC+00)\n",
        "date: output format: '%s'\n",
    );
    for (flag, stderr) in [("--debug", diagnostics), ("", "")] {
        let result = shell
            .exec(&format!("TZ=UTC date {flag} -d @0 +%s"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "0\n");
        assert_eq!(result.stderr, stderr);
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn date_debug_preserves_timezones_relative_dates_and_failures() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // GNU 9.4 stdout/status and essential debug lines, recorded independently.
    for (options, stdout, status, diagnostic) in [
        (
            "-d '2024-07-01 12:00:00' '+%FT%T%:z'",
            "2024-07-01T12:00:00-04:00\n",
            0,
            "date: final: (Y-M-D) 2024-07-01 12:00:00 (UTC-04)\n",
        ),
        ("-u -d @0 +%s", "0\n", 0, "date: timezone: Universal Time\n"),
        (
            "-d @-0.5 +%s",
            "-1\n",
            0,
            "date: final: -1.500000000 (epoch-seconds)\n",
        ),
        (
            "-d '2000-01-01 12:00:00 +0200' +%s",
            "946720800\n",
            0,
            "date: final: (Y-M-D) 2000-01-01 10:00:00 (UTC)\n",
        ),
        (
            "-u -d '2000-01-01 1 day' +%s",
            "946771200\n",
            0,
            "date: final: 946771200.000000000 (epoch-seconds)\n",
        ),
        ("-d nonsense +%s", "", 1, "date: error: parsing failed\n"),
    ] {
        let control = shell
            .exec(&format!("TZ=America/New_York date {options}"))
            .unwrap();
        let result = shell
            .exec(&format!("TZ=America/New_York date --debug {options}"))
            .unwrap();
        assert_eq!(result.exit_code, status, "{options}: {result:?}");
        assert_eq!(result.stdout, stdout, "{options}");
        assert_eq!(result.stdout, control.stdout);
        assert_eq!(result.exit_code, control.exit_code);
        assert!(
            result.stderr.contains(diagnostic),
            "{options}: {}",
            result.stderr
        );
        assert!(result.stderr.ends_with(&control.stderr));
        assert!(!result.used_typescript_bridge);
    }
    let invalid = shell.exec("date --debug=yes -d @0 +%s").unwrap();
    assert_eq!(invalid.exit_code, 1);
    assert!(invalid.stdout.is_empty());
    assert!(invalid.stderr.contains("doesn't allow an argument"));
}

#[test]
fn date_debug_traces_each_batch_row_and_continues_after_invalid_dates() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("printf '@0\\nnonsense\\n@1\\n' | TZ=UTC date --debug -f - +%s")
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(result.stdout, "0\n1\n");
    assert!(
        result
            .stderr
            .contains("date: final: 0.000000000 (epoch-seconds)\n")
    );
    assert!(result.stderr.contains("date: error: parsing failed\n"));
    assert!(
        result
            .stderr
            .contains("date: final: 1.000000000 (epoch-seconds)\n")
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn date_debug_obeys_shared_output_memory_and_cancellation_limits() {
    let fs = MemoryVfs::new();
    let args = [
        "--debug".into(),
        "-u".into(),
        "-d".into(),
        "@0".into(),
        "+%s".into(),
    ];
    let baseline = try_run_coreutil(
        "date",
        &args,
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &ExecutionBudget::default(),
    )
    .unwrap();
    assert_eq!(baseline.exit_code, 0, "{baseline:?}");
    let size = baseline.stdout.len() + baseline.stderr.len();
    for (output, memory, cancelled, error) in [
        (size, 8192, false, None),
        (size - 1, 8192, false, Some("maxOutputBytes")),
        (8192, 16, false, Some("Memory budget exceeded")),
        (8192, 8192, true, Some("cancelled")),
    ] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_output_bytes: output + 8,
                max_memory_bytes: memory,
                ..Default::default()
            },
            None,
        );
        budget.record_stdout(8).unwrap();
        if cancelled {
            budget.cancel_token.cancel();
        }
        let result = try_run_coreutil(
            "date",
            &args,
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        if let Some(error) = error {
            assert_ne!(result.exit_code, 0);
            assert!(result.stderr.contains(error), "{result:?}");
        } else {
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, baseline.stdout);
            assert_eq!(result.stderr, baseline.stderr);
        }
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}

#[test]
fn date_debug_batch_accounts_for_retained_stdout_and_stderr() {
    let fs = MemoryVfs::new();
    let args = [
        "--debug".into(),
        "-u".into(),
        "-f".into(),
        "-".into(),
        "+%s".into(),
    ];
    let baseline = try_run_coreutil(
        "date",
        &args,
        "@0\n",
        "/",
        &Default::default(),
        &fs.fuse(),
        &ExecutionBudget::default(),
    )
    .unwrap();
    let size = baseline.stdout.len() + baseline.stderr.len();
    for (output, expected_rows) in [(size, "0\n"), (size * 2, "0\n1\n")] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_output_bytes: output,
                ..Default::default()
            },
            None,
        );
        let result = try_run_coreutil(
            "date",
            &args,
            "@0\n@1\n@2\n",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        assert_ne!(result.exit_code, 0);
        assert_eq!(result.stdout, expected_rows, "{result:?}");
        assert!(result.stderr.contains("maxOutputBytes"), "{result:?}");
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
