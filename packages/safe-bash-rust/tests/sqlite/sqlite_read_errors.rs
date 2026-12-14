use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_read_failures_preserve_status_and_obey_bail_in_nested_scripts() {
    for path in [
        "missing.sql",
        "missing-parent/script.sql",
        "directory",
        "regular/script.sql",
        "missing café 世界.sql",
    ] {
        for nested in [false, true] {
            for bail in ["off", "on"] {
                let (mut shell, _) = Shell::with_memory_fs();
                let setup = shell
                    .exec(&format!(
                        "mkdir directory; printf keep > regular; cat > driver.sql <<'SQL'\n.read \"{path}\"\nSELECT 8;\nSQL"
                    ))
                    .unwrap();
                assert_eq!(setup.exit_code, 0, "{setup:?}");
                let read = if nested {
                    ".read driver.sql".to_string()
                } else {
                    format!(".read \"{path}\"")
                };
                let input = format!(".bail {bail}\n{read}\nSELECT 7;\n");
                let result = shell
                    .exec_with_options(
                        "sqlite3 :memory:",
                        ExecOptions {
                            stdin: Some(input.clone()),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                assert_eq!(result.exit_code, 1, "{input}: {result:?}");
                assert_eq!(
                    result.stderr,
                    format!("Error: cannot open \"{path}\"\n"),
                    "{input}"
                );
                assert_eq!(
                    result.stdout,
                    if bail == "on" {
                        ""
                    } else if nested {
                        "8\n7\n"
                    } else {
                        "7\n"
                    },
                    "{input}"
                );
                assert!(!result.used_typescript_bridge);
                assert_eq!(shell.exec("cat regular").unwrap().stdout, "keep");
            }
        }
    }
}

#[test]
fn sqlite_read_errors_use_bail_at_the_point_of_failure() {
    for (initial, nested, expected) in [("off", "on", ""), ("on", "off", "8\n7\n")] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell
            .exec(&format!(
                "cat > driver.sql <<'SQL'\n.bail {nested}\n.read missing.sql\nSELECT 8;\nSQL"
            ))
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec(&format!(
                "sqlite3 :memory: <<'SQL'\n.bail {initial}\n.read driver.sql\nSELECT 7;\nSQL"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stderr, "Error: cannot open \"missing.sql\"\n");
        assert_eq!(result.stdout, expected);
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn sqlite_read_success_and_empty_scripts_keep_output_boundaries() {
    for bail in ["off", "on"] {
        for contents in ["", "SELECT 'café 世界';\n"] {
            let (mut shell, _) = Shell::with_memory_fs();
            let setup = shell
                .exec(&format!("cat > 'valid script.sql' <<'SQL'\n{contents}SQL"))
                .unwrap();
            assert_eq!(setup.exit_code, 0, "{setup:?}");
            for quote in ['\'', '"'] {
                let result = shell.exec(&format!(
                    "sqlite3 :memory: <<'SQL'\n.bail {bail}\n.once result\n.read {quote}valid script.sql{quote}\nSELECT 7;\nSQL"
                )).unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
                assert_eq!(result.stderr, "");
                assert_eq!(result.stdout, "7\n");
                assert!(!result.used_typescript_bridge);
                assert_eq!(
                    shell.exec("cat result").unwrap().stdout,
                    if contents.is_empty() {
                        ""
                    } else {
                        "café 世界\n"
                    }
                );
            }
        }
    }
}
