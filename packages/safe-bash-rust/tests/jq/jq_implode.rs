use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::collections::BTreeMap;
use std::sync::Arc;

#[test]
fn jq_implode_preserves_replacement_characters() {
    // Recorded jq 1.8.2 results; no reference process runs in tests.
    for (input, expected) in [
        ("[65,-1,66]", "[65,65533,66]\n"),
        ("[65,55296,66]", "[65,65533,66]\n"),
        (
            "[55295,55296,56319,56320,57343,57344,1114111,1114112]",
            "[55295,65533,65533,65533,65533,57344,1114111,65533]\n",
        ),
        ("[0,65,233,128512]", "[0,65,233,128512]\n"),
        ("[]", "[]\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("printf %s '{input}' | jq -c 'try (implode | explode) catch .'"),
                ExecOptions {
                    cwd: Some("/".into()),
                    env: BTreeMap::from([
                        ("LC_ALL".into(), "C".into()),
                        ("TZ".into(), "UTC".into()),
                    ]),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{input}");
        assert_eq!(result.stderr, "", "{input}");
        assert!(!result.used_typescript_bridge, "{input}");
    }
}

#[test]
fn jq_implode_rejects_invalid_elements_without_the_typescript_bridge() {
    // Recorded jq 1.8.2 results; no reference process runs in tests.
    for (input, expected) in [
        (
            r#"[65,"x",66]"#,
            r#""string (\"x\") can't be imploded, unicode codepoint needs to be numeric""#,
        ),
        (
            "[65,null,66]",
            r#""null (null) can't be imploded, unicode codepoint needs to be numeric""#,
        ),
        (
            "[65,nan,66]",
            r#""number (null) can't be imploded, unicode codepoint needs to be numeric""#,
        ),
        (
            "[65,true,66]",
            r#""boolean (true) can't be imploded, unicode codepoint needs to be numeric""#,
        ),
        (
            "[65,{},66]",
            r#""object ({}) can't be imploded, unicode codepoint needs to be numeric""#,
        ),
        (
            "[65,[],66]",
            r#""array ([]) can't be imploded, unicode codepoint needs to be numeric""#,
        ),
        ("123", r#""implode input must be an array""#),
        (
            "[-1,-0.5,65.9,infinite,-infinite,55296,1114112]",
            "[65533,0,65,65533,65533,65533,65533]",
        ),
        ("[0,65,233,128512]", "[0,65,233,128512]"),
        ("[]", "[]"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell
            .exec(&format!(
                "jq -nc '{input} | try (implode | explode) catch .'"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input}: {result:?}");
        assert_eq!(result.stdout, format!("{expected}\n"), "{input}");
        assert_eq!(result.stderr, "", "{input}");
        assert!(!result.used_typescript_bridge, "{input}");
    }
}
