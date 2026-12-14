use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn epub_export_produces_a_readable_package_for_both_formats() {
    for format in ["epub", "epub3"] {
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
            &run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/book.epub",
                &Default::default(),
            ))
            .unwrap(),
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
            Arc::new(fs.fuse()),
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
        let bytes = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/book.epub",
            &Default::default(),
        ))
        .unwrap();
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

fn elements<'a>(
    nodes: &'a [office_package_rust::xml::Node],
    tag: &str,
) -> Vec<&'a office_package_rust::xml::Element> {
    let mut result = Vec::new();
    for node in nodes {
        if let office_package_rust::xml::Node::Element(element) = node {
            if element.tag == tag {
                result.push(element);
            }
            result.extend(elements(&element.children, tag));
        }
    }
    result
}

fn attr<'a>(element: &'a office_package_rust::xml::Element, key: &str) -> &'a str {
    &element
        .attrs
        .iter()
        .find(|(name, _)| name == key)
        .unwrap()
        .1
}

#[test]
fn epub_export_packages_original_images_and_resolves_every_reference() {
    let receipt = include_bytes!("../fixtures/pandoc-epub-receipt.png").as_slice();
    let second = terminal_png_rust::png::encode(1, 1, &[0, 0, 255, 255]).unwrap();
    for format in ["epub", "epub3"] {
        for source in [
            "# Inspection\n\n![Signed receipt](receipt.png)\n",
            "![Signed receipt](receipt.png)\n\n![Second receipt](images/receipt.png)\n",
            "![Signed receipt](receipt.png)\n\n![Signed again](receipt.png)\n\n<div><img src=\"images/receipt.png\" alt=\"Second receipt\"></div>\n",
        ] {
            let fs = MemoryVfs::new();
            run_fuse_future(mkdir_fuse_path(
                &fs.fuse(),
                b"/inspection",
                &FuseMkdirPathOptions {
                    mode: Some(0o755),
                    ..Default::default()
                },
            ))
            .unwrap();
            run_fuse_future(mkdir_fuse_path(
                &fs.fuse(),
                b"/inspection/images",
                &FuseMkdirPathOptions {
                    mode: Some(0o755),
                    ..Default::default()
                },
            ))
            .unwrap();
            run_fuse_future(async {
                let fixture_fs = fs.fuse();
                let fixture_path = "/inspection/receipt.png";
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
                    receipt,
                    &Default::default(),
                )
                .await
            })
            .unwrap();
            run_fuse_future(async {
                let fixture_fs = fs.fuse();
                let fixture_path = "/inspection/images/receipt.png";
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
                    &second,
                    &Default::default(),
                )
                .await
            })
            .unwrap();
            run_fuse_future(async {
                let fixture_fs = fs.fuse();
                let fixture_path = "/inspection/inspection.md";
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
                    source.as_bytes(),
                    &Default::default(),
                )
                .await
            })
            .unwrap();
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    cwd: Some("/inspection".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let result = shell
                .exec(&format!(
                    "pandoc -f markdown -t {format} inspection.md -o /book.epub"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            let bytes = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/book.epub",
                &Default::default(),
            ))
            .unwrap();
            let parts = safe_bash_rust::commands::codecs::parse_zip_archive(&bytes).unwrap();
            let parse = |name| {
                let part = parts.iter().find(|part| part.name == name).unwrap();
                office_package_rust::xml::parse(
                    std::str::from_utf8(&part.content).unwrap(),
                    None,
                    None,
                )
                .unwrap()
            };
            let chapter = parse("EPUB/ch1.xhtml");
            let package = parse("EPUB/package.opf");
            let images = elements(&chapter.nodes, "img");
            let manifest = elements(&package.nodes, "item");
            assert_eq!(
                images.len(),
                if source.contains("Signed again") {
                    3
                } else if source.contains("Second receipt") {
                    2
                } else {
                    1
                }
            );
            let mut paths = std::collections::HashSet::new();
            for image in images {
                let reference = attr(image, "src");
                assert!(!reference.starts_with('/') && !reference.contains(".."));
                let path = format!("EPUB/{reference}");
                let part = parts
                    .iter()
                    .find(|part| part.name == path)
                    .unwrap_or_else(|| panic!("missing packaged image {path}"));
                let expected = if attr(image, "alt") == "Second receipt" {
                    second.as_slice()
                } else {
                    receipt
                };
                assert_eq!(part.content, expected, "image bytes must remain unchanged");
                let entries: Vec<_> = manifest
                    .iter()
                    .filter(|entry| attr(entry, "href") == reference)
                    .collect();
                assert_eq!(entries.len(), 1);
                assert_eq!(attr(entries[0], "media-type"), "image/png");
                paths.insert(path);
            }
            assert_eq!(
                paths.len(),
                if source.contains("Second receipt") {
                    2
                } else {
                    1
                }
            );
            assert_eq!(
                parts.len(),
                5 + paths.len(),
                "repeated references share one image"
            );
        }
    }
}

#[test]
fn epub_image_errors_preserve_existing_output() {
    for source in [
        "missing.png",
        "https://example.com/receipt.png",
        "large.png",
    ] {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/book.epub",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/large.png",
            &[0; 1024],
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
        shell.set_limits(safe_bash_rust::ShellLimits {
            max_input_bytes: 512,
            ..Default::default()
        });
        let result = shell
            .exec_with_options(
                "pandoc -f markdown -t epub -o /book.epub",
                ExecOptions {
                    stdin: Some(format!("![Receipt]({source})")),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{source}");
        let expected = match source {
            "missing.png" => "Image missing.png",
            "large.png" => "Document resource byte limit",
            _ => "Remote images must be explicitly embedded",
        };
        assert!(result.stderr.contains(expected), "{}", result.stderr);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/book.epub",
                &Default::default()
            ))
            .unwrap(),
            b"KEEP"
        );
    }
}
