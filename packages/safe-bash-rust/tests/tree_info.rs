use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell(fs: &MemoryVfs) -> Shell {
    Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn infofiles_match_recorded_tree_2_2_1_output() {
    // The comparator is used only to record fixtures, never during tests.
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/tree-info.json")).unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let fs = MemoryVfs::new();
        let mut shell = shell(&fs);
        let setup = shell.exec(case["setup"].as_str().unwrap()).unwrap();
        assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
        let before = fs.export_entries().unwrap();
        let args = case["args"]
            .as_array()
            .unwrap()
            .iter()
            .map(|arg| format!("'{}'", arg.as_str().unwrap().replace('\'', "'\\''")))
            .collect::<Vec<_>>()
            .join(" ");
        let result = shell
            .exec(&format!("LC_ALL=C TZ=UTC0 tree {args}"))
            .unwrap();
        assert_eq!(
            result.exit_code as i64,
            case["exit"].as_i64().unwrap(),
            "{}",
            case["name"]
        );
        assert_eq!(
            result.stdout,
            case["stdout"].as_str().unwrap(),
            "{}",
            case["name"]
        );
        assert_eq!(
            result.stderr,
            case["stderr"].as_str().unwrap(),
            "{}",
            case["name"]
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before, "{}", case["name"]);
    }
}

#[test]
fn infofiles_obey_input_work_filesystem_and_output_limits() {
    for (limits, diagnostic) in [
        (
            ShellLimits {
                max_input_bytes: 4,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_loop_iterations: 1,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
        (
            ShellLimits {
                max_filesystem_operations: 1,
                ..Default::default()
            },
            "maxFileSystemOperations",
        ),
        (
            ShellLimits {
                max_output_bytes: 10,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        let fs = MemoryVfs::new();
        let mut shell = shell(&fs);
        assert_eq!(
            shell
                .exec("mkdir r; touch r/a.txt; printf 'r/a.txt\\n\\tlong comment\\n' > info")
                .unwrap()
                .exit_code,
            0
        );
        shell.set_limits(limits);
        let error = shell.exec("tree --infofile=info r").unwrap_err();
        assert!(error.contains(diagnostic), "{error}");
    }
}
