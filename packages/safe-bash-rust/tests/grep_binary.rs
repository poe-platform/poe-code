use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

// Recorded GNU grep 3.11 cases. All input and execution stay in memory.
fn check(flags: &str, pattern: &str, status: i32, output: Option<&[u8]>, diagnostic: bool) {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (input, text) in [
        (
            b"hit\nabc\0hit\nend\n".as_slice(),
            b"hit\nabc\0hit\n".as_slice(),
        ),
        (
            b"a\0hit\0b\0hit\0".as_slice(),
            b"a\0hit\0b\0hit\0\n".as_slice(),
        ),
    ] {
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/a",
            input,
            &Default::default(),
        ))
        .unwrap();
        let script = format!("grep {flags} '{pattern}' a");
        let result = shell.exec(&script).unwrap();
        assert_eq!(result.exit_code, status, "{script}: {input:?}: {result:?}");
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            output.unwrap_or(text),
            "{script}: {input:?}"
        );
        assert_eq!(
            result.stderr,
            if diagnostic {
                "grep: a: binary file matches\n"
            } else {
                ""
            },
            "{script}: {input:?}"
        );
        assert!(!result.used_typescript_bridge, "{script}");
    }
}

#[test]
fn grep_reports_matching_binary_input() {
    for flags in ["", "-E", "-F", "--binary-files=binary"] {
        check(flags, "hit", 0, Some(b""), true);
    }
    check("-E", "h.t", 0, Some(b""), true);
}

#[test]
fn grep_lists_matching_binary_input() {
    check("-l", "hit", 0, Some(b"a\n"), false);
}

#[test]
fn grep_quietly_selects_matching_binary_input() {
    check("-q", "hit", 0, Some(b""), false);
}

#[test]
fn grep_binary_preserves_text_and_no_match_controls() {
    for flags in ["-a", "--binary-files=text"] {
        check(flags, "hit", 0, None, false);
    }
    for flags in ["", "-l", "-q", "-a", "-I", "--binary-files=without-match"] {
        check(flags, "missing", 1, Some(b""), false);
    }
    for flags in ["-I", "--binary-files=without-match"] {
        check(flags, "hit", 1, Some(b""), false);
    }
}

#[test]
fn grep_reports_binary_matches_from_stdin() {
    let (mut shell, _) = Shell::with_memory_fs();
    for command in ["grep", "egrep", "fgrep", "rgrep"] {
        let result = shell
            .exec_with_stream(
                &format!("{command} hit -"),
                [Ok(b"a\0hit\0b\0hit\0".to_vec())].into_iter(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, "", "{command}");
        assert_eq!(
            result.stderr,
            format!("{command}: (standard input): binary file matches\n")
        );
        assert!(!result.used_typescript_bridge, "{command}");
    }
}

#[test]
fn grep_binary_matching_preserves_resource_limits() {
    use safe_bash_rust::{ExecutionBudget, ShellLimits, commands::search::try_run_search_command};

    for failure in ["work", "memory", "cancel"] {
        let mut limits = ShellLimits::default();
        match failure {
            "work" => limits.max_loop_iterations = 0,
            "memory" => limits.max_memory_bytes = 1,
            _ => (),
        }
        let budget = ExecutionBudget::new(limits, None);
        if failure == "cancel" {
            budget.cancel_token.cancel();
        }
        let result = try_run_search_command(
            "grep",
            &["hit".into()],
            "a\0hit\0b\0hit\0",
            &mut "/".into(),
            &mut Default::default(),
            &MemoryVfs::new().fuse(),
            &budget,
            |_, _, _, _| panic!("grep must not delegate execution"),
        )
        .unwrap();
        assert_eq!(result.exit_code, 2, "{failure}: {result:?}");
        assert_eq!(result.stdout, "", "{failure}");
        let message = match failure {
            "work" => "maxLoopIterations",
            "memory" => "Memory budget exceeded",
            _ => "cancelled",
        };
        assert!(result.stderr.contains(message), "{failure}: {result:?}");
        assert_eq!(budget.alloc_guard.current_bytes(), 0, "{failure}");
    }
}

#[test]
fn invalid_utf8_preserves_completed_records_and_valid_selected_bytes() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(fs.as_ref(), b"/bad", b"a\n\xffa\n", &Default::default())).unwrap();
    let mut shell = Shell::new(fs, ShellOptions { mode: BackendMode::NativeOnly, ..Default::default() });
    // These cases agree with GNU grep and the published command. Invalid UTF-8
    // affects the current record; -o checks the bytes selected for publication.
    for (command, output, diagnostic) in [
        ("grep -n . bad", "1:a\n", "grep: bad: binary file matches\n"),
        ("grep -Eo 'a|z' bad", "a\na\n", ""),
        ("grep -Fo a bad", "a\na\n", ""),
        ("grep -Eo a bad", "a\na\n", ""),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (0, output, diagnostic), "{command}");
        assert!(!result.used_typescript_bridge);
    }
    // The published command stops at an invalid selected -o span; -I suppresses
    // its diagnostic while retaining bytes already printed from earlier rows.
    for (command, output, diagnostic) in [
        ("grep -ob . bad", "0:a\n", "grep: bad: binary file matches\n"),
        ("grep -Io . bad", "a\n", ""),
        ("grep -I . bad", "a\n", ""),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (0, output, diagnostic), "{command}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn nul_without_match_is_checked_before_quiet_and_filename_selection() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(fs.as_ref(), b"/nul", b"a\n\0\n", &Default::default())).unwrap();
    let mut shell = Shell::new(fs, ShellOptions { mode: BackendMode::NativeOnly, ..Default::default() });
    for (command, output) in [("grep -Iq . nul", ""), ("grep -IL . nul", "nul\n"), ("grep -Il . nul", "")] {
        let result = shell.exec(command).unwrap();
        assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (1, output, ""), "{command}");
        assert!(!result.used_typescript_bridge);
    }
}
