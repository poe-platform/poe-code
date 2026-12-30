use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn count_summaries_follow_record_terminators_across_input_changes() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Counts and stdout bytes recorded against ripgrep 16.0.0 and 11.0.2.
    for (records, line_count, match_count) in [
        ("b|bb|c|", "2", "3"),
        ("bb|c|", "1", "2"),
        ("", "", ""),
        ("c|d|", "", ""),
        ("b|bb|c|", "2", "3"),
    ] {
        for (flags, terminator) in [("", "\n"), ("--null-data", "\0")] {
            let input = records.replace('|', terminator);
            run_fuse_future(write_fuse_file(
                fs.as_ref(),
                b"/input",
                input.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            for text in ["", "-a"] {
                for (count_flag, count) in [("-c", line_count), ("--count-matches", match_count)] {
                    for (route, prefix) in [
                        ("", ""),
                        ("< /input", ""),
                        ("-H /input", "/input:"),
                        ("-H -0 /input", "/input\0"),
                    ] {
                        let command = format!("rg {flags} {text} {count_flag} b {route}");
                        let result = shell
                            .exec_with_options(
                                &command,
                                ExecOptions {
                                    stdin: Some(input.clone()),
                                    ..Default::default()
                                },
                            )
                            .unwrap();
                        let expected = if count.is_empty() {
                            String::new()
                        } else {
                            format!("{prefix}{count}{terminator}")
                        };
                        assert_eq!(
                            (
                                result.exit_code,
                                result.stdout.as_bytes(),
                                result.stderr.as_str()
                            ),
                            (i32::from(count.is_empty()), expected.as_bytes(), ""),
                            "{command} on {input:?}"
                        );
                        assert!(!result.used_typescript_bridge, "{command}");
                        assert_eq!(
                            run_fuse_future(read_fuse_file(
                                fs.as_ref(),
                                b"/input",
                                &Default::default()
                            ))
                            .unwrap(),
                            input.as_bytes(),
                            "{command} changed its input"
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn multiline_and_zero_count_summaries_keep_filename_separators_independent() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input",
        b"b\0bb\0c\0",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (args, expected, status) in [
        ("-U --null-data -c bb", "/input:1\0", 0),
        ("-U --null-data --count-matches b", "/input:3\0", 0),
        ("-U --null-data -c -0 bb", "/input\01\0", 0),
        ("--null-data -c --include-zero absent", "/input:0\0", 1),
        ("-U --null-data -c --include-zero absent", "/input:0\0", 1),
        ("-a -c -0 b", "/input\01\n", 0),
        ("-U -a -c -0 bb", "/input\01\n", 0),
    ] {
        let command = format!("rg -H {args} /input");
        let result = shell.exec(&command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_bytes(),
                result.stderr.as_str()
            ),
            (status, expected.as_bytes(), ""),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
