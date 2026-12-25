use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn caught_index_errors_preserve_the_offending_index() {
    // Recorded jq 1.8.2 expectations; no reference process runs in tests.
    for (input, filter, expected) in [
        (
            "[0,1,2,3]",
            r#"[.[] | try if . == 0 then error("foo") elif . == 1 then .a elif . == 2 then empty else . end catch .]"#,
            r#"["foo","Cannot index number with string (\"a\")",3]"#,
        ),
        (
            "[]",
            "try 0[implode] catch .",
            r#""Cannot index number with string (\"\")""#,
        ),
        (
            r#""abc""#,
            "try .[1.5] catch .",
            r#""Cannot index string with number (1.5)""#,
        ),
        (
            "{}",
            "try .[1] catch .",
            r#""Cannot index object with number (1)""#,
        ),
        (
            "{}",
            "try .[nan] catch .",
            r#""Cannot index object with number""#,
        ),
        (
            "[]",
            "try .[true] catch .",
            r#""Cannot index array with boolean""#,
        ),
        (
            "[10,20,30]",
            "[.[1.5], .[-1], .[9], .[nan]]",
            "[20,30,null,null]",
        ),
        (r#"{"a":5}"#, "[.a, .missing]", "[5,null]"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!("printf %s '{input}' | jq -c '{filter}'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input} | {filter}: {result:?}");
        assert_eq!(result.stdout, format!("{expected}\n"), "{input} | {filter}");
        assert_eq!(result.stderr, "", "{input} | {filter}");
        assert!(!result.used_typescript_bridge, "{input} | {filter}");
    }
}
