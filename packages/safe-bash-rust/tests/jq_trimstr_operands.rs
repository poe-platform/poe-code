use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn trimstr_operands_match_jq_1_8_2_without_fallback() {
    // Recorded jq 1.8.2 behavior; older jq versions passed non-string operands through.
    for (name, predicate, first) in [
        ("ltrimstr", "startswith", "i"),
        ("rtrimstr", "endswith", "hi"),
    ] {
        let error = format!("{predicate}() requires string inputs");
        for (filter, expected) in [
            (
                format!(
                    r#"[["hi",1],[1,"hi"],["hi","hi"],[1,1]] | .[] as [$x,$y] | try ["ok",($x | {name}($y))] catch ["ko",.]"#
                ),
                format!(
                    "[\"ko\",\"{error}\"]\n[\"ko\",\"{error}\"]\n[\"ok\",\"\"]\n[\"ko\",\"{error}\"]\n"
                ),
            ),
            (
                format!(r#"(null,false,42,[],{{}}) | try {name}("") catch ."#),
                format!("\"{error}\"\n").repeat(5),
            ),
            (
                format!(r#""hi" | (null,false,42,[],{{}}) as $p | try {name}($p) catch ."#),
                format!("\"{error}\"\n").repeat(5),
            ),
            (
                format!(r#""hi" | {name}(("","x","hi"))"#),
                "\"hi\"\n\"hi\"\n\"\"\n".to_owned(),
            ),
            (
                format!(r#""hi" | [try {name}(("h",1,"i")) catch .]"#),
                format!("[\"{first}\",\"{error}\"]\n"),
            ),
            (format!("1 | [{name}(empty)]"), "[]\n".to_owned()),
            (
                format!(r#""hi" | first({name}(("hi",error("unused"))))"#),
                "\"\"\n".to_owned(),
            ),
        ] {
            let mut shell = Shell::new(
                Arc::new(MemoryVfs::new().fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..ShellOptions::default()
                },
            );
            let result = shell.exec(&format!("jq -nc '{filter}'")).unwrap();
            assert_eq!(result.exit_code, 0, "{filter}: {result:?}");
            assert_eq!(result.stdout, expected, "{filter}");
            assert_eq!(result.stderr, "", "{filter}");
            assert!(!result.used_typescript_bridge, "{filter}");
        }
    }
}
