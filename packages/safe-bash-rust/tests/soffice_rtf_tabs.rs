use office_package_rust::xml::{Node, parse};
use safe_bash_rust::commands::codecs::parse_zip_archive;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, CancellationToken, MemoryVfs, MemoryVfsLimits, Shell, ShellOptions,
};
use std::sync::Arc;

const INPUT: &str = r"{\rtf1\ansi Alpha\tab Beta\par Gamma}";
const COMMAND: &str =
    "soffice --convert-to 'docx:Office Open XML Text' --outdir /output /input.rtf";

fn setup(input: &str, file_limit: usize) -> (MemoryVfs, Shell) {
    let fs = MemoryVfs::with_limits(MemoryVfsLimits {
        max_file_bytes: file_limit,
        ..Default::default()
    })
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.rtf",
        input.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (fs, shell)
}

fn read(fs: &MemoryVfs, path: &[u8]) -> Vec<u8> {
    run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap()
}

fn document(fs: &MemoryVfs, shell: &mut Shell, expected: &[&str]) {
    let result = shell.exec(COMMAND).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let parts = parse_zip_archive(&read(fs, b"/output/input.docx")).unwrap();
    let xml = String::from_utf8(
        parts
            .into_iter()
            .find(|part| part.name == "word/document.xml")
            .unwrap()
            .content,
    )
    .unwrap();
    let doc = parse(&xml, None, None).unwrap();
    let mut pending: Vec<_> = doc.nodes.iter().rev().collect();
    let mut paragraphs = Vec::<String>::new();
    while let Some(node) = pending.pop() {
        if let Node::Element(el) = node {
            match el.tag.as_str() {
                "w:p" => paragraphs.push(String::new()),
                "w:tab" => paragraphs.last_mut().unwrap().push('\t'),
                "w:t" => {
                    for child in &el.children {
                        if let Node::Text(text, _) = child {
                            assert!(!text.contains('\t'), "literal text tab: {xml}");
                            if text.starts_with(' ') || text.ends_with(' ') {
                                assert!(
                                    el.attrs.iter().any(|(key, value)| {
                                        key == "xml:space" && value == "preserve"
                                    }),
                                    "spaces beside a tab must be preserved: {xml}"
                                );
                            }
                            paragraphs.last_mut().unwrap().push_str(text);
                        }
                    }
                }
                _ => {}
            }
            pending.extend(el.children.iter().rev());
        }
    }
    assert_eq!(paragraphs, expected);
}

#[test]
fn rtf_tabs_match_recorded_libreoffice_docx() {
    // Recorded LibreOffice WASM port 0.2.0, LO commit
    // 7528c0d406012e10c6ce34c3f24bf277302ec695, original-rtf-tabs.docx SHA256
    // 78ae5cd6ff22c8c1aea8b3167f9bed378ebfdaff2a60dfab649871de92d60876.
    // Paragraphs: Alpha, w:tab, Beta; then Gamma. Compare editable structure
    // only, without launching a live reference or asserting visual spacing.
    let (fs, mut shell) = setup(INPUT, usize::MAX);
    document(&fs, &mut shell, &["Alpha\tBeta", "Gamma"]);
    assert_eq!(read(&fs, b"/input.rtf"), INPUT.as_bytes());
    let result = shell
        .exec("soffice --convert-to txt --outdir /text /output/input.docx")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        read(&fs, b"/text/input.txt"),
        "\u{feff}Alpha\tBeta\nGamma\n".as_bytes()
    );
}

#[test]
fn consecutive_tabs_preserve_text_and_paragraph_order() {
    let input = r"{\rtf1\ansi Before\par A & <B> \tab \tab  C\tab D\par\par After}";
    let (fs, mut shell) = setup(input, usize::MAX);
    document(
        &fs,
        &mut shell,
        &["Before", "A & <B> \t\t C\tD", "", "After"],
    );
    assert_eq!(read(&fs, b"/input.rtf"), input.as_bytes());
}

#[test]
fn tab_limits_and_cancellation_preserve_existing_files() {
    let input = format!(r"{{\rtf1\ansi Alpha{}Beta}}", r"\tab ".repeat(256));
    for failure in ["generation", "input", "output", "filesystem", "cancel"] {
        let (fs, mut shell) = setup(
            &input,
            if failure == "filesystem" {
                2048
            } else {
                usize::MAX
            },
        );
        assert_eq!(
            shell
                .exec("mkdir /output; printf old > /output/input.docx; printf keep > /unrelated")
                .unwrap()
                .exit_code,
            0
        );
        let mut limits = shell.limits().clone();
        match failure {
            "generation" => limits.max_input_bytes = 2048,
            "input" => limits.max_input_bytes = 128,
            "output" => limits.max_output_bytes = 128,
            _ => {}
        }
        shell.set_limits(limits);
        let token = CancellationToken::new();
        if failure == "cancel" {
            token.cancel();
        }
        let result = shell.exec_cancellable(COMMAND, Default::default(), token);
        match failure {
            "cancel" => assert!(result.unwrap_err().contains("cancelled")),
            "input" => assert!(result.unwrap_err().contains("maxInputBytes")),
            "output" => assert!(result.unwrap_err().contains("maxOutputBytes")),
            _ => {
                let result = result.unwrap();
                assert_ne!(result.exit_code, 0, "{failure}");
                assert!(!result.used_typescript_bridge);
                if failure == "generation" {
                    assert!(result.stderr.contains("document exceeds byte limit"));
                }
            }
        }
        assert_eq!(read(&fs, b"/input.rtf"), input.as_bytes());
        assert_eq!(read(&fs, b"/output/input.docx"), b"old");
        assert_eq!(read(&fs, b"/unrelated"), b"keep");
        let entries = read_fuse_directory(&fs.fuse(), b"/output", &Default::default()).unwrap();
        assert_eq!(entries.len(), 1, "temporary output must be removed");
    }
}
