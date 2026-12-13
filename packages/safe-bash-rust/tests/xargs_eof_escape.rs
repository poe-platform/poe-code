use safe_bash_rust::Shell;
use safe_bash_rust::shell::ExecOptions;
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};

#[test]
fn xargs_eof_escape_preserves_complete_arguments_and_quote_errors() {
    let mut failures = Vec::new();
    for (input, options, output, status, error) in [
        ("a\\", "", "[a]", 0, ""),
        ("one\\ two\\", "", "[one two]", 0, ""),
        ("a\\\\", "", "[a\\]", 0, ""),
        ("a\\", "-0", "[a\\]", 0, ""),
        ("'a\\", "", "", 1, "xargs: unmatched quote\n"),
        ("\"a\\", "", "", 1, "xargs: unmatched quote\n"),
    ] {
        for mode in ["", "-L1", "-I{}"] {
            for route in ["stdin", "pipe", "file"] {
                let (mut shell, fs) = Shell::with_memory_fs();
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/input",
                    input.as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
                let file = if route == "file" { "-a /input" } else { "" };
                let replacement = if mode == "-I{}" { " '{}'" } else { "" };
                let command = format!("xargs {options} {mode} {file} printf '[%s]'{replacement}");
                let command = if route == "pipe" {
                    format!("cat /input | {command}")
                } else {
                    command
                };
                let result = shell
                    .exec_with_options(
                        &command,
                        ExecOptions {
                            stdin: (route == "stdin").then(|| input.to_owned()),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                assert!(!result.used_typescript_bridge);
                if (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str(),
                ) != (status, output, error)
                {
                    failures.push(format!("{route} {command} input {input:?}: {result:?}"));
                }
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
