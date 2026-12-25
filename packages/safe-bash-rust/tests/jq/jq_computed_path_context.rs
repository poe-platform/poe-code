use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

// Recorded jq 1.8.2 cases 1123–1135, 1290, 1294, and 1302, plus valid-path controls.
#[test]
fn computed_paths_preserve_catchable_access_context() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    for (filter, input, expected) in [
        (
            r##"try path(.a | map(select(.b == 0))) catch ."##,
            r##"{"a":[{"b":0}]}"##,
            r##""Invalid path expression with result [{\"b\":0}]""##,
        ),
        (
            r##"try path(.a | map(select(.b == 0)) | .[0]) catch ."##,
            r##"{"a":[{"b":0}]}"##,
            r##""Invalid path expression near attempt to access element 0 of [{\"b\":0}]""##,
        ),
        (
            r##"try path(.a | map(select(.b == 0)) | .c) catch ."##,
            r##"{"a":[{"b":0}]}"##,
            r##""Invalid path expression near attempt to access element \"c\" of [{\"b\":0}]""##,
        ),
        (
            r##"try path(.a | map(select(.b == 0)) | .[]) catch ."##,
            r##"{"a":[{"b":0}]}"##,
            r##""Invalid path expression near attempt to iterate through [{\"b\":0}]""##,
        ),
        (
            r##"try ((map(select(.a == 1))[].b) = 10) catch ."##,
            r##"[{"a":0},{"a":1}]"##,
            r##""Invalid path expression near attempt to iterate through [{\"a\":1}]""##,
        ),
        (
            r##"try ((map(select(.a == 1))[].a) |= .+1) catch ."##,
            r##"[{"a":0},{"a":1}]"##,
            r##""Invalid path expression near attempt to iterate through [{\"a\":1}]""##,
        ),
        (
            r##"try (def x: reverse; x=10) catch ."##,
            r##"[0,1,2]"##,
            r##""Invalid path expression with result [2,1,0]""##,
        ),
        (
            r##"path(.a[] | select(.b == 0) | .b)"##,
            r##"{"a":[{"b":0}]}"##,
            r##"["a",0,"b"]"##,
        ),
        (
            r##"(.a[] | select(.b == 0) | .b) |= .+1"##,
            r##"{"a":[{"b":0}]}"##,
            r##"{"a":[{"b":1}]}"##,
        ),
    ] {
        let result = shell
            .exec_with_options(
                &format!("jq -nc '{input} | {filter}'"),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
        assert_eq!(result.stdout, format!("{expected}\n"), "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn computed_paths_cannot_catch_loop_exhaustion() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_loop_iterations: 3,
        ..ShellLimits::default()
    });
    let result = shell
        .exec("jq -nc 'try path([while(true; .)]) catch 42'")
        .unwrap();
    assert_eq!(result.exit_code, 5);
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "jq: maxLoopIterations limit exceeded\n");
    assert!(!result.used_typescript_bridge);
}
