use safe_bash_rust::Shell;

#[test]
fn file_nel_text_matches_recorded_file_5_45_results() {
    // Recorded file/libmagic 5.45 results; no native tools run in CI.
    for (bytes, description, mime) in [
        (
            b"hi\x85x\n".as_slice(),
            "ASCII text, with LF, NEL line terminators",
            "text/plain; charset=us-ascii",
        ),
        (
            b"hi\x85",
            "ASCII text, with NEL line terminators",
            "text/plain; charset=us-ascii",
        ),
        (b"hi\n", "ASCII text", "text/plain; charset=us-ascii"),
        (
            b"a\r\nb\rc\nd\x85",
            "ASCII text, with CRLF, CR, LF, NEL line terminators",
            "text/plain; charset=us-ascii",
        ),
        (
            b"caf\xe9\x85",
            "ISO-8859 text, with NEL line terminators",
            "text/plain; charset=iso-8859-1",
        ),
        (
            b"hi\0x\n",
            "data",
            "application/octet-stream; charset=binary",
        ),
        (
            b"hi\x85\0x\n",
            "data",
            "application/octet-stream; charset=binary",
        ),
    ] {
        let escaped: String = bytes.iter().map(|byte| format!("\\{byte:03o}")).collect();
        let (mut shell, _) = Shell::with_memory_fs();
        shell.exec(&format!("printf '{escaped}' >input")).unwrap();
        for operand in ["input", "- <input"] {
            for (args, expected) in [("-b", description), ("-bi", mime)] {
                let result = shell.exec(&format!("file {args} {operand}")).unwrap();
                assert_eq!(result.exit_code, 0, "{bytes:?}: {result:?}");
                assert_eq!(result.stdout, format!("{expected}\n"), "{bytes:?}: {args}");
                assert_eq!(result.stderr, "");
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}
