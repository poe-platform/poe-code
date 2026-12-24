use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC0".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    )
}

// Recorded GNU coreutils 9.4/9.7 status and bytes; no host sort invocation.
#[test]
fn conflicting_output_names_fail_before_creating_or_truncating_files() {
    for args in [
        "-o x -o y",
        "-ox -oy",
        "--output=x --output=y",
        "-ox --output y",
        "-ox -oy -ox",
        "-ox --output=./x",
    ] {
        for existing in [false, true] {
            let mut shell = shell();
            if existing {
                assert_eq!(
                    shell
                        .exec("printf 'keep x' >x; printf 'keep y' >y")
                        .unwrap()
                        .exit_code,
                    0
                );
            }
            let result = shell.exec(&format!("sort {args}")).unwrap();
            assert_eq!(result.exit_code, 2, "{args}: {result:?}");
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, "sort: multiple output files specified\n");
            assert!(!result.used_typescript_bridge);
            if existing {
                let files = shell.exec("cat x y").unwrap();
                assert_eq!(files.exit_code, 0);
                assert_eq!(files.stdout, "keep xkeep y");
            } else {
                assert_eq!(
                    shell.exec("test ! -e x && test ! -e y").unwrap().exit_code,
                    0
                );
            }
        }
    }
}

#[test]
fn identical_output_names_remain_accepted() {
    for args in [
        "-o x -o x",
        "-ox -ox",
        "--output=x --output=x",
        "-ox --output x",
    ] {
        let mut shell = shell();
        assert_eq!(shell.exec("printf keep >x").unwrap().exit_code, 0);
        let result = shell
            .exec(&format!("printf 'b\\na\\n' | sort {args}"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        let output = shell.exec("cat x").unwrap();
        assert_eq!(output.exit_code, 0);
        assert_eq!(output.stdout, "a\nb\n");
    }
}
