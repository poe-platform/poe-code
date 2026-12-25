use safe_bash_rust::Shell;

#[test]
fn file_recognizes_postscript_content_before_generic_text() {
    // Human and MIME output recorded with file/libmagic 5.45.
    let content = "%!PS-Adobe-3.0\n%%Pages: 0\n%%EOF\n";
    for (args, expected) in [
        ("-b", "PostScript document text conforming DSC level 3.0"),
        ("-bi", "application/postscript; charset=us-ascii"),
        ("-b --mime-type", "application/postscript"),
        ("-b --mime-encoding", "us-ascii"),
        ("-bi -e soft", "text/plain; charset=us-ascii"),
        ("-b --mime-type -P bytes=13", "text/plain"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "printf '%s' '{content}' >a\nfile {args} a\nfile {args} - <a"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stderr, "", "{args}");
        assert_eq!(result.stdout, format!("{expected}\n{expected}\n"), "{args}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn file_does_not_identify_postscript_from_a_filename_or_embedded_header() {
    for content in ["ordinary text\n", " %!PS-Adobe-3.0\n", "%!PS-Adobe-3.\n"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("printf '%s' '{content}' >a.ps\nfile -bi a.ps"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, "text/plain; charset=us-ascii\n");
        assert!(!result.used_typescript_bridge);
    }
}
