use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn sqlite_boolean_dot_commands_require_one_argument_without_changing_settings() {
    for command in [".headers", ".bail"] {
        for prior in ["on", "off"] {
            for argument in ["", "on off", "\"on\"off", "'on' off"] {
                let (mut shell, fs) = Shell::with_memory_fs();
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/input.sql",
                    format!("{command} {prior}\n{command} {argument}\nSELECT 1 AS a;\n").as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
                let result = shell.exec("sqlite3 :memory: < /input.sql").unwrap();
                assert_eq!(result.exit_code, 1, "{command} {prior}: {argument:?}");
                assert_eq!(result.stderr, format!("Usage: {command} on|off\n"));
                let expected = match (command, prior) {
                    (".bail", "on") => "",
                    (".headers", "on") => "a\n1\n",
                    _ => "1\n",
                };
                assert_eq!(result.stdout, expected);
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}
