use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse::FuseAttributes;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

fn run(sql: &str) -> safe_bash_rust::ExecOutput {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(mkdir_fuse_path(
        &fs.fuse(),
        b"/work/data/sub",
        &FuseMkdirPathOptions {
            recursive: true,
            mode: Some(0o755),
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/work/data/row.txt";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"abc\n",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/work/data/sub/bin";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            &[0, 255, 128],
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/work/data/empty";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            &[],
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &fs.fuse(),
        b"row.txt",
        b"/work/data/link",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &fs.fuse(),
        b".",
        b"/work/data/loop",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &fs.fuse(),
        b"absent",
        b"/work/data/dangling",
        &Default::default(),
    ))
    .unwrap();
    shell
        .exec_with_options(
            "cd /work; sqlite3 :memory:",
            ExecOptions {
                stdin: Some(sql.into()),
                ..Default::default()
            },
        )
        .unwrap()
}

#[test]
fn fsdir_traverses_files_directories_binary_data_and_links() {
    let result = run(
        "SELECT name,mode & 61440,typeof(data),hex(data),level FROM fsdir('data') ORDER BY name;",
    );
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(
        result.stdout,
        "data|16384|null||1\ndata/dangling|40960|text|616273656E74|2\ndata/empty|32768|blob||2\ndata/link|40960|text|726F772E747874|2\ndata/loop|40960|text|2E|2\ndata/row.txt|32768|blob|6162630A|2\ndata/sub|16384|null||2\ndata/sub/bin|32768|blob|00FF80|3\n"
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn fsdir_arguments_and_correlations() {
    for (sql, expected) in [
        (
            "SELECT count(*) FROM fsdir('data') WHERE name LIKE '%row.txt';",
            "1\n",
        ),
        (
            "SELECT name,level FROM fsdir('row.txt','data');",
            "row.txt|1\n",
        ),
        (
            "SELECT name,level FROM fsdir('/row.txt','data');",
            "/row.txt|1\n",
        ),
        ("SELECT count(*) FROM fsdir('data',NULL);", "8\n"),
        ("SELECT count(*) FROM fsdir(X'64617461');", "8\n"),
        (
            "SELECT name FROM fsdir(X'726F772E747874',X'64617461');",
            "row.txt\n",
        ),
        (
            "WITH p(n) AS (VALUES('data/row.txt'),('data/empty')) SELECT f.name FROM p,fsdir(p.n) AS f ORDER BY f.name;",
            "data/empty\ndata/row.txt\n",
        ),
        ("SELECT name FROM fsdir('data') WHERE level <= 1;", "data\n"),
    ] {
        let result = run(sql);
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""), "{sql}");
        assert_eq!(result.stdout, expected, "{sql}");
    }
}

#[test]
fn fsdir_rejects_invalid_arguments_and_missing_paths() {
    for (sql, error) in [
        ("SELECT * FROM fsdir();", "requires an argument"),
        ("SELECT * FROM fsdir(NULL);", "requires a non-NULL argument"),
        (
            "SELECT * FROM fsdir('missing');",
            "cannot stat file: missing",
        ),
        ("SELECT * FROM fsdir('');", "cannot stat file:"),
        (
            "SELECT * FROM fsdir('data',NULL,1);",
            "too many arguments on fsdir() - max 2",
        ),
    ] {
        let result = run(sql);
        assert_eq!(result.exit_code, 1, "{sql}");
        assert!(result.stderr.contains(error), "{}", result.stderr);
    }
}

#[test]
fn fsdir_rejects_stored_sql() {
    for sql in [
        "CREATE VIEW v AS SELECT name FROM fsdir('data'); SELECT * FROM v;",
        "CREATE TABLE t(n); CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT * FROM fsdir('data'); END; INSERT INTO t VALUES(1);",
        "CREATE TABLE t(n); CREATE TRIGGER tr AFTER INSERT ON t WHEN EXISTS(SELECT * FROM fsdir('data')) BEGIN SELECT 1; END; INSERT INTO t VALUES(1);",
    ] {
        let result = run(sql);
        assert_eq!(result.exit_code, 1, "{sql}");
        assert!(
            result
                .stderr
                .contains("unsafe use of virtual table \"fsdir\""),
            "{}",
            result.stderr
        );
    }
}

#[test]
fn fsdir_obeys_input_and_output_limits() {
    for (input, output, expected) in [(128, 4096, "maxInputBytes"), (4096, 2, "maxOutputBytes")] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(mkdir_fuse_path(
            &fs.fuse(),
            b"/data",
            &FuseMkdirPathOptions {
                recursive: true,
                mode: Some(0o755),
                ..Default::default()
            },
        ))
        .unwrap();
        run_fuse_future(async {
            let fixture_fs = fs.fuse();
            let fixture_path = "/data/blob";
            mkdir_fuse_path(
                &fixture_fs,
                dirname_posix_path(fixture_path).as_bytes(),
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await?;
            write_fuse_file(
                &fixture_fs,
                fixture_path.as_bytes(),
                &[0; 1024],
                &Default::default(),
            )
            .await
        })
        .unwrap();
        shell.set_limits(safe_bash_rust::ShellLimits {
            max_input_bytes: input,
            max_output_bytes: output,
            ..Default::default()
        });
        let error =
            match shell.exec("sqlite3 :memory: \"SELECT name,hex(data) FROM fsdir('/data');\"") {
                Err(error) => error,
                Ok(result) => {
                    assert_ne!(result.exit_code, 0);
                    result.stderr
                }
            };
        assert!(error.contains(expected), "{error}");
    }
}

#[test]
fn fsdir_reports_filesystem_metadata() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/f",
        b"x",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(setattr_fuse_path(
        &fs.fuse(),
        b"/f",
        &FuseAttributes {
            mode: Some(0o640),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    run_fuse_future(setattr_fuse_path(
        &fs.fuse(),
        b"/f",
        &FuseAttributes {
            mtime_ns: Some((1_700_000_123_456) as i128 * 1_000_000),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    let result = shell
        .exec("sqlite3 :memory: \"SELECT mode,mtime FROM fsdir('/f');\"")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, "33184|1700000123\n");
}

#[test]
fn fsdir_hex_results_retain_text_storage() {
    let result = run(
        "SELECT hex(data),typeof(hex(data)) FROM fsdir('data/dangling'); SELECT hex(X'1234'),typeof(hex(X'1234'));",
    );
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, "616273656E74|text\n1234|text\n");
}
