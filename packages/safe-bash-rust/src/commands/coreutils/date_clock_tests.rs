use super::{parse_date_spec_full, render_date_format};

#[test]
fn date_clock_only_uses_supplied_today() {
    // 2024-02-29 00:30 UTC; deliberately independent of the host clock.
    let now = (1_709_166_600, 987_654_321);
    for (input, expected) in [
        ("09:00Z", "2024-02-29 09:00:00.000000000"),
        ("10:20", "2024-02-29 10:20:00.000000000"),
        ("10am", "2024-02-29 10:00:00.000000000"),
        ("12:30pm", "2024-02-29 12:30:00.000000000"),
        ("23:59:58", "2024-02-29 23:59:58.000000000"),
        ("00:00", "2024-02-29 00:00:00.000000000"),
        ("12am", "2024-02-29 00:00:00.000000000"),
        ("1 PM", "2024-02-29 13:00:00.000000000"),
        ("11:59:58.123456789 pm", "2024-02-29 23:59:58.123456789"),
        ("1970-01-01 09:00Z", "1970-01-01 09:00:00.000000000"),
        ("1970-01-01 10:20", "1970-01-01 10:20:00.000000000"),
    ] {
        let (sec, ns) = parse_date_spec_full(input, None, now).unwrap();
        assert_eq!(
            render_date_format("%F %T.%N", sec, ns, 0, "UTC", &crate::ExecutionBudget::default()).unwrap(),
            format!("{expected}\n"),
            "{input}"
        );
    }
    for (zone, input, expected) in [
        ("EST5", "10:20", "2024-02-28 15:20:00"),
        ("UTC0", "10:20-0200", "2024-02-28 12:20:00"),
        ("EST5", "10:20Z", "2024-02-29 10:20:00"),
        ("EST5", "10:20 UTC", "2024-02-29 10:20:00"),
        ("UTC0", "TZ=\"EST5\" 10:20", "2024-02-28 15:20:00"),
    ] {
        let (sec, ns) = parse_date_spec_full(input, Some(zone), now).unwrap();
        assert_eq!(
            render_date_format("%F %T", sec, ns, 0, "UTC", &crate::ExecutionBudget::default()).unwrap(),
            format!("{expected}\n"),
            "{zone}: {input}"
        );
    }
}

#[test]
fn date_clock_only_rejects_malformed_times() {
    for input in [
        "24:00",
        "10:60",
        "23:59:60",
        "10:",
        ":20",
        "10:20:30:40",
        "0am",
        "13pm",
        "12:30pmm",
        "10am junk",
        "10:20+25",
        "10:20.5",
        "10:20:30.xyz",
        "2023-02-29 10:20",
    ] {
        assert!(
            parse_date_spec_full(input, None, (1_709_166_600, 0)).is_err(),
            "{input}"
        );
    }
}

#[test]
fn date_clock_only_runs_natively_in_single_and_batch_modes() {
    use crate::{BackendMode, MemoryVfs, Shell, ShellOptions};
    use std::sync::Arc;

    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (command, expected) in [
        ("date -u -d 10am +%T", "10:00:00\n"),
        (
            "printf '%s\\n' 10:20 12:30pm 23:59:58 00:00 | date -u -f - +%T",
            "10:20:00\n12:30:00\n23:59:58\n00:00:00\n",
        ),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn date_clock_only_preserves_execution_budgets() {
    use crate::{ExecutionBudget, MemoryVfs, ShellLimits};

    for (memory, output, timeout, error) in [
        (0, 128, None, "Memory budget exceeded"),
        (8192, 4, None, "maxOutputBytes"),
        (8192, 128, Some(0), "timed out"),
    ] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: memory,
                max_output_bytes: output,
                ..Default::default()
            },
            timeout,
        );
        let args = ["-u", "-d", "10:20", "+%T"].map(String::from);
        let result = super::try_run_coreutil(
            "date",
            &args,
            "",
            "/",
            &Default::default(),
            &MemoryVfs::new().fuse(),
            &budget,
        )
        .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stderr.contains(error), "{result:?}");
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
