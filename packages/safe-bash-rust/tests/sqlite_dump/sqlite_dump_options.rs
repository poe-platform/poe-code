use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn dump_options_restore_selected_data_and_schema() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/sqlite-dump-options.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("fixtures must be an array")
    };
    for case in cases {
        let get = |key| match case.get(key) {
            Some(Value::String(value)) => String::from_utf16(value).unwrap(),
            _ => String::new(),
        };
        let (mut shell, fs) = Shell::with_memory_fs();
        let mut source = get("source");
        let database = if case.get("imported") == Some(&Value::Bool(true)) {
            let bytes: &[u8] = match get("name").as_str() {
                "statistics " | "statistics --nosys" | "statistics --data-only --nosys" => {
                    include_bytes!("../fixtures/sqlite-dump-recordings/statistics.db")
                }
                "imported rowids" => include_bytes!("../fixtures/sqlite-dump-recordings/rowids.db"),
                "quoted Unicode patterns" => {
                    include_bytes!("../fixtures/sqlite-dump-recordings/quoted-unicode.db")
                }
                name => panic!("Missing recorded database: {name}"),
            };
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/source.db",
                bytes,
                &Default::default(),
            ))
            .unwrap();
            source.clear();
            "/source.db"
        } else {
            ":memory:"
        };
        let command = if case.get("command").is_some() {
            get("command")
        } else {
            format!(".dump {}", get("args"))
        };
        let dump = shell
            .exec_with_options(
                &format!("sqlite3 {database}"),
                ExecOptions {
                    stdin: Some(format!("{source}{command}\n")),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!dump.used_typescript_bridge);
        if case.get("error").is_some() {
            assert_eq!(dump.exit_code, 1, "{}: {dump:?}", get("name"));
            assert_eq!(dump.stdout, "");
            assert!(dump.stderr.contains(&get("error")), "{dump:?}");
        } else {
            assert_eq!(dump.exit_code, 0, "{}: {dump:?}", get("name"));
            assert_eq!(dump.stderr, "");
            assert_eq!(dump.stdout, get("dump"), "{}", get("name"));
        }
    }
}
