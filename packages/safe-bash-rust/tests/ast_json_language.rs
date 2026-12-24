use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn json_language_names_match_recorded_native_output() {
    // Language fields recorded from ast-grep 0.45.3 (Linux x86_64 GNU).
    // JSX uses JavaScript; the other names preserve upstream's exact spelling.
    let mut mismatches = Vec::new();
    for (extension, source, pattern, expected) in [
        ("ts", "f(a);", "f(a)", "TypeScript"),
        ("tsx", "f(a);", "f(a)", "Tsx"),
        ("js", "f(a);", "f(a)", "JavaScript"),
        ("jsx", "f(a);", "f(a)", "JavaScript"),
        ("json", "{\"a\":1}", "1", "Json"),
        ("yaml", "a: 1", "a: 1", "Yaml"),
        ("html", "<p>hello</p>", "<p>hello</p>", "Html"),
        ("css", "p { color: red; }", "p { color: red; }", "Css"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let setup = shell
            .exec(&format!("printf '%s\\n' '{source}' > input.{extension}"))
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{}", setup.stderr);
        let result = shell
            .exec(&format!(
                "ast-grep -p '{pattern}' --json=compact input.{extension}"
            ))
            .unwrap();
        assert!(!result.used_typescript_bridge, "{extension}");
        assert_eq!(result.exit_code, 0, "{extension}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{extension}");
        let records: serde_json::Value = serde_json::from_str(&result.stdout).unwrap();
        assert_eq!(records.as_array().unwrap().len(), 1, "{extension}");
        assert_eq!(records[0]["text"], pattern, "{extension}");
        if records[0]["language"] != expected {
            mismatches.push(format!(
                "{extension}: {} != {expected}",
                records[0]["language"]
            ));
        }
        let contents = shell.exec(&format!("cat input.{extension}")).unwrap();
        assert_eq!(contents.exit_code, 0, "{}", contents.stderr);
        assert_eq!(contents.stdout, format!("{source}\n"));
    }
    assert!(mismatches.is_empty(), "{}", mismatches.join("\n"));
}

#[test]
fn json_language_names_cover_explicit_language_scan_and_stream() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for command in [
        "printf 'f(a);' | sg -p 'f(a)' -l TypeScript --stdin --json=pretty",
        "printf 'f(a);' | ast-grep scan --inline-rules 'id: call\nlanguage: TypeScript\nrule: {pattern: f(a)}' --stdin --json=stream",
    ] {
        let result = shell.exec(command).unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stderr, "");
        let records: serde_json::Value = serde_json::from_str(&result.stdout).unwrap();
        let record = if records.is_array() {
            &records[0]
        } else {
            &records
        };
        assert_eq!(record["language"], "TypeScript");
        assert_eq!(record["text"], "f(a)");
    }
}
