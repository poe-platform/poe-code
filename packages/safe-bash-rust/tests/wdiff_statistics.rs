use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn wdiff_statistics_matches_gnu() {
    // Recorded GNU wdiff 1.2.2, LC_ALL=C. Reference commands never run in tests.
    let cases: serde_json::Value =
        serde_json::from_slice(include_bytes!("fixtures/wdiff-statistics.json")).unwrap();
    for case in cases.as_array().unwrap() {
        let fs = MemoryVfs::new();
        for (path, key) in [("/old", "old"), ("/new", "new"), ("/-s", "old")] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path.as_bytes(),
                case[key].as_str().unwrap().as_bytes(),
                &Default::default(),
            ))
            .unwrap();
        }
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let command = case["command"].as_str().unwrap();
        let command = if !case["stdin"].as_str().unwrap().is_empty() {
            format!(
                "printf '%s' '{}' | {command}",
                case["stdin"].as_str().unwrap()
            )
        } else {
            command.to_owned()
        };
        let result = shell.exec(&command).unwrap();
        let label = case["name"].as_str().unwrap();
        assert_eq!(
            result.exit_code as i64,
            case["code"].as_i64().unwrap(),
            "{label}: {result:?}"
        );
        assert_eq!(result.stdout, case["stdout"].as_str().unwrap(), "{label}");
        assert_eq!(result.stderr, "", "{label}");
        assert!(!result.used_typescript_bridge, "{label}");
    }
}

#[test]
fn wdiff_statistics_rejects_invalid_options_and_operands() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.exec("printf one > old; printf two > new").unwrap();
    for command in [
        "wdiff --statistics=yes old new",
        "wdiff -sx old new",
        "wdiff -s old",
        "wdiff -s - -",
        "wdiff -s old missing",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 2, "{command}: {result:?}");
        assert_eq!(result.stdout, "", "{command}");
        assert!(!result.stderr.is_empty(), "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
    }
}
