use safe_bash_rust::{SafeBashFs, Shell};

#[test]
fn yq_scalar_literals_have_fresh_contexts_even_after_empty_filters() {
    let (mut shell, fs) = Shell::with_memory_fs();
    fs.write_file("/a.yml", b"a: 1\n---\na: 2\n").unwrap();
    fs.write_file("/b.yml", b"a: 3\n").unwrap();
    for mode in ["eval", "eval-all"] {
        for (expression, per_document, together) in [
            ("select(false) | 1", "1\n1\n1\n", Some("1\n")),
            (
                "select(false) | \"x\"",
                "\"x\"\n\"x\"\n\"x\"\n",
                Some("\"x\"\n"),
            ),
            ("select(false) | true", "true\ntrue\ntrue\n", Some("true\n")),
            ("select(false) | null", "null\nnull\nnull\n", Some("null\n")),
            ("select(false) | -2", "-2\n-2\n-2\n", Some("-2\n")),
            ("select(false) | 1.5", "1.5\n1.5\n1.5\n", Some("1.5\n")),
            (
                "1 | [filename,fileIndex,documentIndex]",
                "[\"\",0,0]\n[\"\",0,0]\n[\"\",0,0]\n",
                None,
            ),
            (
                ".a | 1 | [filename,fileIndex,documentIndex]",
                "[\"\",0,0]\n[\"\",0,0]\n[\"\",0,0]\n",
                None,
            ),
            ("1 | . + 2", "3\n3\n3\n", None),
            ("1 | [.]", "[1]\n[1]\n[1]\n", None),
            (".a | documentIndex", "0\n1\n0\n", None),
            (".a as $x | select(false) | $x", "1\n2\n3\n", None),
        ] {
            let result = shell
                .exec(&format!(
                    "yq {mode} -ojson -I0 '{expression}' /a.yml /b.yml"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{mode} {expression}: {result:?}");
            assert_eq!(
                result.stdout,
                if mode == "eval-all" {
                    together.unwrap_or(per_document)
                } else {
                    per_document
                },
                "{mode} {expression}"
            );
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
    let result = shell.exec("yq -n 'select(false) | 1.20'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "1.20\n");
    assert_eq!(result.stderr, "");
}
