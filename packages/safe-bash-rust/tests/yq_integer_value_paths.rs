use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use serde::Deserialize;
use std::sync::Arc;

#[derive(Deserialize)]
struct Case {
    input: String,
    expression: String,
    stdout: String,
    stderr: String,
    exit_code: i32,
}

#[test]
fn integer_value_paths_preserve_yaml_key_types() {
    // The 72 mapping cases agree in Mike Farah yq 4.53.3 and 4.54.3.
    // Additional controls cover array indexes and integer ancestors.
    let cases: Vec<Case> =
        serde_json::from_str(include_str!("fixtures/yq-integer-value-paths.json")).unwrap();
    let mut failures = Vec::new();
    for case in cases {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/input.yml",
            case.input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let command = format!(
            "yq -o=json -I=0 '{}' /input.yml",
            case.expression.replace('\'', "'\\''"),
        );
        let result = shell.exec(&command).unwrap();
        assert!(!result.used_typescript_bridge, "{command}");
        let file = run_fuse_future(read_fuse_file(
            fs.as_ref(),
            b"/input.yml",
            &Default::default(),
        ))
        .unwrap();
        if (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str(),
            file.as_slice(),
        ) != (
            case.exit_code,
            case.stdout.as_str(),
            case.stderr.as_str(),
            case.input.as_bytes(),
        ) {
            failures.push(format!(
                "{command}, input {:?}: {result:?}, file {file:?}; expected ({}, {:?}, {:?})",
                case.input, case.exit_code, case.stdout, case.stderr,
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
