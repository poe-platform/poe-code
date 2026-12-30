use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use serde::Deserialize;
use std::sync::Arc;

#[derive(Deserialize)]
struct Case {
    input: String,
    expression: String,
    stdout: String,
}

#[test]
fn selected_mapping_key_assignments_match_native_yq() {
    // Core cases agree in Mike Farah yq 4.53.3 and 4.54.3. Additional YAML
    // and composition cases use 4.53.3. No reference binary runs in this test.
    let mut failures = Vec::new();
    for (flags, fixture) in [
        (
            "-o=json -I=0",
            include_str!("fixtures/yq-key-assignment.json"),
        ),
        ("", include_str!("fixtures/yq-key-assignment-yaml.json")),
    ] {
        let cases: Vec<Case> = serde_json::from_str(fixture).unwrap();
        for case in cases {
            for in_place in [false, true] {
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
                    "yq {} {flags} '{}' /input.yml",
                    if in_place { "-i" } else { "" },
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
                let (stdout, expected_file) = if in_place {
                    ("", case.stdout.as_bytes())
                } else {
                    (case.stdout.as_str(), case.input.as_bytes())
                };
                if (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str(),
                    file.as_slice(),
                ) != (0, stdout, "", expected_file)
                {
                    failures.push(format!(
                    "{command}, input {:?}: {result:?}, file {:?}; expected {stdout:?}, file {expected_file:?}",
                    case.input, String::from_utf8_lossy(&file),
                ));
                }
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
