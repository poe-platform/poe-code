use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::collections::BTreeMap;
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            env: BTreeMap::from([("LC_ALL".into(), "C".into())]),
            ..Default::default()
        },
    )
}

#[test]
fn sleep_missing_operand_and_bare_terminator_match_recorded_reference() {
    // Recorded GNU coreutils 9.7-3 C-locale results for [] and ["--"].
    // No live native command in CI.
    for (command, exit_code, stderr) in [
        ("sleep --", 0, ""),
        (
            "sleep",
            1,
            "sleep: missing operand\nTry 'sleep --help' for more information.\n",
        ),
    ] {
        let result = shell().exec(command).unwrap();
        assert_eq!(result.exit_code, exit_code, "{command}");
        assert_eq!(result.stdout, "", "{command}");
        assert_eq!(result.stderr, stderr, "{command}");
        assert_eq!(
            safe_bash_rust::commands::virtual_clock_elapsed_ms(),
            0.0,
            "{command}"
        );
        assert!(!result.used_typescript_bridge, "{command}");
    }
}

#[test]
fn sleep_unbounded_prefix_diagnoses_only_invalid_operands() {
    // Recorded GNU coreutils 9.7-3 C-locale output. No native command in CI.
    for duration in ["+Infinity", "1e999"] {
        let result = shell().exec(&format!("sleep '{duration}' bad")).unwrap();
        assert_eq!(result.exit_code, 1, "{duration}");
        assert_eq!(result.stdout, "", "{duration}");
        assert_eq!(
            result.stderr,
            "sleep: invalid time interval 'bad'\nTry 'sleep --help' for more information.\n",
            "{duration}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn sleep_validates_every_operand_before_advancing_time() {
    for operands in [
        "bad +Infinity worse 1e999",
        "2 bad 0 worse",
        "bad 2 worse",
        "bad 0 worse 2",
    ] {
        let result = shell()
            .exec(&format!("timeout 1 sleep {operands}"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{operands}");
        assert_eq!(result.stdout, "", "{operands}");
        assert_eq!(
            result.stderr,
            "sleep: invalid time interval 'bad'\nsleep: invalid time interval 'worse'\nTry 'sleep --help' for more information.\n",
            "{operands}"
        );
        assert_eq!(
            safe_bash_rust::commands::virtual_clock_elapsed_ms(),
            0.0,
            "{operands}"
        );
    }
}

#[test]
fn sleep_unbounded_spellings_preserve_timeout_preemption() {
    for duration in [
        "inf",
        "+inf",
        "infinity",
        "+Infinity",
        "INFd",
        " \t\n\r\u{b}\u{c}+Infinitys",
        "infinitym",
        "Infh",
        "1e999",
        "0x1p999999999999999999999999999999999999999",
        "9007199254741",
        "9007199254740.991' '.001",
    ] {
        let result = shell()
            .exec(&format!(
                "timeout 0.1 sh -c \"sleep '{duration}'; echo late\""
            ))
            .unwrap();
        assert_eq!(result.exit_code, 124, "{duration}: {result:?}");
        assert_eq!(result.stdout, "", "{duration}");
        assert_eq!(result.stderr, "", "{duration}");
    }
}

#[test]
fn sleep_rejects_malformed_and_negative_unbounded_operands() {
    for duration in [
        "-inf",
        "-Infinity",
        "-1e999",
        "-0x1p999",
        "NaN",
        "infsuffix",
        "InfinityS",
        "Infinity ",
        "\u{a0}inf",
        "1e999bad",
        "0x1p999bad",
    ] {
        let result = shell().exec(&format!("sleep -- '{duration}'")).unwrap();
        assert_eq!(result.exit_code, 1, "{duration}");
        assert_eq!(result.stdout, "", "{duration}");
        assert!(
            result.stderr.starts_with("sleep: invalid time interval '"),
            "{result:?}"
        );
        assert!(
            result
                .stderr
                .ends_with("Try 'sleep --help' for more information.\n")
        );
    }
}

#[test]
fn sleep_unbounded_background_waits_remain_cancellable() {
    use safe_bash_rust::{AgentRunCommandRequest, PoeAgentShellHost, PoeAgentShellOptions};

    for duration in ["+Infinity", "1e999", "0x1p999"] {
        let mut host = PoeAgentShellHost::new(
            Arc::new(MemoryVfs::new().fuse()),
            PoeAgentShellOptions::default(),
        );
        let handle = host
            .run_command(AgentRunCommandRequest {
                command: format!("sleep '{duration}'; touch /late"),
                run_in_background: true,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(host.read_background(&handle).unwrap().status, "running");
        host.kill_background(&handle).unwrap();
        assert_eq!(host.read_background(&handle).unwrap().exit_code, Some(143));
        host.run_command(AgentRunCommandRequest {
            command: "test ! -e /late".into(),
            ..Default::default()
        })
        .unwrap();
    }
}
