use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            cwd: Some("/".into()),
            ..Default::default()
        },
    );
    let setup = shell
        .exec("mkdir /workspace; cd /workspace; touch file")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    shell
}

// GNU coreutils 9.7/9.10 reports relative-directory setup failures even with
// -q. Keep the native runtime's diagnostic spelling, stdout bytes and status.
#[test]
fn quiet_still_reports_invalid_relative_directories() {
    let mut shell = shell();
    for option in ["--relative-to", "--relative-base"] {
        for quiet in ["", "-q", "--quiet"] {
            for (mode, path) in [("", "absent/child"), ("-e", "missing")] {
                let script = format!("realpath {quiet} {mode} {option}={path} file");
                let result = shell.exec(&script).unwrap();
                assert_eq!(result.exit_code, 1, "{script}: {result:?}");
                assert_eq!(result.stdout, "", "{script}");
                assert_eq!(
                    result.stderr,
                    format!(
                        "realpath: ENOENT: no such file or directory, realpath '/workspace/{path}'\n"
                    ),
                    "{script}"
                );
            }
        }
    }
    // Exercise --relative-to failing after a valid --relative-base.
    let result = shell
        .exec("realpath -q -e --relative-base=. --relative-to=missing file")
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "");
    assert_eq!(
        result.stderr,
        "realpath: ENOENT: no such file or directory, realpath '/workspace/missing'\n"
    );
}

#[test]
fn quiet_operand_failures_stay_silent_and_continue() {
    let mut shell = shell();
    for quiet in ["-q", "--quiet"] {
        for operand in ["missing", "''"] {
            let result = shell
                .exec(&format!("realpath {quiet} -e {operand}"))
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (1, "", "")
            );
            let result = shell
                .exec(&format!(
                    "realpath {quiet} -e --relative-to=. {operand} file"
                ))
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (1, "file\n", "")
            );
        }
    }
}

#[test]
fn quiet_valid_relative_directories_succeed() {
    let mut shell = shell();
    for (script, expected) in [
        ("realpath -q -e --relative-to=. file", "file\n"),
        ("realpath -q -e --relative-base=. file", "file\n"),
        (
            "realpath -q -e --relative-base=. --relative-to=. file",
            "file\n",
        ),
        (
            "realpath -q -m --relative-to=absent/child file",
            "../../file\n",
        ),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{script}"
        );
    }
}
