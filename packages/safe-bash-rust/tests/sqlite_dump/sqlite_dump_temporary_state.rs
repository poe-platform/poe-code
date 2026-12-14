use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn dump_excludes_temporary_objects_and_restores_main() {
    let fixture = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/dump-temporary-case.json"),
        Default::default(),
    )
    .unwrap();
    let get = |key| {
        let Value::String(value) = fixture.get(key).unwrap() else {
            panic!("string")
        };
        String::from_utf16(value).unwrap()
    };
    let (mut shell, _) = Shell::with_memory_fs();
    for setup in [".parameter set @hidden 42\n".to_owned(), get("setup")] {
        let result = shell
            .exec_with_options(
                "sqlite3 :memory:",
                ExecOptions {
                    stdin: Some(setup.clone() + ".dump\n"),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        for hidden in ["hidden", "private", "sqlite_parameters"] {
            assert!(
                !result.stdout.to_lowercase().contains(hidden),
                "{}",
                result.stdout
            );
        }
        if setup == get("setup") {
            let restored = shell
                .exec_with_options(
                    "sqlite3 :memory:",
                    ExecOptions {
                        stdin: Some(result.stdout + &get("query")),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(restored.exit_code, 0, "{restored:?}");
            assert_eq!(restored.stdout, get("stdout"));
            assert_eq!(restored.stderr, "");
        }
    }
}
