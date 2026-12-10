use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn sqlite_invalid_modes_preserve_settings_and_respect_bail() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for (setup, expected) in [
        ("", "1|2\n"),
        (".mode csv\n.headers on\n", "a,b\r\n1,2\r\n"),
        (".separator :\n", "1:2\n"),
        (".mode quote\n", "1,2\n"),
    ] {
        for bail in [false, true] {
            let sql = format!(
                "{setup}{}.mode nonsense\nSELECT 1 AS a, 2 AS b;\n",
                if bail { ".bail on\n" } else { "" }
            );
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.sql",
                sql.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let result = shell.exec("sqlite3 :memory: < /input.sql").unwrap();
            assert_eq!(result.exit_code, 1, "{setup:?}, bail={bail}: {result:?}");
            assert_eq!(result.stdout, if bail { "" } else { expected });
            assert_eq!(
                result.stderr,
                "Error: mode should be one of: ascii box column csv html insert json line list markdown quote table tabs tcl\n"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}
