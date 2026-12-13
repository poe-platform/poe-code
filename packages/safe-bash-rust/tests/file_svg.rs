use safe_bash_rust::Shell;

#[test]
fn file_recognizes_svg_content_from_an_extensionless_path_and_stdin() {
    let svg = r#"<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2" fill="red"/></svg>"#;
    let xml = format!("<?xml version=\"1.0\"?>\n{svg}");
    for (content, mime) in [
        (svg, "image/svg+xml"),
        (xml.as_str(), "image/svg+xml"),
        ("<svg/>", "image/svg+xml"),
        ("<svg></svg>", "image/svg+xml"),
        ("<svg\n/>", "image/svg+xml"),
        ("Ordinary invoice total: 123.45\n", "text/plain"),
        ("<svgish/>", "text/plain"),
        ("<svg", "text/plain"),
        ("<SVG/>", "text/plain"),
        ("<?xml version=\"1.0\"?><document/>", "text/xml"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "printf '%s' '{content}' >upload\nfile -b --mime-type upload\nfile -b --mime-type - <upload"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{content}: {result:?}");
        assert_eq!(result.stderr, "", "{content}");
        assert_eq!(result.stdout, format!("{mime}\n{mime}\n"), "{content}");
        assert!(!result.used_typescript_bridge);
    }
}
