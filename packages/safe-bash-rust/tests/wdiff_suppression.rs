use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn wdiff_suppression_matches_gnu() {
    // Recorded GNU wdiff 1.2.2 (Ubuntu 1.2.2-6build1), LC_ALL=C.
    let cases: serde_json::Value =
        serde_json::from_slice(include_bytes!("fixtures/wdiff-suppression.json")).unwrap();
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
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for (index, spellings) in [
            ["", "--"],
            ["-1", "--no-deleted"],
            ["-2", "--no-inserted"],
            ["-12", "--no-deleted --no-inserted"],
            ["-3", "--no-common"],
            ["-13", "--no-deleted --no-common"],
            ["-23", "--no-inserted --no-common"],
            ["-123", "--no-deleted --no-inserted --no-common"],
        ]
        .iter()
        .enumerate()
        {
            for flags in spellings {
                let result = shell.exec(&format!("wdiff {flags} old new")).unwrap();
                let label = format!("{} {flags}", case["name"]);
                assert_eq!(
                    result.exit_code as i64,
                    case["code"].as_i64().unwrap(),
                    "{label}: {result:?}"
                );
                assert_eq!(
                    result.stdout,
                    case["stdout"][index].as_str().unwrap(),
                    "{label}"
                );
                assert_eq!(result.stderr, "", "{label}");
                assert!(!result.used_typescript_bridge, "{label}");
            }
        }
    }
}

#[test]
fn wdiff_suppression_options_and_operands() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell
        .exec("printf 'a old z\\n' > old; printf 'a new z\\n' > new; cp old ./-1")
        .unwrap();
    for (command, stdout) in [
        ("wdiff old --no-deleted new", "a {+new+} z\n"),
        ("wdiff old new -11", "a {+new+} z\n"),
        ("wdiff -1 -- old new", "a {+new+} z\n"),
        ("wdiff -1 -- -1 new", "a {+new+} z\n"),
        ("cat old | wdiff -1 - new", "a {+new+} z\n"),
        ("cat new | wdiff --no-inserted old -", "a [-old-] z\n"),
        ("wdiff -3 -2 -1 old new", ""),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 1, "{command}: {result:?}");
        assert_eq!(result.stdout, stdout, "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
    }
    for command in [
        "wdiff -4 old new",
        "wdiff --no-common=yes old new",
        "wdiff --unknown old new",
        "wdiff -1 old",
        "wdiff -123 - -",
        "wdiff -123 old missing",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 2, "{command}: {result:?}");
        assert_eq!(result.stdout, "", "{command}");
        assert!(!result.stderr.is_empty(), "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
    }
}
