use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn unrelated_write_preserves_without_rowid_tables() {
    let fixture = include_bytes!("../fixtures/sqlite-without-rowid.db");
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/records.db",
        fixture,
        &Default::default(),
    ))
    .unwrap();
    let before = shell
        .exec("sqlite3 /records.db 'SELECT value,id FROM single ORDER BY id'")
        .unwrap();
    assert_eq!(before.stdout, "y|2\nx|8\n", "{before:?}");
    let result = shell.exec("sqlite3 /records.db 'CREATE TABLE separate(note TEXT); INSERT INTO separate VALUES(7);'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let rows = shell.exec("sqlite3 /records.db 'SELECT a,b,amount FROM t ORDER BY a; SELECT value,id FROM single ORDER BY id; SELECT count(*) FROM empty; SELECT typeof(note),note FROM separate; SELECT amount,b,a FROM reordered ORDER BY amount;'").unwrap();
    assert_eq!(rows.exit_code, 0, "{rows:?}");
    assert_eq!(rows.stderr, "");
    let expected = "a|1|20\nb|2|50\ny|2\nx|8\n0\ntext|7\n".to_owned()
        + &(0..600)
            .map(|i| format!("{i}|{i}|{}{i}\n", if i % 2 == 1 { "a" } else { "B" }))
            .collect::<String>();
    assert_eq!(rows.stdout, expected);
}
