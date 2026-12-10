use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use std::time::Instant;

// On-demand scale check: cargo test --manifest-path packages/safe-bash-rust/Cargo.toml
// --test sqlite_import_scale -- --ignored --nocapture
#[test]
#[ignore = "on-demand import scale benchmark"]
fn sqlite_import_scale() {
    for size in [2000, 4000, 8000, 20000] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let csv: String = (0..size).map(|i| format!("\"é😀\",{i}\r\n")).collect();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input",
            csv.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let start = Instant::now();
        let result = shell.exec("sqlite3 :memory: 'CREATE TABLE t(x,y);\n.import --csv /input t\nSELECT count(*),min(y+0),max(y+0) FROM t;'").unwrap();
        let elapsed = start.elapsed();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, format!("{size}|0|{}\n", size - 1));
        println!("native {size} rows: {elapsed:?}");
    }
}
