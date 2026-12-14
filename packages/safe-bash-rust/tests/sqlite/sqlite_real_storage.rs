use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn sqlite_rewrite_preserves_real_storage_and_division() {
    let fixture = include_bytes!("../fixtures/sqlite-real-storage.db");
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/records.db",
        fixture,
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("sqlite3 /records.db 'CREATE TABLE separate(note TEXT); INSERT INTO separate VALUES(7);'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);

    // Values and quotients recorded with SQLite 3.45.1.
    for (index, (value, quotient)) in [
        ("4503599627370496.0", "1501199875790165.2"),
        ("-4503599627370496.0", "-1501199875790165.2"),
        ("1000000000000000.0", "333333333333333.3"),
        ("999999999999999.0", "333333333333333.0"),
        ("1.0", "0.3333333333333333"),
        ("1.5", "0.5"),
        ("1e100", "3.333333333333333e99"),
        ("-1e100", "-3.333333333333333e99"),
        ("1e-100", "3.3333333333333336e-101"),
    ]
    .into_iter()
    .enumerate()
    {
        let rowid = index + 1;
        let rows = shell.exec(&format!("sqlite3 /records.db 'SELECT typeof(x),typeof(x/3),x={value},x/3={quotient} FROM s WHERE rowid={rowid};'")).unwrap();
        assert_eq!(rows.exit_code, 0, "{rows:?}");
        assert_eq!(rows.stderr, "");
        assert_eq!(rows.stdout, "real|real|1|1\n", "rowid={rowid}");
    }
    let rows = shell.exec("sqlite3 /records.db 'SELECT count(*) FROM s; SELECT typeof(x),typeof(x/3),x,x/3 FROM s WHERE rowid=10;'").unwrap();
    assert_eq!(rows.exit_code, 0, "{rows:?}");
    assert_eq!(rows.stderr, "");
    assert_eq!(
        rows.stdout,
        "10\ninteger|integer|4503599627370496|1501199875790165\n"
    );
}
