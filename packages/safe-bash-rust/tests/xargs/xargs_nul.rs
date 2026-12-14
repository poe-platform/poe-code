use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::run_fuse_future;
use safe_bash_rust::{
    BackendMode, ExecOptions, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell, ShellOptions,
};
use std::sync::Arc;

const WARNING: &str = "xargs: WARNING: a NUL character occurred in the input.  It cannot be passed through in the argument list.  Did you mean to use the --null option?\n";

#[test]
fn xargs_ordinary_nul_truncates_tokens_and_warns_once_per_invocation() {
    let (mut shell, _) = Shell::with_memory_fs();
    let mut failures = Vec::new();
    for (input, options, output, status, error) in [
        ("a\0b c\n", "", "[a][c]", 0, WARNING),
        ("\0", "-r", "[]", 0, WARNING),
        ("a\nSTOP\nb\0c", "-E STOP", "[a]", 0, ""),
        ("a\nb\0c\nd\n", "", "[a][b][d]", 0, WARNING),
        ("a\0b c\0d\0e f", "", "[a][c][f]", 0, WARNING),
        ("\0a \0b c\n", "", "[][][c]", 0, WARNING),
        ("'b\0c d' e\n", "", "[b][e]", 0, WARNING),
        ("b\0\"c d\" e\n", "", "[b][e]", 0, WARNING),
        ("b\\\0c d\n", "", "[b][d]", 0, WARNING),
        ("b\0c\\ d e\n", "", "[b][e]", 0, WARNING),
        ("a\0b\tc d\n", "", "[a][c][d]", 0, WARNING),
        ("a\0b c\0d e", "-n1", "[a][c][e]", 0, WARNING),
        ("a\nb\0c d\ne\n", "-L1", "[a][b][d][e]", 0, WARNING),
        ("a\0b c\nd\n", "-I{}", "[a][d]", 0, WARNING),
        ("a \0b c\nd\n", "-I{}", "[a ][d]", 0, WARNING),
        ("\0a\n\0b\nc\n", "-I{}", "[][][c]", 0, WARNING),
        ("\0a", "-I{}", "[]", 0, WARNING),
        ("a b\0c d\n", "-E b", "[a]", 0, WARNING),
        ("a\nb\0c\nd\n", "-0", "[a\nb][c\nd\n]", 0, ""),
        ("a\0b\0", "-d '\\0'", "[a][b]", 0, ""),
        (
            "a\0b,c",
            "-d,",
            "",
            2,
            "xargs: NUL in non-NUL-delimited input\n",
        ),
        ("a b\n", "", "[a][b]", 0, ""),
    ] {
        for route in ["stdin", "pipe", "file"] {
            let replacement = if options == "-I{}" { " '{}'" } else { "" };
            let file = if route == "file" { "-a /input" } else { "" };
            let command = format!("xargs {options} {file} printf '[%s]'{replacement}");
            let command = match route {
                "pipe" => format!("cat | {command}"),
                "file" => format!("cat > /input; {command}"),
                _ => command,
            };
            let result = shell
                .exec_with_options(
                    &command,
                    ExecOptions {
                        stdin: Some(input.into()),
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
                failures.push(format!("{route} {options} {input:?}: {result:?}"));
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn xargs_nul_preserves_child_status_diagnostics_and_file_identity() {
    for profile in ["memory", "mount", "overlay"] {
        let memory = Arc::new(MemoryVfs::new().fuse());
        let fs: Arc<dyn FuseFileSystem> = match profile {
            "memory" => memory,
            "mount" => Arc::new(
                MountFuse::new(vec![FuseMount {
                    path: "/".into(),
                    core: memory,
                    read_only: false,
                }])
                .unwrap(),
            ),
            "overlay" => {
                Arc::new(OverlayFuse::new(memory, Arc::new(MemoryVfs::new().fuse())).unwrap())
            }
            _ => unreachable!(),
        };
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for route in ["stdin", "pipe", "file"] {
            for (child_status, expected_status, batches) in [
                (0, 0, 2),
                (1, 123, 2),
                (126, 123, 2),
                (127, 123, 2),
                (255, 124, 1),
            ] {
                let setup = shell.exec("printf 'a\\000discarded\\nb\\000discarded\\n' >arguments; chmod 640 arguments; ln arguments input-alias; touch report; chmod 600 report; ln report report-alias").unwrap();
                assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
                let command = format!(
                    "xargs {} -n1 sh -c 'printf \"[%s]\" \"$1\" >>report; printf diagnostic >&2; exit {child_status}' sh",
                    if route == "file" { "-a arguments" } else { "" }
                );
                let command = if route == "pipe" {
                    format!("cat arguments | {command}")
                } else {
                    command
                };
                let result = shell.exec_with_options(
                    &format!("exec 3<input-alias; exec 4<report-alias; {command}; status=$?; stat -c '%a %h' arguments input-alias report report-alias; rm arguments report; cat <&3; cat <&4; exec 3<&-; exec 4<&-; cat input-alias report-alias; stat -c '%a %h' input-alias report-alias; rm input-alias report-alias; find / -type f; exit \"$status\""),
                    ExecOptions { stdin: (route == "stdin").then(|| "a\0discarded\nb\0discarded\n".into()), ..Default::default() },
                ).unwrap();
                let report = if batches == 1 { "[a]" } else { "[a][b]" };
                let expected = format!(
                    "640 2\n640 2\n600 2\n600 2\na\0discarded\nb\0discarded\n{report}a\0discarded\nb\0discarded\n{report}640 1\n600 1\n"
                );
                assert_eq!(
                    (
                        result.exit_code,
                        result.stdout.as_str(),
                        result.stderr.as_str()
                    ),
                    (
                        expected_status,
                        expected.as_str(),
                        format!("{WARNING}{}", "diagnostic".repeat(batches)).as_str()
                    ),
                    "{profile}/{route}/{child_status}"
                );
                assert!(!result.used_typescript_bridge);
            }
        }
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}

#[test]
fn xargs_nul_still_scans_quote_errors_after_truncation() {
    let (mut shell, _) = Shell::with_memory_fs();
    for input in ["a b\0'c", "a b\0\"c\n", "a 'b\0c\n"] {
        let result = shell
            .exec_with_options(
                "xargs -n1 printf '[%s]'",
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (
                1,
                "[a]",
                format!("{WARNING}xargs: unmatched quote\n").as_str()
            ),
            "{input:?}"
        );
    }
}
