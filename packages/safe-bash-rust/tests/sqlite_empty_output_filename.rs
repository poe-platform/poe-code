use safe_bash_rust::{BackendMode, MemoryVfs, SafeBashFs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn sqlite_empty_output_filename_closes_the_previous_route() {
    for command in [".once", ".output", ".out"] {
        for operand in ["\"\"", "''", "", "stdout"] {
            let empty = operand == "\"\"" || operand == "''";
            let routes: &[&str] = if empty {
                &[
                    "",
                    ".output /previous\n.print before\n",
                    ".once /previous\n",
                ]
            } else {
                &[""]
            };
            for prior in routes {
                let fs = Arc::new(MemoryVfs::new());
                let mut shell = Shell::new(
                    fs.clone(),
                    ShellOptions {
                        cwd: Some("/".into()),
                        mode: BackendMode::NativeOnly,
                        ..ShellOptions::default()
                    },
                );
                fs.write_file(
                    "/input",
                    format!("{prior}{command} {operand}\n.print x\n.print y\n").as_bytes(),
                )
                .unwrap();
                let result = shell.exec("sqlite3 :memory: < /input").unwrap();
                assert!(!result.used_typescript_bridge);
                assert_eq!(result.exit_code, if empty { 1 } else { 0 }, "{result:?}");
                assert_eq!(result.stdout, "x\ny\n", "{command} {operand}: {prior}");
                assert_eq!(
                    result.stderr,
                    if empty {
                        "Error: cannot open \"\"\nError: cannot write to \"\"\n"
                    } else {
                        ""
                    }
                );
                assert!(fs.read_file("/:memory:").is_err());
                assert!(fs.read_file("/stdout").is_err());
                if !prior.is_empty() {
                    assert_eq!(
                        fs.read_file("/previous").unwrap(),
                        if prior.contains("before") {
                            b"before\n".as_slice()
                        } else {
                            b""
                        }
                    );
                }
            }
        }
    }
}
