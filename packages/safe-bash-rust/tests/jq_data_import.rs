use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/tests/modules".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec(
            r#"mkdir -p /tests/modules/nested;
        printf '%s' '{"this":"is a test","that":"is too"}' > data.json;
        printf '%s' '1 true null {"x":2}' > values.json;
        touch empty.json;
        printf '%s' '{' > invalid.json;
        printf '%s' 'def value: "code";' > data.jq;
        printf '%s' '[42]' > nested/data.json;
        printf '%s' 'import "data" as $d {search:"."}; def value: $d::d;' > nested/outer.jq"#,
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    shell
}

#[test]
fn data_imports_match_recorded_jq_expectations() {
    let mut shell = shell();
    // The first two expectations are recorded from jq 1.8.2. All fixtures are
    // in memory; these regressions never execute a native reference binary.
    for (filter, stdout) in [
        (
            r#"import "data" as $d; $d"#,
            "[{\"this\":\"is a test\",\"that\":\"is too\"}]\n",
        ),
        (
            r#"import "data" as $d; $d::d"#,
            "[{\"this\":\"is a test\",\"that\":\"is too\"}]\n",
        ),
        (r#"import "values" as $v; $v"#, "[1,true,null,{\"x\":2}]\n"),
        (r#"import "empty" as $e; $e::e"#, "[]\n"),
        (
            r#"import "values" as $v; $v :: v"#,
            "[1,true,null,{\"x\":2}]\n",
        ),
        (
            "import \"values\" as $v; $v # namespace\n :: v",
            "[1,true,null,{\"x\":2}]\n",
        ),
        (
            r#"import "data" as code; import "values" as $v; [code::value, $v::v[3].x]"#,
            "[\"code\",2]\n",
        ),
        (r#"import "data" as $d {search:"nested"}; $d[0]"#, "[42]\n"),
        (r#"import "nested/outer" as o; o::value"#, "[[42]]\n"),
        (
            r#"import "values" as $v; def values: $v::v; values"#,
            "[1,true,null,{\"x\":2}]\n",
        ),
    ] {
        let result = shell
            .exec_with_options(
                &format!("jq -L /tests/modules -c '{filter}'"),
                ExecOptions {
                    stdin: Some("null".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, stdout, ""),
            "{filter}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn data_import_errors_do_not_publish_output() {
    let mut shell = shell();
    for (filter, code, diagnostic) in [
        (
            r#"import "missing" as $d; $d"#,
            3,
            "module not found: missing",
        ),
        (r#"import "../data" as $d; $d"#, 3, "invalid module path"),
        (
            r#"import "invalid" as $d; $d"#,
            5,
            "parse error: Unfinished JSON term at EOF at line 1, column 1",
        ),
    ] {
        let result = shell
            .exec(&format!("jq -L /tests/modules -nc '{filter}'"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (code, "", format!("jq: {diagnostic}\n").as_str()),
            "{filter}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn data_imports_preserve_resource_limits() {
    for limits in [
        ShellLimits {
            max_source_bytes: 128,
            ..Default::default()
        },
        ShellLimits {
            max_input_bytes: 128,
            ..Default::default()
        },
        ShellLimits {
            max_memory_bytes: 128,
            ..Default::default()
        },
    ] {
        let mut shell = shell();
        let setup = shell
            .exec(&format!(
                "printf '%s' '\"{}\"' > large.json",
                "x".repeat(256)
            ))
            .unwrap();
        assert_eq!(setup.exit_code, 0);
        let source_limit = limits.max_source_bytes == 128;
        let resource = if limits.max_input_bytes == 128 {
            "maxInputBytes"
        } else {
            "maxMemoryBytes"
        };
        shell.set_limits(limits);
        let result = shell.exec(r#"jq -L /tests/modules -nc 'import "large" as $d; $d'"#);
        if source_limit {
            let result = result.unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (5, "", "jq: maxSourceBytes limit exceeded\n")
            );
            assert!(!result.used_typescript_bridge);
        } else {
            assert_eq!(
                result.unwrap_err(),
                format!("Execution aborted: Shell limit exceeded: {resource} (128)")
            );
        }
    }
}

#[test]
fn data_imports_share_the_module_source_budget() {
    let mut shell = shell();
    let data = format!("\"{}\"", "x".repeat(64));
    let setup = shell
        .exec(&format!("printf '%s' '{data}' > values.json"))
        .unwrap();
    assert_eq!(setup.exit_code, 0);
    let filter = r#"import "values" as $a; import "values" as $b; [$a, $b]"#;
    // Each file fits separately; both files plus the program exceed the budget.
    shell.set_limits(ShellLimits {
        max_source_bytes: filter.len() + data.len(),
        ..Default::default()
    });
    let result = shell
        .exec(&format!("jq -L /tests/modules -nc '{filter}'"))
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (5, "", "jq: maxSourceBytes limit exceeded\n")
    );
}
