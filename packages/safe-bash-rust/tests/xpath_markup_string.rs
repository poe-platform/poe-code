use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn xpath_markup_string_values() {
    for (xml, query, expected) in [
        (
            r#"<r><!--memo--></r>"#,
            r#"count(/r[.//. = "memo"])"#,
            r#"1"#,
        ),
        (
            r#"<r><?pi body?></r>"#,
            r#"count(/r[.//. = "body"])"#,
            r#"1"#,
        ),
        (
            r#"<r><!--mémo 🚲--></r>"#,
            r#"count(/r[.//. = "mémo 🚲"])"#,
            r#"1"#,
        ),
        (
            r#"<r><?pi body  tail?></r>"#,
            r#"count(/r[.//. = "body  tail"])"#,
            r#"1"#,
        ),
        (
            r#"<r>A<!--memo--><?pi body?>B</r>"#,
            r#"string(/r)"#,
            r#"AB"#,
        ),
        (
            r#"<r><a>body</a></r>"#,
            r#"count(/r[.//. = "body"])"#,
            r#"1"#,
        ),
        (
            r#"<r><!--mémo 🚲--></r>"#,
            r#"string((/r//.)[2])"#,
            r#"mémo 🚲"#,
        ),
        (
            r#"<r><?pi body  tail ?></r>"#,
            r#"string((/r//.)[2])"#,
            r#"body  tail "#,
        ),
        (r#"<r><!----></r>"#, r#"string((/r//.)[2])"#, r#""#),
        (r#"<r><?pi?></r>"#, r#"string((/r//.)[2])"#, r#""#),
        (
            r#"<r>A<!--memo--><?pi body?>B</r>"#,
            r#"string((//.)[1])"#,
            r#"AB"#,
        ),
        (
            r#"<r><?pi body?></r>"#,
            r#"string((//.)[name()="pi"])"#,
            r#"body"#,
        ),
        (
            r#"<r><?pi   body  tail ?></r>"#,
            r#"string((/r//.)[2])"#,
            r#"body  tail "#,
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!("printf %s '{xml}' | xmllint --xpath '{query}' -"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, format!("{expected}\n"), "{xml} {query}");
    }
}
