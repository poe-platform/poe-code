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
            r#"mkdir -p /tests/modules/c;
        printf '%s' 'def meh: "meh";' > /tests/modules/c/d.jq;
        printf '%s' 'def meh: "fallback";' > /tests/modules/d.jq;
        printf '%s' 'include "d" {search:"."}; def value: meh;' > /tests/modules/c/outer.jq"#,
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    shell
}

#[test]
fn module_search_matches_recorded_jq_expectations() {
    let mut shell = shell();
    // Compact recorded jq 1.8.2 expectations, using only an in-memory filesystem.
    // No reference executable is launched by these tests.
    for (options, filter, stdout) in [
        (
            "-L /tests/modules",
            r#"import "d" as d {search:"/tests/modules/c"}; d::meh"#,
            "\"meh\"\n",
        ),
        (
            "-L /tests/modules",
            r#"import "c/d" as d; d::meh"#,
            "\"meh\"\n",
        ),
        (
            "-L /tests/modules",
            r#"include "d" {search:["missing","c"], note:{ok:true}}; meh"#,
            "\"meh\"\n",
        ),
        (
            "-L /tests/modules",
            r#"include "d" {search:"missing"}; meh"#,
            "\"fallback\"\n",
        ),
        (
            "-L /tests/modules",
            r#"include "d" {description:"unused"}; meh"#,
            "\"fallback\"\n",
        ),
        (
            "-L /tests/modules",
            "include \"d\" {search: # comment\n \"c\", note:[-1,null,false,\"} ;\"]}; meh",
            "\"meh\"\n",
        ),
        (
            "",
            r#"import "d" as d {"search":"/tests/modules/\u0063"}; d::meh"#,
            "\"meh\"\n",
        ),
        (
            "-L /tests/modules",
            r#"import "c/outer" as o; o::value"#,
            "\"meh\"\n",
        ),
    ] {
        let result = shell
            .exec_with_options(
                &format!("jq {options} -c '{filter}'"),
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
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}

#[test]
fn metadata_diagnostics_do_not_publish_output() {
    let mut shell = shell();
    for (filter, diagnostic) in [
        (
            r#"include "absent" {search:"/usr/lib/jq"}; ."#,
            "module not found: absent",
        ),
        (r#"include "../d" {search:"c"}; ."#, "invalid module path"),
        (
            r#"include "d" {search:env}; ."#,
            "module metadata must be constant",
        ),
        (
            r#"include "d" {search:"\(env)"}; ."#,
            "module metadata must be constant",
        ),
        (
            r#"include "d" {search:["c"}; ."#,
            "module metadata must be constant",
        ),
        (
            r#"include "d" {search:"c"} ."#,
            "module directive requires ';'",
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
            (3, "", format!("jq: {diagnostic}\n").as_str()),
            "{filter}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn metadata_preserves_module_source_and_cycle_limits() {
    let mut shell = shell();
    let setup = shell
        .exec(r#"printf '%s' 'include "loop" {search:"."};' > /tests/modules/c/loop.jq"#)
        .unwrap();
    assert_eq!(setup.exit_code, 0);
    let result = shell
        .exec(r#"jq -L /tests/modules -nc 'include "loop" {search:"c"}; .'"#)
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (3, "", "jq: module dependency cycle: loop\n")
    );

    let filter = r#"import "d" as d {search:"c"}; d::meh"#;
    let setup = shell
        .exec(&format!(
            "printf '%s' '#{}' >> /tests/modules/c/d.jq",
            "x".repeat(256)
        ))
        .unwrap();
    assert_eq!(setup.exit_code, 0);
    shell.set_limits(ShellLimits {
        max_source_bytes: 128,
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
    assert!(!result.used_typescript_bridge);
}

#[test]
fn metadata_nesting_is_bounded() {
    let mut shell = shell();
    let filter = format!(
        "include \"d\" {{note:{}0{},search:\"c\"}}; meh",
        "[".repeat(128),
        "]".repeat(128)
    );
    let result = shell
        .exec(&format!("jq -L /tests/modules -nc '{filter}'"))
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (3, "", "jq: maxAstDepth limit exceeded\n")
    );
    assert!(!result.used_typescript_bridge);
}
