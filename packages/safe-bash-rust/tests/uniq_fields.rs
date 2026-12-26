use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn field_skipping_stops_at_the_end_of_each_record() {
    const CHILD: &str = "SAFE_BASH_UNIQ_FIELDS_CHILD";
    if std::env::var_os(CHILD).is_some() {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        // Recorded complete outputs; no host uniq dependency. usize::MAX makes
        // looping over the requested count infeasible even on tiny records.
        for (input, expected) in [
            ("", ["", "", "", ""]),
            ("\n\n", ["\n", "\n", "\n", "\n"]),
            (" \n\t\n \t\n", [" \n\t\n \t\n", " \n", " \n", " \n"]),
            ("A\nB\nC\n", ["A\nB\nC\n", "A\n", "A\n", "A\n"]),
            (
                "A one\nB one\nC two\n",
                [
                    "A one\nB one\nC two\n",
                    "A one\nC two\n",
                    "A one\n",
                    "A one\n",
                ],
            ),
            (
                "A one \nB one\t\nC two \n",
                [
                    "A one \nB one\t\nC two \n",
                    "A one \nB one\t\nC two \n",
                    "A one \nB one\t\nC two \n",
                    "A one \n",
                ],
            ),
            (
                "\tA\tone\n B\tone\nC\ttwo\n",
                [
                    "\tA\tone\n B\tone\nC\ttwo\n",
                    "\tA\tone\nC\ttwo\n",
                    "\tA\tone\n",
                    "\tA\tone\n",
                ],
            ),
            ("\nA\nB one\n", ["\nA\nB one\n", "\nB one\n", "\n", "\n"]),
        ] {
            for (count, expected) in [
                (0, expected[0]),
                (1, expected[1]),
                (2, expected[2]),
                (3, expected[3]),
                (1_000, expected[3]),
                (1_000_000, expected[3]),
                (usize::MAX, expected[3]),
            ] {
                for locale in ["C", "C.UTF-8"] {
                    let command = format!("LC_ALL={locale} uniq -f {count}");
                    let result = shell
                        .exec_with_options(
                            &command,
                            ExecOptions {
                                stdin: Some(input.into()),
                                ..ExecOptions::default()
                            },
                        )
                        .unwrap();
                    assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
                    assert_eq!(result.stderr, "", "{command}");
                    assert_eq!(result.stdout, expected, "{command}: {input:?}");
                    assert!(!result.used_typescript_bridge);
                }
            }
        }
        return;
    }

    // Kill a regressed skip loop rather than hanging the test runner. This is
    // a termination guard, not a throughput or elapsed-time speedup assertion.
    let mut child = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "field_skipping_stops_at_the_end_of_each_record",
            "--nocapture",
        ])
        .env(CHILD, "1")
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let start = std::time::Instant::now();
    let mut timed_out = false;
    while child.try_wait().unwrap().is_none() {
        if start.elapsed() > std::time::Duration::from_secs(10) {
            timed_out = true;
            child.kill().unwrap();
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    let output = child.wait_with_output().unwrap();
    assert!(
        !timed_out && output.status.success(),
        "field skipping failed ({}, timeout={timed_out}): {}{}",
        output.status,
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn field_skipping_preserves_character_windows_and_case_folding() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    for (locale, flags, input, expected) in [
        ("C", "-s 2 -w 1", "x 😀a\nx 😀b\n", "x 😀a\n"),
        ("C.UTF-8", "-s 2 -w 1", "x 😀a\nx 😀b\n", "x 😀a\nx 😀b\n"),
        (
            "C",
            "-s 1 -w 1 -i",
            "x Alpha\ny apple\nz Beta\n",
            "x Alpha\nz Beta\n",
        ),
        (
            "C.UTF-8",
            "-s 1 -w 1 -i",
            "x Alpha\ny apple\nz Beta\n",
            "x Alpha\nz Beta\n",
        ),
        ("C", "-s 20 -w 2 -i", "x A\ny B\n", "x A\n"),
        ("C.UTF-8", "-s 20 -w 2 -i", "x A\ny B\n", "x A\n"),
    ] {
        let command = format!("LC_ALL={locale} uniq -f 1 {flags}");
        let result = shell
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: Some(input.into()),
                    ..ExecOptions::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{command}");
        assert_eq!(result.stdout, expected, "{command}");
        assert!(!result.used_typescript_bridge);
    }
}
