use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::collections::BTreeMap;
use std::sync::Arc;

#[test]
fn last_matches_recorded_jq_1_8_2() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (filter, input, expected) in [
        ("[first(empty), last(empty), nth(5; empty)]", "null", "[]\n"),
        ("last(empty)", "null", ""),
        ("last(.[])", "[]", ""),
        ("last(.[] | select(. > 5))", "[1,2]", ""),
        ("last(.[])", "[1,null]", "null\n"),
        ("last(.[])", "[1,false]", "false\n"),
        ("last(.[])", "[1,0]", "0\n"),
        ("last(.[])", "[1,2,3]", "3\n"),
        ("last", "[]", "null\n"),
        ("last", "[1,2,3]", "3\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("jq -c '{filter}'"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input} | {filter}: {result:?}");
        assert_eq!(result.stdout, expected, "{input} | {filter}");
        assert_eq!(result.stderr, "", "{input} | {filter}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn first_selects_only_the_first_element_path() {
    for (input, filter, expected) in [
        ("[1,2]", "pick(first)", "[1]\n"),
        ("[]", "pick(first)", "[null]\n"),
        ("null", "pick(first)", "[null]\n"),
        ("[[1,2],[3,4]]", "pick(first | first)", "[[1]]\n"),
        ("[1,2]", "path(first)", "[0]\n"),
        ("[1,2]", "first = 9", "[9,2]\n"),
    ] {
        let result = run(input, filter);
        assert_eq!(result.exit_code, 0, "{input} {filter}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{input} {filter}");
        assert_eq!(result.stderr, "", "{input} {filter}");
    }
}

#[test]
fn first_rejects_inputs_that_cannot_be_indexed_by_number() {
    for input in ["{}", "3", "true", "\"abc\""] {
        let result = run(input, "pick(first)");
        assert_eq!(result.exit_code, 5, "{input}: {}", result.stderr);
        assert_eq!(result.stdout, "", "{input}");
        assert!(result.stderr.contains("Cannot index"), "{}", result.stderr);
    }
}

fn run(input: &str, filter: &str) -> safe_bash_rust::ExecOutput {
    let (mut shell, _) = Shell::with_memory_fs();
    shell
        .exec_with_options(
            &format!("printf %s '{input}' | jq -c '{filter}'"),
            ExecOptions {
                cwd: Some("/".into()),
                env: BTreeMap::from([("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())]),
                ..Default::default()
            },
        )
        .unwrap()
}
