use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_insert_select_preserves_multiline_notes() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "sqlite3 :memory:",
            ExecOptions {
                stdin: Some("CREATE TABLE s(id INT,notes TEXT); CREATE TABLE d(id INT,notes TEXT); INSERT INTO s VALUES(31,'line one'||char(10)||'line two'); INSERT INTO d SELECT id,notes FROM s; SELECT quote(id),quote(notes) FROM d ORDER BY rowid;".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, "31|'line one\nline two'\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn sqlite_insert_select_preserves_cell_boundaries_and_storage_classes() {
    for select in [
        "SELECT id,v FROM s ORDER BY id",
        "SELECT id,v FROM (SELECT id,v FROM s) AS source ORDER BY id",
        "SELECT id,v FROM source ORDER BY id",
        "SELECT id,max(v) FROM s GROUP BY id ORDER BY id",
        "SELECT id,min(v) FROM s GROUP BY id ORDER BY id",
        "SELECT id,v FROM s WHERE id<4 UNION ALL SELECT id,v FROM s WHERE id>=4",
        "SELECT id,v FROM s UNION SELECT id,v FROM s",
        "SELECT id,v FROM s INTERSECT SELECT id,v FROM s",
        "SELECT id,v FROM s EXCEPT SELECT id,v FROM s WHERE id=99",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 :memory:",
                ExecOptions {
                    stdin: Some(format!(
                        "CREATE TABLE s(id INTEGER,v); CREATE TABLE d(id INTEGER,v); \
                         INSERT INTO s VALUES(1,'a'||char(31)||'b'),(2,''),(3,NULL),\
                         (4,X'000AFF1F'),(5,'0012'),(6,1.5),(7,42),(8,'a'||char(13)||char(10)||'b'); \
                         CREATE VIEW source AS SELECT id,v FROM s; \
                         INSERT INTO d {select}; SELECT id,typeof(v),quote(v) FROM d ORDER BY id;"
                    )),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{select}"
        );
        assert_eq!(
            result.stdout,
            "1|text|'a\u{1f}b'\n2|text|''\n3|null|NULL\n4|blob|X'000AFF1F'\n5|text|'0012'\n6|real|1.5\n7|integer|42\n8|text|'a\r\nb'\n",
            "{select}"
        );
    }
}

#[test]
fn sqlite_insert_select_preserves_empty_rows_and_applies_destination_affinity() {
    for (sql, expected) in [
        (
            "CREATE TABLE d(v); INSERT INTO d SELECT ''; SELECT count(*),quote(v) FROM d;",
            "1|''\n",
        ),
        (
            "CREATE TABLE s(v); CREATE TABLE d(v); INSERT INTO d SELECT v FROM s; SELECT count(*) FROM d;",
            "0\n",
        ),
        (
            "CREATE TABLE d(v INTEGER); INSERT INTO d SELECT '0012'; SELECT typeof(v),v FROM d;",
            "integer|12\n",
        ),
        (
            "CREATE TABLE s(id,v); INSERT INTO s VALUES(1,'a'||char(10)||'b'),(2,'c'); INSERT INTO s(v,id) SELECT v,id+2 FROM s ORDER BY id DESC LIMIT 1; SELECT id,quote(v) FROM s ORDER BY id;",
            "1|'a\nb'\n2|'c'\n4|'c'\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 :memory:",
                ExecOptions {
                    stdin: Some(sql.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""), "{sql}");
        assert_eq!(result.stdout, expected, "{sql}");
    }
}
