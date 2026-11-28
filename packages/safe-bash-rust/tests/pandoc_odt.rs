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
