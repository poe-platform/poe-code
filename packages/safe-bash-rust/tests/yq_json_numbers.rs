use safe_bash_rust::{SafeBashFs, Shell};

#[test]
fn yq_json_preserves_numeric_spelling() {
    // Byte expectations checked against Mike yq 4.54.3.
    for (expression, input, expected) in [
        ("1.20", "", "1.20"),
        ("1e3", "", "1e3"),
        ("1e+03", "", "1e+03"),
        ("1E3", "", "1E3"),
        ("-0.0", "", "-0.0"),
        ("1e-07", "", "1e-07"),
        ("0.00000010", "", "0.00000010"),
        (
            "[1.20,-0.0,1e+03,9223372036854775807]",
            "",
            "[1.20,-0.0,1e+03,9223372036854775807]",
        ),
        ("{\"value\": 1e+03}", "", "{\"value\":1e+03}"),
        ("{\"value\": -1.20, \"zero\": -0.0}", "", "{\"value\":-1.20,\"zero\":-0.0}"),
        (
            ".",
            "a: 1.20\nb: 1e+03\nc: -0.0\n",
            "{\"a\":1.20,\"b\":1e+03,\"c\":-0.0}",
        ),
        (
            ".",
            "[1.20,1e+03,-0.0,\"1.20\"]",
            "[1.20,1e+03,-0.0,\"1.20\"]",
        ),
        (".a[]", "a: [1.20, 1e+03, -0.0]\n", "1.20\n1e+03\n-0.0"),
        (".", "!!float 1.20\n", "1.20"),
        (".", "!!float \"1e+03\"\n", "1e+03"),
        ("1.20 + 0", "", "1.2"),
        ("-0", "", "0"),
        (
            ".",
            "a: \"1.20\"\nb: !!str 1e+03\n",
            "{\"a\":\"1.20\",\"b\":\"1e+03\"}",
        ),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        fs.write_file("/numbers.yml", input.as_bytes()).unwrap();
        let (option, operand) = if input.is_empty() {
            ("-n", "")
        } else {
            ("", "/numbers.yml")
        };
        let result = shell
            .exec(&format!(
                "yq -ojson -I0 {option} -- '{expression}' {operand}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{expression}: {result:?}");
        assert_eq!(
            result.stdout,
            format!("{expected}\n"),
            "{expression} on {input}"
        );
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn jq_keeps_its_own_number_formatting() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("jq -cn '[1e3,1e+03,-0]' ").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "[1E+3,1E+3,-0]\n");
}
