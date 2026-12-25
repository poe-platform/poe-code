use safe_bash_rust::{Shell, ShellLimits};

#[test]
fn file_exclusion_options_match_recorded_file_5_45_results() {
    // Recorded file/libmagic 5.45 results; CI does not invoke a native tool.
    for (args, expected) in [
        ("-b -e json longname", "ASCII text\n"),
        ("-bi -e soft a", "text/plain; charset=us-ascii\n"),
        ("--exclude-quiet unknown a", "a: ASCII text\n"),
        ("-bejson longname", "ASCII text\n"),
        ("-b --exclude=json longname", "ASCII text\n"),
        ("-b --exclude json longname", "ASCII text\n"),
        ("-b --exclude-quiet=json longname", "ASCII text\n"),
        ("-b --exclude-q json longname", "ASCII text\n"),
        ("-b -e json -e text longname", "data\n"),
        (
            "-bi -e text longname",
            "application/json; charset=us-ascii\n",
        ),
        (
            "-bi -e ascii a",
            "application/octet-stream; charset=us-ascii\n",
        ),
        (
            "-bi -e encoding longname",
            "application/json; charset=binary\n",
        ),
        ("-bi -e encoding a", "text/plain; charset=binary\n"),
        ("-bk -e json longname", "ASCII text\n"),
        ("-bk -e text longname", "JSON text data\\012- data\n"),
        (
            "-bki -e text longname",
            "application/json\\012- application/octet-stream; charset=us-ascii\n",
        ),
        ("-b -e json empty", "empty\n"),
        ("-b -e json - <longname", "ASCII text\n"),
        ("-b -e json -f names", "ASCII text\n"),
        (
            "-b -f names -e json longname",
            "JSON text data\nASCII text\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!(
            "printf 'hello\\n' >a; printf '{{\"x\":1}}\\n' >longname; touch empty; printf 'longname\\n' >names; file {args}"
        )).unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stderr, "", "{args}");
        assert_eq!(result.stdout, expected, "{args}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn file_binary_classifier_exclusions_remain_independent() {
    let mut cdf = vec![0; 512];
    cdf[..8].copy_from_slice(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    cdf[28..30].copy_from_slice(&[0xfe, 0xff]);
    let mut tar = vec![0; 512];
    tar[257..262].copy_from_slice(b"ustar");
    for (bytes, args, mime) in [
        (
            b"\x89PNG\r\n\x1a\n".as_slice(),
            "-e soft",
            "application/octet-stream",
        ),
        (b"\x1f\x8b", "-e compress", "application/gzip"),
        (b"\x1f\x8b", "-e soft", "application/octet-stream"),
        (cdf.as_slice(), "-e cdf", "application/octet-stream"),
        (cdf.as_slice(), "-e soft", "application/x-ole-storage"),
        (tar.as_slice(), "-e tar -e soft", "application/octet-stream"),
        (tar.as_slice(), "-e soft", "application/x-tar"),
    ] {
        let escaped: String = bytes.iter().map(|byte| format!("\\{byte:03o}")).collect();
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "printf '{escaped}' | file -b --mime-type {args} -"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stdout, format!("{mime}\n"));
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn file_exclusions_preserve_input_and_output_budgets() {
    for (limits, expected) in [
        (
            ShellLimits {
                max_input_bytes: 4,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 4,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        for script in ["file -b -e json longname", "file -b -e json -"] {
            let (mut shell, _) = Shell::with_memory_fs();
            shell.exec("printf '{\"x\":1}\\n' >longname").unwrap();
            shell.set_limits(limits.clone());
            let error = shell
                .exec_with_stream(script, [Ok(b"{\"x\":1}\n".to_vec())].into_iter())
                .expect_err(&format!("{expected}: {script}"));
            assert!(error.contains(expected), "{script}: {error}");
        }
    }
}

#[test]
fn file_exclusions_skip_the_requested_classifier_only() {
    for (content, args, mime) in [
        ("%%PDF-1.7\\n", "-e soft", "text/plain"),
        ("#!/bin/sh\\necho hi\\n", "-e soft", "text/plain"),
        ("<html>hello</html>\\n", "-e soft", "text/plain"),
        ("a,b\\n1,2\\n", "-e csv", "text/plain"),
        ("a,b\\n1,2\\n", "-e soft", "text/csv"),
        ("a,b\\n1,2\\n", "-e text", "text/csv"),
        ("a,b\\n1,2\\n", "-e encoding", "text/plain"),
        ("a,b\\n1,2\\n", "-e csv -e text", "application/octet-stream"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "printf '{content}' | file -b --mime-type {args} -"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stderr, "", "{args}");
        assert_eq!(result.stdout, format!("{mime}\n"), "{args}: {content}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn file_accepts_known_exclusions_and_rejects_invalid_arguments() {
    let (mut shell, _) = Shell::with_memory_fs();
    for name in [
        "apptype", "ascii", "cdf", "compress", "csv", "elf", "encoding", "soft", "tar", "json",
        "simh", "text", "tokens",
    ] {
        let result = shell
            .exec(&format!("printf 'hello\\n' | file -b -e {name} -"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{name}: {result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
    for args in [
        "-e unknown -",
        "--exclude=unknown -",
        "--exclude= -",
        "-e",
        "--exclude",
        "--exclude-quiet",
    ] {
        let result = shell.exec(&format!("file {args}")).unwrap();
        assert_ne!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
    }
}
