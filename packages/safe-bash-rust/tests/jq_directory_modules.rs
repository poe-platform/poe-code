use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell(setup: &str) -> Shell {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec(setup).unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    shell
}

#[test]
fn directory_import_and_include_match_recorded_jq_results() {
    let mut shell = shell(
        r#"mkdir -p /tests/modules/b /tests/modules/c /tests/modules/b/c;
        printf '%s' 'def a: "b"; def b: "c";' > /tests/modules/b/b.jq;
        printf '%s' 'def meh: "meh";' > /tests/modules/c/d.jq;
        printf '%s' 'def value: 1;' > /tests/modules/b/c/b.jq"#,
    );
    // Recorded native jq 1.8.2 results; no reference executable runs in CI.
    for (filter, stdout) in [
        (r#"import "b" as m; [m::a,m::b]"#, "[\"b\",\"c\"]\n"),
        (r#"include "b"; a"#, "\"b\"\n"),
        (r#"import "c/d" as m; m::meh"#, "\"meh\"\n"),
        (r#"import "b/c/b" as m; m::value"#, "1\n"),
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
fn explicit_repeated_components_match_recorded_jq_error() {
    let mut shell = shell(
        r#"mkdir -p /tests/modules/b /tests/modules/c/b;
        printf '%s' 'def a: "b"; def b: "c";' > /tests/modules/b/b.jq;
        printf '%s' 'invalid module contents' > /tests/modules/c/b/b.jq;
        printf '%s' '[1]' > /tests/modules/b/b.json"#,
    );
    // Recorded native jq 1.8.2 diagnostic. Reject the name before reading or
    // parsing a module, whether it exists, is missing, or has invalid contents.
    for (filter, path) in [
        (r#"import "b/b" as m; [m::a,m::b]"#, "b/b"),
        (r#"include "b/b"; a"#, "b/b"),
        (r#"import "b/\u0062" as m; m::a"#, "b/b"),
        (r#"import "c/b/b" as m; ."#, "c/b/b"),
        (r#"import "missing/missing" as m; ."#, "missing/missing"),
        (r#"import "b/b" as $m; $m"#, "b/b"),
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
            (3, "", format!("jq: error: module names must not have equal consecutive components: {path}\n\njq: 1 compile error\n").as_str()),
            "{filter}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn repeated_components_are_rejected_before_reading_module_contents() {
    let mut shell = shell(&format!(
        "mkdir -p /modules/b; printf '%s' 'def value: 1; #{}' > /modules/b/b.jq",
        "x".repeat(256)
    ));
    shell.set_limits(ShellLimits {
        max_source_bytes: 128,
        ..Default::default()
    });
    let result = shell
        .exec(r#"jq -L /modules -nc 'import "b/b" as m; m::value'"#)
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (
            3,
            "",
            "jq: error: module names must not have equal consecutive components: b/b\n\njq: 1 compile error\n"
        )
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn directory_lookup_preserves_flat_and_search_root_precedence() {
    let mut shell = shell(
        r#"mkdir -p /first/b /second /first/nested/b;
        printf '%s' 'def value: "directory";' > /first/b/b.jq;
        printf '%s' 'def value: "flat";' > /first/b.jq;
        printf '%s' 'def value: "second";' > /second/b.jq;
        printf '%s' 'def value: "nested";' > /first/nested/b/b.jq"#,
    );
    for (setup, name, stdout) in [
        (":", "b", "\"flat\"\n"),
        ("rm /first/b.jq", "b", "\"directory\"\n"),
        (":", "nested/b", "\"nested\"\n"),
    ] {
        assert_eq!(shell.exec(setup).unwrap().exit_code, 0);
        let result = shell
            .exec(&format!(
                "jq -L /first -L /second -nc 'include \"{name}\"; value'"
            ))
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
fn directory_modules_preserve_source_and_read_limits() {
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
        let mut shell = shell(&format!(
            "mkdir -p /modules/b; printf '%s' 'def value: 1; #{}' > /modules/b/b.jq",
            "x".repeat(256)
        ));
        let source_limit = limits.max_source_bytes == 128;
        let resource = if limits.max_input_bytes == 128 {
            "maxInputBytes"
        } else {
            "maxMemoryBytes"
        };
        shell.set_limits(limits);
        let result = shell.exec(r#"jq -L /modules -nc 'include "b"; value'"#);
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
fn directory_modules_share_the_source_budget() {
    let source = format!("def value: 1; #{}", "x".repeat(64));
    let mut shell = shell(&format!(
        "mkdir -p /modules/b; printf '%s' '{source}' > /modules/b/b.jq"
    ));
    let filter = r#"import "b" as a; import "b" as b; [a::value, b::value]"#;
    shell.set_limits(ShellLimits {
        max_source_bytes: filter.len() + source.len(),
        ..Default::default()
    });
    let result = shell
        .exec(&format!("jq -L /modules -nc '{filter}'"))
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

#[test]
fn directory_modules_preserve_cycle_and_depth_checks() {
    let mut setup = String::from(
        "mkdir -p /modules/loop; printf '%s' 'include \"loop\";' > /modules/loop/loop.jq;",
    );
    for i in 0..128 {
        setup.push_str(&format!(
            "mkdir -p /modules/m{i}; printf '%s' 'include \"m{}\";' > /modules/m{i}/m{i}.jq;",
            i + 1
        ));
    }
    let mut shell = shell(&setup);
    for (name, diagnostic) in [
        ("loop", "module dependency cycle: loop"),
        ("m0", "maxAstDepth limit exceeded"),
        ("missing", "module not found: missing"),
    ] {
        let result = shell
            .exec(&format!("jq -L /modules -nc 'include \"{name}\"; .'"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (3, "", format!("jq: {diagnostic}\n").as_str())
        );
        assert!(!result.used_typescript_bridge);
    }
}
