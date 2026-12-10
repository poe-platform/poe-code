use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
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
                    Arc::new(fs.fuse()),
                    ShellOptions {
                        cwd: Some("/".into()),
                        mode: BackendMode::NativeOnly,
                        ..ShellOptions::default()
                    },
                );
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/input",
                    format!("{prior}{command} {operand}\n.print x\n.print y\n").as_bytes(),
                    &Default::default(),
                ))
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
                assert!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/:memory:",
                        &Default::default()
                    ))
                    .is_err()
                );
                assert!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/stdout", &Default::default()))
                        .is_err()
                );
                if !prior.is_empty() {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            &fs.fuse(),
                            b"/previous",
                            &Default::default()
                        ))
                        .unwrap(),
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
