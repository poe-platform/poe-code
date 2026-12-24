use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn sqlite_jsonb_matches_recorded_sqlite_345() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-sqlite3/src/jsonb-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    for case in cases {
        let get = |key| {
            let Value::String(value) = case.get(key).unwrap() else {
                panic!("string")
            };
            String::from_utf16(value).unwrap()
        };
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("sqlite3 :memory: <<'SQL'\n{}\nSQL", get("sql")))
            .unwrap();
        let context = format!("{}: {result:?}", get("name"));
        let error = get("error");
        assert_eq!(result.exit_code, i32::from(!error.is_empty()), "{context}");
        assert_eq!(result.stdout, get("stdout"), "{context}");
        if error.is_empty() {
            assert_eq!(result.stderr, "", "{context}");
        } else {
            assert!(result.stderr.contains(&error), "{context}");
        }
        assert!(!result.used_typescript_bridge, "{context}");
    }
}

#[test]
fn sqlite_jsonb_survives_reopening() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 db <<'SQL'\nCREATE TABLE t(v BLOB); INSERT INTO t VALUES(jsonb('{\"a\":1}'));\nSQL\nsqlite3 db <<'SQL'\nSELECT typeof(v),hex(v),json(v) FROM t;\nSQL").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "blob|4C17611331|{\"a\":1}\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn sqlite_jsonb_header_boundaries() {
    let (mut shell, _) = Shell::with_memory_fs();
    for size in [0, 11, 12, 255, 256, 65535, 65536] {
        let json = format!("\"{}\"", "x".repeat(size));
        let result = shell.exec(&format!("sqlite3 :memory: <<'SQL'\nSELECT length(jsonb('{json}')),json(jsonb('{json}'));\nSQL")).unwrap();
        let width = match size {
            0..=11 => 1,
            12..=255 => 2,
            256..=65535 => 3,
            _ => 5,
        };
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, format!("{}|{json}\n", size + width));
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn sqlite_jsonb_conversions_respect_limits() {
    for memory in [false, true] {
        let (mut shell, _) = Shell::with_memory_fs();
        let mut limits = safe_bash_rust::ShellLimits::default();
        let name = if memory {
            limits.max_memory_bytes = 128;
            "maxMemoryBytes"
        } else {
            limits.max_output_bytes = 128;
            "maxOutputBytes"
        };
        shell.set_limits(limits);
        let json = format!("\"{}\"", "x".repeat(256));
        let error = shell
            .exec(&format!(
                "sqlite3 :memory: <<'SQL'\nSELECT length(jsonb('{json}'));\nSQL"
            ))
            .unwrap_err();
        assert!(error.contains(name), "{error}");
    }
}

#[test]
fn sqlite_jsonb_rejects_excessive_binary_nesting() {
    let mut bytes = vec![0u8];
    for _ in 0..1002 {
        let mut wrapped = vec![0xdb, (bytes.len() >> 8) as u8, bytes.len() as u8];
        wrapped.extend_from_slice(&bytes);
        bytes = wrapped;
    }
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec(&format!(
            "sqlite3 :memory: \"SELECT json_valid(x'{hex}',8);\""
        ))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "0\n");
}
