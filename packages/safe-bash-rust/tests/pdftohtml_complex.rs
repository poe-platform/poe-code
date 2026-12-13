use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn html(fs: &dyn FuseFileSystem, name: &str) -> String {
    String::from_utf8(
        run_fuse_future(read_fuse_file(
            fs,
            format!("/work/{name}").as_bytes(),
            &Default::default(),
        ))
        .unwrap(),
    )
    .unwrap()
}

#[test]
fn complex_pages_and_controls_preserve_names_layout_modes_and_cleanup() {
    for profile in ["memory", "mount", "overlay"] {
        for (input, pages) in [
            (include_bytes!("fixtures/pdftohtml-1page.pdf").as_slice(), 1),
            (include_bytes!("fixtures/pdftohtml-2page.pdf").as_slice(), 2),
        ] {
            for (output, stem, escaped) in [
                ("", "input", "input"),
                ("report.html", "report", "report"),
                (
                    "Report & <Sheet>.html",
                    "Report & <Sheet>",
                    "Report &amp; &lt;Sheet&gt;",
                ),
            ] {
                for (flags, first, last) in [
                    ("-c", 1, pages),
                    ("-c -f 1 -l 1", 1, 1),
                    ("-c -f 2 -l 2", 2, 2),
                    ("", 1, pages),
                    ("-s -noframes", 1, pages),
                    ("-xml", 1, pages),
                ] {
                    if first > pages {
                        continue;
                    }
                    for (mask, mode) in [("022", 0o644), ("077", 0o600)] {
                        let fs: Arc<dyn FuseFileSystem> = match profile {
                            "mount" => Arc::new(
                                MountFuse::new(vec![
                                    FuseMount {
                                        path: "/".into(),
                                        core: Arc::new(MemoryVfs::new().fuse()),
                                        read_only: false,
                                    },
                                    FuseMount {
                                        path: "/work".into(),
                                        core: Arc::new(MemoryVfs::new().fuse()),
                                        read_only: false,
                                    },
                                ])
                                .unwrap(),
                            ),
                            "overlay" => Arc::new(
                                OverlayFuse::new(
                                    Arc::new(MemoryVfs::new().fuse()),
                                    Arc::new(MemoryVfs::new().fuse()),
                                )
                                .unwrap(),
                            ),
                            _ => Arc::new(MemoryVfs::new().fuse()),
                        };
                        let mut shell = Shell::new(
                            fs.clone(),
                            ShellOptions {
                                cwd: Some("/work".into()),
                                mode: BackendMode::NativeOnly,
                                ..Default::default()
                            },
                        );
                        run_fuse_future(write_fuse_file(
                            fs.as_ref(),
                            b"/work/input.pdf",
                            input,
                            &Default::default(),
                        ))
                        .unwrap();
                        let output = if output.is_empty() {
                            String::new()
                        } else {
                            format!("'{output}'")
                        };
                        let command =
                            format!("umask {mask}; pdftohtml -i {flags} input.pdf {output}");
                        let result = shell.exec(&command).unwrap();
                        assert_eq!(
                            (
                                result.exit_code,
                                result.stderr.as_str(),
                                result.stdout.as_str()
                            ),
                            (0, "", ""),
                            "{profile}: {command}"
                        );
                        assert!(!result.used_typescript_bridge);
                        let complex = flags.starts_with("-c");
                        let mut names = vec!["input.pdf".to_string()];
                        if complex || flags.is_empty() {
                            names.extend([format!("{stem}.html"), format!("{stem}_ind.html")]);
                            let content = if complex {
                                format!("{escaped}-{first}.html")
                            } else {
                                format!("{escaped}s.html")
                            };
                            let navigation = html(fs.as_ref(), &format!("{stem}.html"));
                            assert!(
                                navigation.contains(&format!(
                                    "name=\"links\" src=\"{escaped}_ind.html\""
                                )),
                                "{navigation}"
                            );
                            assert!(
                                navigation
                                    .contains(&format!("name=\"contents\" src=\"{content}\"")),
                                "{navigation}"
                            );
                            let index = html(fs.as_ref(), &format!("{stem}_ind.html"));
                            for page in 1..=pages {
                                let target = if complex {
                                    format!("{escaped}-{page}.html")
                                } else {
                                    format!("{escaped}s.html#{page}")
                                };
                                assert_eq!(
                                    index.contains(&format!(
                                        "href=\"{target}\" target=\"contents\">Page {page}</a>"
                                    )),
                                    (first..=last).contains(&page),
                                    "{index}"
                                );
                            }
                        }
                        if complex {
                            for page in first..=last {
                                let name = format!("{stem}-{page}.html");
                                let content = html(fs.as_ref(), &name);
                                names.push(name);
                                assert!(
                                    content.contains(&format!("id=\"page{page}-div\"")),
                                    "{content}"
                                );
                                assert!(
                                    content.contains("position:relative;width:240px;height:120px;"),
                                    "{content}"
                                );
                                assert!(
                                    content.contains("position:absolute;top:32px;left:15px;"),
                                    "{content}"
                                );
                                assert!(
                                    content.contains(
                                        "font-size:18px;font-family:\"Helvetica\";color:#000000;"
                                    ),
                                    "{content}"
                                );
                                assert_eq!(content.contains("AlphaInvoice"), page == 1);
                                assert_eq!(content.contains("BetaTotals"), page == 2);
                                assert!(content.ends_with("</body>\n</html>\n"));
                            }
                        } else {
                            let name = if flags.is_empty() {
                                format!("{stem}s.html")
                            } else if flags == "-xml" && output.is_empty() {
                                format!("{stem}.xml")
                            } else {
                                format!("{stem}.html")
                            };
                            let content = html(fs.as_ref(), &name);
                            names.push(name);
                            assert!(content.contains("AlphaInvoice"));
                            assert_eq!(content.contains("BetaTotals"), pages == 2);
                            if flags == "-xml" {
                                assert!(content.contains("<page number=\"1\" position=\"absolute\" top=\"0\" left=\"0\" height=\"120\" width=\"240\">"), "{content}");
                            } else {
                                assert_eq!(
                                    content.contains("position:absolute"),
                                    flags == "-s -noframes",
                                    "{content}"
                                );
                            }
                        }
                        names.sort();
                        let mut actual =
                            read_fuse_directory(fs.as_ref(), b"/work", &Default::default())
                                .unwrap()
                                .into_iter()
                                .filter(|entry| {
                                    entry.kind != safe_bash_rust::VfsEntryKind::Directory
                                })
                                .map(|entry| String::from_utf8(entry.name).unwrap())
                                .collect::<Vec<_>>();
                        actual.sort();
                        assert_eq!(actual, names, "{profile}: {command}");
                        for name in names.iter().filter(|name| *name != "input.pdf") {
                            let stat = stat_fuse_path(
                                fs.as_ref(),
                                format!("/work/{name}").as_bytes(),
                                &Default::default(),
                            )
                            .unwrap();
                            assert_eq!(stat.metadata.mode & 0o777, mode, "{name}");
                            assert_eq!(stat.metadata.nlink, Some(1));
                        }
                        assert_eq!(
                            run_fuse_future(read_fuse_file(
                                fs.as_ref(),
                                b"/work/input.pdf",
                                &Default::default()
                            ))
                            .unwrap(),
                            input
                        );
                        drop(shell);
                        run_fuse_future(fs.destroy()).unwrap();
                    }
                }
            }
        }
    }
}

