use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::collections::BTreeMap;
use std::sync::Arc;

#[test]
fn date_formats_require_strings_without_fallback() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded jq 1.8.2 string-format errors; native jq is not needed at runtime.
    for name in ["strftime", "strflocaltime"] {
        for format in ["[]", "{}", "null", "true", "false", "0", "1.5"] {
            let filter = format!("try {name}({format}) catch .");
            let result = shell
                .exec_with_options(
                    &format!("jq -c '{filter}'"),
                    ExecOptions {
                        stdin: Some("0".into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{filter}: {result:?}");
            assert_eq!(
                result.stdout,
                format!("\"{name}/1 requires a string format\"\n"),
                "{filter}"
            );
            assert_eq!(result.stderr, "", "{filter}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn string_date_formats_preserve_literals_and_utc_without_fallback() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for name in ["strftime", "strflocaltime"] {
        for (format, expected) in [
            ("", "\"\"\n"),
            ("[] {} null true 0", "\"[] {} null true 0\"\n"),
            (
                "%Y-%m-%dT%H:%M:%S %z %Z",
                "\"1970-01-01T00:00:00 +0000 GMT\"\n",
            ),
        ] {
            for input in ["0", "[1970,0,1,0,0,0,4,0]"] {
                let filter = format!(r#"{name}("{format}")"#);
                let result = shell
                    .exec_with_options(
                        &format!("jq -c '{filter}'"),
                        ExecOptions {
                            stdin: Some(input.into()),
                            env: BTreeMap::from([
                                ("LC_ALL".into(), "C".into()),
                                ("TZ".into(), "UTC".into()),
                            ]),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{input} | {filter}: {result:?}");
                assert_eq!(result.stdout, expected, "{input} | {filter}");
                assert_eq!(result.stderr, "", "{input} | {filter}");
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}
