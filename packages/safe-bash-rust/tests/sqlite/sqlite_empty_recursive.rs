use safe_bash_rust::Shell;

#[test]
fn sqlite_empty_recursive_ctes_never_return_example_rows() {
    for flags in ["", "-json", "-csv", "-header"] {
        for projection in ["n", "sum(n) over ()"] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell.exec(&format!(
                "sqlite3 {flags} :memory: 'CREATE TABLE t(n); WITH RECURSIVE c(n) AS (SELECT n FROM t UNION ALL SELECT n+1 FROM c WHERE n<3) SELECT {projection} FROM c;'"
            )).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "", "{flags} {projection}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn sqlite_malformed_ctes_return_errors_without_fabricated_rows() {
    for sql in ["WITH", "WITH broken AS SELECT 1", "WITH c(n) AS (SELECT 1) rubbish"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 :memory: '{sql}'")).unwrap();
        assert_eq!(result.exit_code, 1, "{sql}: {result:?}");
        assert_eq!(result.stdout, "", "{sql}");
        assert!(!result.stderr.is_empty(), "{sql}");
        assert!(!result.used_typescript_bridge);
    }
}
