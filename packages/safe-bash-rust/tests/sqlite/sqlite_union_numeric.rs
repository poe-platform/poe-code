use safe_bash_rust::Shell;

#[test]
fn sqlite_union_uses_numeric_equality_without_coercing_text_or_rounding_integers() {
    for (query, expected) in [
        ("SELECT 1 AS id UNION SELECT 1.0", "1\n"),
        ("SELECT 1.0 AS id UNION SELECT 1", "1\n"),
        ("SELECT -1 AS id UNION SELECT -1.0", "1\n"),
        ("SELECT 0 AS id UNION SELECT -0.0", "1\n"),
        ("SELECT 1 AS id UNION SELECT '1'", "2\n"),
        ("SELECT 1.0 AS id UNION SELECT '1.0'", "2\n"),
        ("SELECT 1 AS id UNION SELECT 1.5", "2\n"),
        (
            "SELECT 9007199254740993 AS id UNION SELECT 9007199254740992.0",
            "2\n",
        ),
        (
            "SELECT 9223372036854775807 AS id UNION SELECT 9223372036854775808.0",
            "2\n",
        ),
        ("SELECT NULL AS id UNION SELECT NULL", "1\n"),
        ("SELECT 1 AS id UNION ALL SELECT 1.0", "2\n"),
        ("SELECT 1 AS id, 'a' AS label UNION SELECT 1.0, 'a'", "1\n"),
        ("SELECT 1 AS id, 'a' AS label UNION SELECT 1.0, 'b'", "2\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "sqlite3 :memory: \"SELECT COUNT(*) FROM ({query});\""
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{query}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{query}");
        assert_eq!(result.stderr, "", "{query}");
    }
}

#[test]
fn sqlite_union_compares_table_values_and_preserves_output_types() {
    for (options, query, expected) in [
        (
            "",
            "SELECT COUNT(*) FROM (SELECT id FROM integers UNION SELECT id FROM reals)",
            "1\n",
        ),
        (
            "",
            "SELECT COUNT(*) FROM (SELECT id FROM integers UNION SELECT id FROM texts)",
            "2\n",
        ),
        (
            "",
            "SELECT id FROM integers UNION SELECT id FROM reals",
            "1.0\n",
        ),
        (
            "-header -csv",
            "SELECT id FROM integers UNION SELECT id FROM reals",
            "id\n1.0\n",
        ),
        (
            "-json",
            "SELECT id FROM integers UNION SELECT id FROM reals",
            "[{\"id\":1.0}]\n",
        ),
        (
            "",
            "SELECT COUNT(*) FROM (SELECT 1 AS id UNION SELECT 1.0 UNION SELECT '1')",
            "2\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!(
            "sqlite3 {options} :memory: \"CREATE TABLE integers(id); INSERT INTO integers VALUES(1); CREATE TABLE reals(id); INSERT INTO reals VALUES(1.0); CREATE TABLE texts(id TEXT); INSERT INTO texts VALUES('1'); {query};\""
        )).unwrap();
        assert_eq!(result.exit_code, 0, "{query}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{options}: {query}");
        assert_eq!(result.stderr, "", "{query}");
    }
}