#[test]
fn complex_backgrounds_and_outline_links_use_escaped_page_names() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/work".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/work/input.pdf",
        include_bytes!("fixtures/pdftohtml-2page.pdf"),
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/work/info",
        b"BookmarkBegin\nBookmarkTitle: Totals & More\nBookmarkLevel: 1\nBookmarkPageNumber: 2\n",
        &Default::default(),
    ))
    .unwrap();
    for command in [
        "pdftk input.pdf update_info info output marked.pdf",
        "mkdir out",
        "pdftohtml -c marked.pdf 'out/Report & <Sheet>.html'",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{command}: {result:?}"
        );
    }
    let index = html(fs.as_ref(), "out/Report & <Sheet>_ind.html");
    assert!(
        index.contains(
            "href=\"Report &amp; &lt;Sheet&gt;-outline.html\" target=\"contents\">Outline</a>"
        ),
        "{index}"
    );
    let outline = html(fs.as_ref(), "out/Report & <Sheet>-outline.html");
    assert!(
        outline.contains("href=\"Report &amp; &lt;Sheet&gt;-2.html\">Totals &amp; More</a>"),
        "{outline}"
    );
    for page in 1..=2 {
        let content = html(fs.as_ref(), &format!("out/Report & <Sheet>-{page}.html"));
        assert!(content.contains(&format!("src=\"Report &amp; &lt;Sheet&gt;{page:03}.png\" width=\"240\" height=\"120\" style=\"position:absolute;left:0px;top:0px;\"")), "{content}");
        assert!(!content.contains("Document Outline"));
        let image = run_fuse_future(read_fuse_file(
            fs.as_ref(),
            format!("/work/out/Report & <Sheet>{page:03}.png").as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        assert!(image.starts_with(b"\x89PNG\r\n\x1a\n"));
        assert_eq!(u32::from_be_bytes(image[16..20].try_into().unwrap()), 240);
        assert_eq!(u32::from_be_bytes(image[20..24].try_into().unwrap()), 120);
    }
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}
