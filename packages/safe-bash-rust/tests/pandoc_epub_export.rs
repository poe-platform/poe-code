use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, SafeBashFs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn epub_export_produces_a_readable_package_for_both_formats() {
    for format in ["epub", "epub3"] {
        let fs = MemoryVfs::new();
        let mut shell = Shell::new(
            Arc::new(fs.clone()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("pandoc -f markdown -t {format} -o /book.epub"),
                ExecOptions {
                    stdin: Some("# Ledger\n\nQuarterly total 950.\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let read = shell.exec("pandoc -f epub -t plain /book.epub").unwrap();
        assert_eq!(read.exit_code, 0, "{}", read.stderr);
        assert_eq!(read.stdout, "Ledger\n\nQuarterly total 950.\n");
        let parts = safe_bash_rust::commands::codecs::parse_zip_archive(
            &fs.read_file("/book.epub").unwrap(),
        )
        .unwrap();
        assert_eq!(parts[0].name, "mimetype");
        assert_eq!(parts[0].content, b"application/epub+zip");
        assert!(!parts.iter().any(|part| part.name == "__pandoc_source.md"));
    }
}

#[test]
fn epub_export_serializes_xhtml_and_required_metadata() {
    for source in [
        "First  \nSecond & Ω.\n\n---\n\n<p>Raw&nbsp;HTML<br>tail</p>\n",
        "",
    ] {
        let fs = MemoryVfs::new();
        let mut shell = Shell::new(
            Arc::new(fs.clone()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                "pandoc -f markdown -t epub -M 'title=Ledger <& Ω>' -o /book.epub",
                ExecOptions {
                    stdin: Some(source.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let bytes = fs.read_file("/book.epub").unwrap();
        // OCF requires the first ZIP member to be uncompressed with no extra field.
        assert_eq!(&bytes[8..10], &[0, 0]);
        assert_eq!(&bytes[28..30], &[0, 0]);
        let parts = safe_bash_rust::commands::codecs::parse_zip_archive(&bytes).unwrap();
        for part in parts.iter().filter(|part| part.name != "mimetype") {
            let xml = std::str::from_utf8(&part.content).unwrap();
            office_package_rust::xml::parse(xml, None, None)
                .unwrap_or_else(|error| panic!("{}: {error:?}", part.name));
        }
        let text = |name| {
            let part = parts.iter().find(|part| part.name == name).unwrap();
            std::str::from_utf8(&part.content).unwrap()
        };
        let package = text("EPUB/package.opf");
        for required in [
            "version=\"3.0\"",
            "unique-identifier=\"book-id\"",
            "<dc:identifier id=\"book-id\">",
            "<dc:title>Ledger &lt;&amp; Ω&gt;</dc:title>",
            "<dc:language>und</dc:language>",
            "property=\"dcterms:modified\"",
            "properties=\"nav\"",
        ] {
            assert!(package.contains(required), "missing {required}: {package}");
        }
        assert!(text("EPUB/nav.xhtml").contains("epub:type=\"toc\""));
        assert!(text("EPUB/nav.xhtml").contains("href=\"ch1.xhtml\""));
        let chapter = text("EPUB/ch1.xhtml");
        assert!(chapter.contains("xmlns=\"http://www.w3.org/1999/xhtml\""));
        assert!(chapter.contains("<title>Ledger &lt;&amp; Ω&gt;</title>"));
        if !source.is_empty() {
            assert!(chapter.contains("<br />"));
            assert!(chapter.contains("Raw\u{a0}HTML"));
            assert!(chapter.contains("Second &amp; Ω."));
        }
    }
}
