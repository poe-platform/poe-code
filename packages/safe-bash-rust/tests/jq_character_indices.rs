use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn character_indices_match_jq_1_8_2_without_fallback() {
    // Recorded jq 1.8.2 expectations; no native reference process runs in tests.
    for (filter, expected) in [
        (
            r#""🇬🇧oo" | [index("o"), rindex("o"), indices("o")]"#,
            "[2,3,[2,3]]\n",
        ),
        (r#""正xyz" | .[:rindex("x")]"#, "\"正\"\n"),
        (r#""ƒoo" | indices("o")"#, "[1,2]\n"),
        (r#""α🌍α" | indices("α")"#, "[0,2]\n"),
        (
            r#""😀😀😀" | [index("😀😀"), rindex("😀😀"), indices("😀😀")]"#,
            "[0,1,[0,1]]\n",
        ),
        (r#""éééé" | indices("é")"#, "[0,3]\n"),
        (r#""正ababa" | indices("aba")"#, "[1,3]\n"),
        (
            r#""正" | [index("x"), rindex("x"), indices("x"), indices(""), indices("正正")]"#,
            "[null,null,[],[],[]]\n",
        ),
        (
            r#"["🇬🇧", "o", "o", "o"] | [index(["o","o"]), rindex(["o","o"]), indices(["o","o"])]"#,
            "[1,2,[1,2]]\n",
        ),
        (
            r#"("😀" * 2000) | indices("😀" * 1000) | [length, .[0], .[-1]]"#,
            "[1001,0,1000]\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell
            .exec_with_options(&format!("jq -nc '{filter}'"), ExecOptions::default())
            .unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}
