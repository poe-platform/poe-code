use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn jq_iterables_selects_only_arrays_and_objects_without_fallback() {
    // Recorded jq 1.8.2 expectations; tests never invoke a reference executable.
    for (input, filter, expected) in [
        ("[1,[],{},null]", "[.[] | iterables]", "[[],{}]\n"),
        (
            r#"[false,{},0,[1],"",null,{"a":2},true,[],"text"]"#,
            "[.[] | iterables]",
            "[{},[1],{\"a\":2},[]]\n",
        ),
        (
            r#"false {} 0 [1] "" null {"a":2} true [] "text""#,
            "iterables",
            "{}\n[1]\n{\"a\":2}\n[]\n",
        ),
        ("[]", "iterables", "[]\n"),
        ("{}", "iterables", "{}\n"),
        (r#"null false true 0 1 "" "text""#, "iterables", ""),
        ("[null,false,1,\"text\"]", "[.[] | iterables]", "[]\n"),
        ("[1,[],{},null]", "path(.[] | iterables)", "[1]\n[2]\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("jq -c '{filter}'"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..ExecOptions::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input} | {filter}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{input} | {filter}");
        assert_eq!(result.stderr, "", "{input} | {filter}");
        assert!(!result.used_typescript_bridge, "{input} | {filter}");
    }
}
