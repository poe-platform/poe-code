use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec(
            r#"mkdir -p /tests/modules;
        printf '%s' 'def e: 3;' > /tests/modules/shadow2.jq"#,
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    shell
}

#[test]
fn modulemeta_matches_recorded_native_jq() {
    let mut shell = shell();
    // Recorded jq 1.8.2 expectations. Only the in-memory filesystem is used.
    for (filter, stdout) in [
        ("modulemeta", "{\"deps\":[],\"defs\":[\"e/0\"]}\n"),
        (r#"import "shadow2" as s; s::e"#, "3\n"),
        (r#"builtins | index("modulemeta/0") != null"#, "true\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("jq -L /tests/modules -c '{filter}'"),
                ExecOptions {
                    stdin: Some("\"shadow2\"".into()),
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
fn modulemeta_preserves_source_and_read_limits() {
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
        assert_eq!(
            shell
                .exec(&format!(
                    "printf '%s' '#{}' >> /tests/modules/shadow2.jq",
                    "x".repeat(256)
                ))
                .unwrap()
                .exit_code,
            0
        );
        let source_limit = limits.max_source_bytes == 128;
        let resource = if limits.max_input_bytes == 128 {
            "maxInputBytes"
        } else {
            "maxMemoryBytes"
        };
        shell.set_limits(limits);
        let result = shell.exec(r#"jq -L /tests/modules -nc '"shadow2" | modulemeta'"#);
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
        } else {
            assert_eq!(
                result.unwrap_err(),
                format!("Execution aborted: Shell limit exceeded: {resource} (128)")
            );
        }
    }
}

#[test]
fn modulemeta_inspects_declarations_without_loading_dependencies() {
    let mut shell = shell();
    // Metadata and dependency shape recorded in the existing jq module corpus.
    let setup = shell.exec(r#"printf '%s' 'module {description:"demo"}; import "missing" as m {search:"lib", note:1}; import "data" as $d; include "inc"; def z: m::f; def a($x): $d::d;' > /tests/modules/meta.jq"#).unwrap();
    assert_eq!(setup.exit_code, 0);
    let result = shell
        .exec(r#"jq -L /tests/modules -nc '"meta" | modulemeta'"#)
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (
            0,
            "{\"description\":\"demo\",\"deps\":[{\"search\":\"lib\",\"note\":1,\"as\":\"m\",\"is_data\":false,\"relpath\":\"missing\"},{\"as\":\"d\",\"is_data\":true,\"relpath\":\"data\"},{\"is_data\":false,\"relpath\":\"inc\"}],\"defs\":[\"z/0\",\"a/1\"]}\n",
            ""
        )
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn modulemeta_preserves_definition_order_and_arity_without_running_bodies() {
    let mut shell = shell();
    let setup = shell.exec(r#"printf '%s' 'module {description:"demo",deps:null,defs:null}; def z: def inner: error("unused"); 1; def a($x; f): $x | f;' > /tests/modules/defs.jq"#).unwrap();
    assert_eq!(setup.exit_code, 0);
    for (filter, stdout) in [
        (
            r#""defs" | modulemeta"#,
            "{\"description\":\"demo\",\"deps\":[],\"defs\":[\"z/0\",\"a/2\"]}\n",
        ),
        (r#"import "defs" as d; d::a(d::z; . + 1)"#, "2\n"),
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
            (0, stdout, "")
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn modulemeta_errors_are_catchable() {
    let mut shell = shell();
    for (input, message) in [
        ("null", "modulemeta input module name must be a string"),
        ("42", "modulemeta input module name must be a string"),
        (r#""missing""#, "module not found: missing"),
        (r#""../shadow2""#, "invalid module path"),
    ] {
        let result = shell
            .exec(&format!(
                "jq -L /tests/modules -nc '{input} | try modulemeta catch .'"
            ))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, format!("\"{message}\"\n").as_str(), "")
        );
    }
}

#[test]
fn modulemeta_shares_source_budget_with_imports_and_other_calls() {
    for filter in [
        r#"["shadow2", "shadow2"] | map(modulemeta)"#,
        r#"import "shadow2" as s; "shadow2" | modulemeta"#,
    ] {
        let mut shell = shell();
        let source = format!("def e: 3; #{}", "x".repeat(64));
        assert_eq!(
            shell
                .exec(&format!(
                    "printf '%s' '{source}' > /tests/modules/shadow2.jq"
                ))
                .unwrap()
                .exit_code,
            0
        );
        shell.set_limits(ShellLimits {
            max_source_bytes: filter.len() + source.len(),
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
}
