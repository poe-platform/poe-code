use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn readonly_main_allows_temporary_schema_writes_without_changing_database_bytes() {
    let mcp_protocol_rust::json::Value::Array(cases) = mcp_protocol_rust::json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/readonly-temp-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("cases")
    };
    for case in cases {
        let get = |key| {
            let mcp_protocol_rust::json::Value::String(value) = case.get(key).unwrap() else {
                panic!("string")
            };
            String::from_utf16(value).unwrap()
        };
        let name = get("name");
        let sql = get("sql");
        let stdout = get("stdout");
        let mcp_protocol_rust::json::Value::Number(errors) = case.get("errors").unwrap() else {
            panic!("errors")
        };
        let errors = *errors as usize;
        let (mut shell, fs) = Shell::with_memory_fs();
        let setup = shell.exec("sqlite3 /db 'CREATE TABLE t(v); INSERT INTO t VALUES(7); CREATE VIEW kept AS SELECT v FROM t; CREATE INDEX kept_ix ON t(v);'").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let before =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap();
        let result = shell
            .exec(&format!("sqlite3 -readonly /db <<'SQL'\n{sql}\nSQL"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (
                i32::from(errors > 0),
                stdout.as_str(),
                "Error: attempt to write a readonly database\n"
                    .repeat(errors)
                    .as_str()
            ),
            "{name}"
        );
        assert!(!result.used_typescript_bridge, "{name}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
            before,
            "{name}"
        );
    }
}

#[test]
fn readonly_open_and_parameters_keep_temporary_writes_connection_local() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let setup = shell
        .exec("sqlite3 /db 'CREATE TABLE t(v); INSERT INTO t VALUES(7);'")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let bytes = run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap();
    let result = shell.exec("sqlite3 :memory: <<'SQL'\n.open --readonly /db\n.parameter set @value 3\nCREATE TEMP TABLE scratch(v); INSERT INTO scratch VALUES(@value); SELECT v FROM scratch;\n.open --readonly /db\nSELECT count(*) FROM temp.sqlite_schema; SELECT v FROM t;\nSQL").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "3\n0\n7\n", "")
    );
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
        bytes
    );
}
