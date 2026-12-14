use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn dump_excludes_temporary_objects_and_parameter_bindings() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec_with_options("sqlite3 :memory:", ExecOptions {
        stdin: Some("CREATE TABLE keep(v);\nCREATE TEMP TABLE transient(v);\nCREATE INDEX temp.temp_idx ON transient(v);\nCREATE TEMP TRIGGER temp_on_keep AFTER INSERT ON keep BEGIN INSERT INTO transient VALUES(new.v); END;\nCREATE TEMP TABLE temp_seq(id INTEGER PRIMARY KEY AUTOINCREMENT);\nINSERT INTO keep VALUES(7);\nINSERT INTO temp_seq DEFAULT VALUES;\n.parameter set @hidden 42\n.dump\n".into()),
        ..Default::default()
    }).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    for name in [
        "transient",
        "temp_idx",
        "temp_on_keep",
        "temp_seq",
        "sqlite_parameters",
        "@hidden",
    ] {
        assert!(!result.stdout.contains(name), "{}", result.stdout);
    }
    let restored = shell
        .exec_with_options(
            "sqlite3 :memory:",
            ExecOptions {
                stdin: Some(format!(
                    "{}\nSELECT name FROM sqlite_master ORDER BY name;\nSELECT * FROM keep;",
                    result.stdout
                )),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(restored.exit_code, 0, "{restored:?}");
    assert_eq!(restored.stderr, "");
    assert_eq!(restored.stdout, "keep\n7\n");
}
