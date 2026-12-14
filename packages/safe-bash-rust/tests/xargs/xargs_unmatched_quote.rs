use safe_bash_rust::Shell;
use safe_bash_rust::shell::ExecOptions;
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};

#[test]
fn complete_prefix_survives_unmatched_quote() {
    let mut failures = Vec::new();
    for (mode, input, output) in [
        ("", "a\n'bad", "[a]"),
        ("", "a\n\"bad", "[a]"),
        ("", "a b'bad\nignored", "[a]"),
        ("", "a b\"bad\nignored", "[a]"),
        ("", "'bad", ""),
        ("-r", "\"bad", ""),
        ("-L1", "a\n'bad", "[a]"),
        ("-L2", "a\n'bad", "[a]"),
        ("-L1", "a \nb 'bad", "[a][b]"),
        ("-n2", "a b c 'bad", "[a][b][c]"),
        ("-I{}", "a\nb 'bad", "[a]"),
        ("-I{}", "a 'bad", ""),
    ] {
        for route in ["stdin", "redirect", "pipe", "argfile"] {
            for child in ["printf '[%s]'", "false"] {
                let (mut shell, fs) = Shell::with_memory_fs();
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/input",
                    input.as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
                let replacement = if mode == "-I{}" { " '{}'" } else { "" };
                let file = if route == "argfile" { "-a /input" } else { "" };
                let command = format!("xargs {mode} {file} {child}{replacement}");
                let command = match route {
                    "redirect" => format!("{command} < /input"),
                    "pipe" => format!("cat /input | {command}"),
                    _ => command,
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
                let status = if child == "false" && !output.is_empty() {
                    123
                } else {
                    1
                };
                let stdout = if child == "false" { "" } else { output };
                if (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str(),
                ) != (status, stdout, "xargs: unmatched quote\n")
                {
                    failures.push(format!("{route} {command} input {input:?}: {result:?}"));
                }
                let retained = shell.exec("cat /input").unwrap();
                assert_eq!(retained.stdout, input);
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
