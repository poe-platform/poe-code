use safe_bash_rust::{SafeBashFs, Shell};

#[test]
fn yq_single_quoted_scalars_keep_string_types_and_decode_apostrophes() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for (scalar, expected) in [
        ("'true'", "\"true\""),
        ("'false'", "\"false\""),
        ("'null'", "\"null\""),
        ("'~'", "\"~\""),
        ("'12'", "\"12\""),
        ("'0x12'", "\"0x12\""),
        ("'it''s'", "\"it's\""),
        ("'''leading'", "\"'leading\""),
        ("'trailing'''", "\"trailing'\""),
        ("'a\\tb'", "\"a\\\\tb\""),
        ("\"a\\tb\"", "\"a\\tb\""),
        ("true", "true"),
        ("null", "null"),
        ("12", "12"),
    ] {
        for document in [format!("key: {scalar}\n"), format!("{{key: {scalar}}}\n")] {
            fs.write_file("/doc.yaml", document.as_bytes()).unwrap();
            let result = shell.exec("yq -ojson '.key' /doc.yaml").unwrap();
            assert_eq!(result.exit_code, 0, "{document}: {result:?}");
            assert_eq!(result.stdout, format!("{expected}\n"), "{document}");
        }
    }
}
