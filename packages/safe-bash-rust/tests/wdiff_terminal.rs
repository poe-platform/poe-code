use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn wdiff_terminal_matches_gnu() {
    // Recorded GNU wdiff 1.2.2 (Ubuntu 1.2.2-6build1), LC_ALL=C.
    // Exact control bytes and diagnostics; no host terminal database at runtime.
    let cases: serde_json::Value =
        serde_json::from_slice(include_bytes!("fixtures/wdiff-terminal.json")).unwrap();
    for case in cases.as_array().unwrap() {
        let fs = MemoryVfs::new();
        for (path, key) in [("/old", "old"), ("/new", "new")] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path.as_bytes(),
                case[key].as_str().unwrap().as_bytes(),
                &Default::default(),
            ))
            .unwrap();
        }
        let mut options = ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        };
        if let Some(term) = case["term"].as_str() {
            options.env.insert("TERM".into(), term.into());
        }
        let mut shell = Shell::new(Arc::new(fs.fuse()), options);
        let flags = case["flags"]
            .as_array()
            .unwrap()
            .iter()
            .map(|flag| flag.as_str().unwrap())
            .collect::<Vec<_>>()
            .join(" ");
        let result = shell.exec(&format!("wdiff {flags} old new")).unwrap();
        let label = case["name"].as_str().unwrap();
        assert_eq!(
            result.exit_code as i64,
            case["code"].as_i64().unwrap(),
            "{label}: {result:?}"
        );
        assert_eq!(result.stdout, case["stdout"].as_str().unwrap(), "{label}");
        assert_eq!(result.stderr, case["stderr"].as_str().unwrap(), "{label}");
        assert!(!result.used_typescript_bridge, "{label}");
    }
}

#[test]
fn wdiff_terminal_uses_shell_environment_and_preserves_overstruck_bytes() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("TERM".into(), "unknown".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    );
    shell
        .exec("printf '\\303\\251' > old; printf '\\377' > new")
        .unwrap();
    let result = shell.exec("TERM=xterm wdiff -tl old new").unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stderr, "");
    // GNU wdiff 1.2.2, LC_ALL=C: overstrike bytes, including invalid UTF-8.
    assert_eq!(
        safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
        b"\x1b[4m_\x08\xc3_\x08\xa9\x1b[24m\x1b[7m\xff\x08\xff\x1b[27m"
    );
    assert!(!result.used_typescript_bridge);
    let result = shell.exec("wdiff -t old new").unwrap();
    assert_eq!(result.exit_code, 2);
    assert_eq!(result.stdout, "");
    assert_eq!(
        result.stderr,
        "wdiff: terminal type `unknown' is not defined\n"
    );
}
