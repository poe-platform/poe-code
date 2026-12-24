use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn missing_assignment_operand_matches_native_yq() {
    // Recorded with Mike Farah yq 4.53.3 and 4.54.3: `.a =` on `a: 1\n`.
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for expression in [
        ".a =",
        ".a =   ",
        ".a = # missing",
        "(.a =)",
        "[.a =]",
        ".a = | .",
        ".a =, .",
    ] {
        let result = shell
            .exec(&format!("printf 'a: 1\\n' | yq '{expression}'"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (1, "", "Error: '=' expects 2 args but there is 1\n"),
            "{expression}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn missing_assignment_operand_is_rejected_before_output_or_writes() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.exec("printf 'a: 1\\n' > /data.yaml").unwrap();
    for command in [
        "yq -i '.a =' /data.yaml",
        "yq eval-all '.a =' /data.yaml",
        "yq '., (.a =)' /data.yaml",
        "yq 'select(false) | (.a =)' /data.yaml",
        "yq -s '.a =' . /data.yaml",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (1, "", "Error: '=' expects 2 args but there is 1\n"),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("cat /data.yaml").unwrap().stdout, "a: 1\n");
    }
}

#[test]
fn assignment_operands_and_quoted_equals_remain_valid() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (expression, expected) in [
        (".a = 2", "a: 2\n"),
        (".a = .", "a:\n  a: 1\n"),
        (".a = \"\"", "a: \"\"\n"),
        (".a = []", "a: []\n"),
        (".a = {}", "a: {}\n"),
        (".a = (2)", "a: 2\n"),
        (".a = # value on next line\n2", "a: 2\n"),
        ("\"=\"", "=\n"),
    ] {
        let result = shell
            .exec(&format!("printf 'a: 1\\n' | yq '{expression}'"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{expression}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
