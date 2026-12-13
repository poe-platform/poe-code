use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions, commands::codecs::parse_zip_archive,
};
use std::sync::Arc;

const LEDGER: &str = "# Ledger\n\nQuarterly total 950.\n";

fn document(source: &str) -> Vec<u8> {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec_with_options(
            "pandoc -f markdown -t odt -o result.odt",
            ExecOptions {
                stdin: Some(source.into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/result.odt",
        &Default::default(),
    ))
    .unwrap()
}

#[test]
fn odt_keeps_table_headers_separate_from_body_rows() {
    let bytes = document("| Name | Count |\n|---|---|\n| café | 7 |\n");
    let entries = parse_zip_archive(&bytes).unwrap();
    let content = std::str::from_utf8(
        &entries
            .iter()
            .find(|entry| entry.name == "content.xml")
            .unwrap()
            .content,
    )
    .unwrap();
    office_package_rust::xml::parse(content, None, None).unwrap();
    assert!(content.contains(concat!(
        "<table:table><table:table-header-rows><table:table-row>",
        "<table:table-cell office:value-type=\"string\"><text:p>Name</text:p></table:table-cell>",
        "<table:table-cell office:value-type=\"string\"><text:p>Count</text:p></table:table-cell>",
        "</table:table-row></table:table-header-rows><table:table-row>",
        "<table:table-cell office:value-type=\"string\"><text:p>café</text:p></table:table-cell>",
        "<table:table-cell office:value-type=\"string\"><text:p>7</text:p></table:table-cell>",
        "</table:table-row></table:table>"
    )), "{content}");
}

#[test]
fn odt_preserves_inline_code_style_and_text() {
    // Source Text is the character style recognized as Code by upstream Pandoc.
    for (source, expected) in [
        (
            "Before `token` after.",
            "<text:p>Before <text:span text:style-name=\"Source_20_Text\">token</text:span> after.</text:p>",
        ),
        (
            "# **`<résumé> &  value`**",
            "<text:h text:outline-level=\"1\"><text:span text:style-name=\"Strong\"><text:span text:style-name=\"Source_20_Text\">&lt;résumé&gt;<text:s/>&amp;<text:s/><text:s/>value</text:span></text:span></text:h>",
        ),
        (
            "[`a < b`](https://example.com)",
            "<text:a xlink:type=\"simple\" xlink:href=\"https://example.com\"><text:span text:style-name=\"Source_20_Text\">a<text:s/>&lt;<text:s/>b</text:span></text:a>",
        ),
    ] {
        let entries = parse_zip_archive(&document(source)).unwrap();
        let part = |name| {
            std::str::from_utf8(&entries.iter().find(|e| e.name == name).unwrap().content)
                .unwrap()
        };
        let content = part("content.xml");
        assert!(content.contains(expected), "{source:?}: {content}");
        let styles = part("styles.xml");
        assert!(styles.contains(
            "<style:style style:name=\"Source_20_Text\" style:display-name=\"Source Text\" style:family=\"text\"><style:text-properties fo:font-family=\"monospace\"/></style:style>"
        ), "{styles}");
    }
}

#[test]
fn odt_preserves_quotation_paragraphs_and_inline_formatting() {
    let entries = parse_zip_archive(&document(
        "Before.\n\n> Quoted **words**.\n>\n> Second *paragraph*.\n>\n> > Nested quote.\n>\n> <div>\n> Wrapped.\n> </div>\n>\n> - Quoted item.\n\nAfter.\n",
    ))
    .unwrap();
    let part = |name| {
        std::str::from_utf8(&entries.iter().find(|entry| entry.name == name).unwrap().content)
            .unwrap()
    };
    let content = part("content.xml");
    for paragraph in [
        "Quoted <text:span text:style-name=\"Strong\">words</text:span>.",
        "Second <text:span text:style-name=\"Emph\">paragraph</text:span>.",
        "Nested quote.",
        "Wrapped.",
        "Quoted item.",
    ] {
        assert!(
            content.contains(&format!(
                "<text:p text:style-name=\"Quotations\">{paragraph}</text:p>"
            )),
            "missing quoted paragraph {paragraph}: {content}"
        );
    }
    assert!(content.contains("<text:p>Before.</text:p>"));
    assert!(content.contains("<text:p>After.</text:p>"));
    assert!(content.contains("<text:list text:style-name=\"Bullet\"><text:list-item><text:p text:style-name=\"Quotations\">Quoted item.</text:p></text:list-item></text:list>"));
    let styles = part("styles.xml");
    assert!(styles.contains("<style:style style:name=\"Quotations\" style:family=\"paragraph\"><style:paragraph-properties fo:margin-left=\"0.5in\" fo:margin-right=\"0.5in\"/></style:style>"));
}

#[test]
fn odt_contains_an_opendocument_text_package() {
    let bytes = document(LEDGER);
    let entries = parse_zip_archive(&bytes).unwrap();
    assert_eq!(entries[0].name, "mimetype");
    assert_eq!(
        entries[0].content,
        b"application/vnd.oasis.opendocument.text"
    );
    assert_eq!(&bytes[8..10], &[0, 0], "mimetype must be stored");
    let part = |name| {
        String::from_utf8(
            entries
                .iter()
                .find(|e| e.name == name)
                .unwrap_or_else(|| panic!("missing {name}"))
                .content
                .clone(),
        )
        .unwrap()
    };
    let content = part("content.xml");
    assert!(content.contains("<office:document-content"));
    assert!(content.contains("<office:body><office:text>"));
    assert!(content.contains("<text:h text:outline-level=\"1\">Ledger</text:h>"));
    assert!(content.contains("<text:p>Quarterly total 950.</text:p>"));
    assert!(part("styles.xml").contains("<office:document-styles"));
    let manifest = part("META-INF/manifest.xml");
    for path in ["/", "content.xml", "styles.xml"] {
        assert!(manifest.contains(&format!("manifest:full-path=\"{path}\"")));
    }
}

#[test]
fn odt_code_blocks_are_preformatted_and_preserve_whitespace() {
    // Pandoc 3.10.1 reads these paragraphs as one CodeBlock with exact text.
    for (code, lines) in [
        (
            "line one\n  line two",
            &[
                "line<text:s text:c=\"1\"/>one",
                "<text:s text:c=\"2\"/>line<text:s text:c=\"1\"/>two",
            ][..],
        ),
        (
            "  <résumé> &  \n\n    end  ",
            &[
                "<text:s text:c=\"2\"/>&lt;résumé&gt;<text:s text:c=\"1\"/>&amp;<text:s text:c=\"2\"/>",
                "",
                "<text:s text:c=\"4\"/>end<text:s text:c=\"2\"/>",
            ][..],
        ),
        ("", &[""][..]),
    ] {
        let entries = parse_zip_archive(&document(&format!(
            "# Heading\n\nBefore.\n\n```text\n{code}\n```\n\nAfter.\n"
        )))
        .unwrap();
        let part = |name| {
            std::str::from_utf8(&entries.iter().find(|e| e.name == name).unwrap().content).unwrap()
        };
        let content = part("content.xml");
        let expected = lines
            .iter()
            .map(|line| format!("<text:p text:style-name=\"Preformatted_20_Text\">{line}</text:p>"))
            .collect::<String>();
        assert!(content.contains(&expected), "{code:?}: {content}");
        assert!(content.contains("<text:h text:outline-level=\"1\">Heading</text:h>"));
        assert!(content.contains("<text:p>Before.</text:p>"));
        assert!(content.contains("<text:p>After.</text:p>"));
        let styles = part("styles.xml");
        assert!(styles.contains(
            "<style:style style:name=\"Preformatted_20_Text\" style:display-name=\"Preformatted Text\" style:family=\"paragraph\"><style:text-properties fo:font-family=\"monospace\"/></style:style>"
        ), "{styles}");
    }
}

#[test]
#[ignore = "independent interoperability check; requires PANDOC executable"]
fn upstream_pandoc_reads_odt_paragraphs() {
    use std::{
        io::Write,
        process::{Command, Stdio},
    };
    let read = |bytes: &[u8]| {
        let mut child = Command::new(std::env::var("PANDOC").unwrap_or_else(|_| "pandoc".into()))
            .args(["-f", "odt", "-t", "plain"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(bytes).unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap()
    };
    assert_eq!(read(&document(LEDGER)), "Ledger\n\nQuarterly total 950.\n");
    let rich = read(&document(
        "# Résumé & <title>\n\n**Bold** and *italic* with [link](https://example.com/?a=1&b=2).\n\n- First\n- Second\n\n    x < y & z\n\n| Name | Total |\n| --- | --- |\n| Ledger | 950 |\n",
    ));
    for phrase in [
        "Résumé &",
        "Bold and italic with link.",
        "First",
        "Second",
        "x < y & z",
        "Name",
        "Ledger",
        "950",
    ] {
        assert!(rich.contains(phrase), "missing {phrase}: {rich}");
    }
    assert_eq!(read(&document("")), "\n");
}

#[test]
fn odt_native_round_trip_preserves_existing_reader_behavior() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/ledger.odt",
        &document(LEDGER),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("pandoc -f odt -t plain ledger.odt").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout.trim(), "Ledger\n\nQuarterly total 950.");
}

#[test]
fn odt_embeds_single_multiple_and_repeated_images() {
    for sources in [
        vec!["receipt.png"],
        vec!["receipt.png", "other.png"],
        vec!["receipt.png", "receipt.png"],
    ] {
        let fs = MemoryVfs::new();
        for (name, color) in [
            ("receipt.png", [255, 0, 0, 255]),
            ("other.png", [0, 255, 0, 255]),
        ] {
            run_fuse_future(async {
                let fixture_fs = fs.fuse();
                let fixture_path = &format!("/{name}");
                mkdir_fuse_path(
                    &fixture_fs,
                    dirname_posix_path(fixture_path).as_bytes(),
                    &FuseMkdirPathOptions {
                        recursive: true,
                        ..Default::default()
                    },
                )
                .await?;
                write_fuse_file(
                    &fixture_fs,
                    fixture_path.as_bytes(),
                    &terminal_png_rust::png::encode(1, 1, &color).unwrap(),
                    &Default::default(),
                )
                .await
            })
            .unwrap();
        }
        let source = sources
            .iter()
            .enumerate()
            .map(|(i, name)| format!("![Caption{i}]({name})\n\n"))
            .collect::<String>();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/inspection.md",
            source.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec("pandoc -f markdown -t odt inspection.md -o inspection.odt")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let entries = parse_zip_archive(
            &run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/inspection.odt",
                &Default::default(),
            ))
            .unwrap(),
        )
        .unwrap();
        let xml = String::from_utf8(
            entries
                .iter()
                .find(|p| p.name == "content.xml")
                .unwrap()
                .content
                .clone(),
        )
        .unwrap();
        let manifest = String::from_utf8(
            entries
                .iter()
                .find(|p| p.name == "META-INF/manifest.xml")
                .unwrap()
                .content
                .clone(),
        )
        .unwrap();
        let refs = xml
            .split("<draw:image ")
            .skip(1)
            .map(|image| {
                image
                    .split("xlink:href=\"")
                    .nth(1)
                    .unwrap()
                    .split('"')
                    .next()
                    .unwrap()
            })
            .collect::<Vec<_>>();
        assert_eq!(refs.len(), sources.len(), "{xml}");
        assert_eq!(xml.matches("<draw:frame ").count(), sources.len());
        for (i, (reference, source)) in refs.iter().zip(&sources).enumerate() {
            let packaged = entries
                .iter()
                .find(|p| &p.name == reference)
                .expect("image reference resolves");
            assert_eq!(
                packaged.content,
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    format!("/{source}").as_bytes(),
                    &Default::default()
                ))
                .unwrap()
            );
            assert!(manifest.contains(&format!(
                "manifest:full-path=\"{reference}\" manifest:media-type=\"image/png\""
            )));
            assert_eq!(
                xml.matches(&format!("Caption{i}")).count(),
                1,
                "caption appears once"
            );
        }
        assert_eq!(
            entries
                .iter()
                .filter(|p| p.name.starts_with("Pictures/"))
                .count(),
            sources
                .iter()
                .collect::<std::collections::BTreeSet<_>>()
                .len()
        );
    }
}

#[test]
fn odt_missing_image_does_not_overwrite_output() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/result.odt",
        b"KEEP",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec_with_options(
            "pandoc -f markdown -t odt -o result.odt",
            ExecOptions {
                stdin: Some("![receipt](missing.png)".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_ne!(result.exit_code, 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/result.odt",
            &Default::default()
        ))
        .unwrap(),
        b"KEEP"
    );
}
