use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn unary_plus_preserves_storage_classes_and_values() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec_with_options("sqlite3 :memory:", ExecOptions {
        stdin: Some("CREATE TABLE t(n); INSERT INTO t VALUES('1'),('01'),('hello'),(1),(1.5),(NULL),(x'31'); SELECT typeof(+n),quote(+n),typeof(+(+n)) FROM t;".into()),
        ..Default::default()
    }).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(
        result.stdout,
        "text|'1'|text\ntext|'01'|text\ntext|'hello'|text\ninteger|1|integer\nreal|1.5|real\nnull|NULL|null\nblob|X'31'|blob\n"
    );
    assert!(!result.used_typescript_bridge);
}
