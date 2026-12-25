use safe_bash_rust::Shell;

// Recorded file/libmagic 5.45 outputs; no native tool is needed at test time.
#[test]
fn file_recognizes_rtf_from_an_extensionless_path_and_stdin() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec(
        "printf '%s\\n' '{\\rtf1\\ansi Hello}' >a\nfile -b a\nfile -bi a\nfile -b - <a\nfile -bi - <a"
    ).unwrap();
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stderr, "");
    assert_eq!(
        result.stdout,
        concat!(
            "Rich Text Format data, version 1, ANSI\n",
            "text/rtf; charset=us-ascii\n",
            "Rich Text Format data, version 1, ANSI\n",
            "text/rtf; charset=us-ascii\n",
        )
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn file_rtf_recognition_respects_headers_exclusions_and_byte_limits() {
    for content in [
        "ordinary text",
        "{\\rtf",
        "{\\rtfx Hello}",
        "prefix {\\rtf1\\ansi Hello}",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "printf '%s\\n' '{content}' >a.rtf\nfile -bi a.rtf"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0);
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, "text/plain; charset=us-ascii\n", "{content}");
        assert!(!result.used_typescript_bridge);
    }
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec(
        "printf '%s\\n' '{\\rtf1\\ansi Hello}' >a\nfile -bi -e soft a\nfile -bi -P bytes=5 a\nfile -bi -e encoding a"
    ).unwrap();
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stderr, "");
    assert_eq!(
        result.stdout,
        concat!(
            "text/plain; charset=us-ascii\n",
            "text/plain; charset=us-ascii\n",
            "text/rtf; charset=binary\n",
        )
    );
    assert!(!result.used_typescript_bridge);
}
