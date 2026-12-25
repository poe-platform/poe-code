use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use serde::Deserialize;
use std::sync::Arc;

#[derive(Deserialize)]
struct Case {
    name: String,
    args: Vec<String>,
    stdin: String,
    file: bool,
    stdout: String,
    stderr: String,
    #[serde(rename = "exitCode")]
    exit_code: i32,
}

#[test]
fn initial_tab_matches_recorded_gnu_prefixes() {
    // Share the recorded GNU bytes with the TypeScript renderer's tests.
    let cases: Vec<Case> = serde_json::from_str(include_str!(
        "../../safe-bash-command-grep/src/output-format-cases.json"
    ))
    .unwrap();
    for case in cases.into_iter().filter(|case| {
        !case.args.iter().any(|arg| arg.starts_with("--color"))
            && (case.args.iter().any(|arg| arg.contains('T'))
                || case.name == "unaligned neighbor"
                || case.name == "nine byte ordinary line number")
    }) {
        let fs = Arc::new(MemoryVfs::new().fuse());
        if case.file {
            run_fuse_future(write_fuse_file(
                fs.as_ref(),
                b"/input",
                case.stdin.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
        }
        let mut shell = Shell::new(
            fs,
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let args = case
            .args
            .iter()
            .map(|arg| format!("'{arg}'"))
            .collect::<Vec<_>>()
            .join(" ");
        let command = format!("grep {args}{}", if case.file { " input" } else { "" });
        let result = shell
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: (!case.file).then_some(case.stdin),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, case.exit_code, "{}", case.name);
        assert_eq!(result.stdout, case.stdout, "{}", case.name);
        assert_eq!(result.stderr, case.stderr, "{}", case.name);
        assert!(!result.used_typescript_bridge, "{}", case.name);
    }
}
