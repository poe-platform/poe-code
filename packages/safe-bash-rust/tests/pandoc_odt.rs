use safe_bash_rust::{
    BackendMode, ExecOptions, MemoryVfs, SafeBashFs, Shell, ShellOptions,
    commands::codecs::parse_zip_archive,
};
use std::sync::Arc;

const LEDGER: &str = "# Ledger\n\nQuarterly total 950.\n";

fn document(source: &str) -> Vec<u8> {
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
            "pandoc -f markdown -t odt -o result.odt",
            ExecOptions {
                stdin: Some(source.into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    fs.read_file("/result.odt").unwrap()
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
    fs.write_file("/ledger.odt", &document(LEDGER)).unwrap();
    let mut shell = Shell::new(
        Arc::new(fs),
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
            fs.write_file(
                &format!("/{name}"),
                &terminal_png_rust::png::encode(1, 1, &color).unwrap(),
            )
            .unwrap();
        }
        let source = sources
            .iter()
            .enumerate()
            .map(|(i, name)| format!("![Caption{i}]({name})\n\n"))
            .collect::<String>();
        fs.write_file("/inspection.md", source.as_bytes()).unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.clone()),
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
        let entries = parse_zip_archive(&fs.read_file("/inspection.odt").unwrap()).unwrap();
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
                fs.read_file(&format!("/{source}")).unwrap()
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
    fs.write_file("/result.odt", b"KEEP").unwrap();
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
            "pandoc -f markdown -t odt -o result.odt",
            ExecOptions {
                stdin: Some("![receipt](missing.png)".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_ne!(result.exit_code, 0);
    assert_eq!(fs.read_file("/result.odt").unwrap(), b"KEEP");
}
