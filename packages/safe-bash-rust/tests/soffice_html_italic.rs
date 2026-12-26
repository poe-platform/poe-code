use office_package_rust::xml::{Node, parse};
use safe_bash_rust::commands::codecs::parse_zip_archive;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, CancellationToken, MemoryVfs, MemoryVfsLimits, Shell, ShellOptions,
};
use std::sync::Arc;

const INPUT: &str = "<!DOCTYPE html><html><head><meta charset=\"utf-8\"></head><body><p><b>Bold</b> <i>Italic</i> <u>Underline</u></p></body></html>";
const COMMAND: &str =
    "soffice --convert-to 'docx:Office Open XML Text' --outdir /output /input.html";

fn setup(input: &str, file_limit: usize) -> (MemoryVfs, Shell) {
    let fs = MemoryVfs::with_limits(MemoryVfsLimits {
        max_file_bytes: file_limit,
        ..Default::default()
    })
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.html",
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

fn runs(fs: &MemoryVfs, shell: &mut Shell) -> Vec<(String, bool, bool, bool)> {
    let result = shell.exec(COMMAND).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let parts = parse_zip_archive(&read(fs, b"/output/input.docx")).unwrap();
    let xml = String::from_utf8(
        parts
            .into_iter()
            .find(|p| p.name == "word/document.xml")
            .unwrap()
            .content,
    )
    .unwrap();
    let doc = parse(&xml, None, None).unwrap();
    let mut pending: Vec<_> = doc.nodes.iter().rev().collect();
    let mut runs = Vec::new();
    while let Some(node) = pending.pop() {
        if let Node::Element(el) = node {
            match el.tag.as_str() {
                "w:r" => runs.push((String::new(), false, false, false)),
                "w:b" => runs.last_mut().unwrap().1 = true,
                "w:i" => runs.last_mut().unwrap().2 = true,
                "w:u" => {
                    assert!(
                        el.attrs
                            .iter()
                            .any(|(key, value)| key == "w:val" && value == "single")
                    );
                    runs.last_mut().unwrap().3 = true;
                }
                "w:br" => runs.last_mut().unwrap().0.push('\n'),
                "w:t" => {
                    for child in &el.children {
                        if let Node::Text(text, _) = child {
                            runs.last_mut().unwrap().0.push_str(text);
                        }
                    }
                }
                _ => {}
            }
            pending.extend(el.children.iter().rev());
        }
    }
    runs
}

#[test]
fn scoped_italic_matches_recorded_libreoffice_docx() {
    // LibreOffice WASM port 0.2.0, LO commit
    // 7528c0d406012e10c6ce34c3f24bf277302ec695; original-styles.docx SHA256:
    // 0cf67687b18591c2842cb8bd3f40e7b60631aef3d7d177acab3810df09ed35de.
    // Recorded word/document.xml has five runs with independently scoped b/i/u.
    // Compare editable text and those properties only, without a live reference.
    let (fs, mut shell) = setup(INPUT, usize::MAX);
    assert_eq!(
        runs(&fs, &mut shell),
        [
            ("Bold".into(), true, false, false),
            (" ".into(), false, false, false),
            ("Italic".into(), false, true, false),
            (" ".into(), false, false, false),
            ("Underline".into(), false, false, true),
        ]
    );
    assert_eq!(read(&fs, b"/input.html"), INPUT.as_bytes());
}

#[test]
fn nested_italic_scopes_preserve_whitespace_breaks_and_unicode() {
    let input = "<h1>  Before <i>α <b>bold</b><br><i>nested</i> &amp; β</i> after </h1><p>Plain <em>emphasis</em></p>";
    let (fs, mut shell) = setup(input, usize::MAX);
    let actual = runs(&fs, &mut shell);
    let chars: Vec<_> = actual
        .iter()
        .flat_map(|(s, b, i, u)| s.chars().map(move |c| (c, *b, *i, *u)))
        .collect();
    let expected: Vec<_> = [
        ("Before ", false, false),
        ("α ", false, true),
        ("bold", true, true),
        ("\nnested & β", false, true),
        (" afterPlain ", false, false),
        ("emphasis", false, true),
    ]
    .into_iter()
    .flat_map(|(s, b, i)| s.chars().map(move |c| (c, b, i, false)))
    .collect();
    assert_eq!(chars, expected);
    assert_eq!(read(&fs, b"/input.html"), input.as_bytes());
}

#[test]
fn italic_scopes_survive_list_markers_and_collapsed_whitespace() {
    let input = "<ol><li> <i>é\t  Ω</i> tail</li></ol><p><i> \u{a0}終\u{a0} </i></p>";
    let (fs, mut shell) = setup(input, usize::MAX);
    assert_eq!(
        runs(&fs, &mut shell),
        [
            ("1. ".into(), false, false, false),
            ("é Ω".into(), false, true, false),
            (" tail".into(), false, false, false),
            ("終".into(), false, true, false),
        ]
    );
    assert_eq!(read(&fs, b"/input.html"), input.as_bytes());
}

#[test]
fn styled_run_limits_and_cancellation_preserve_existing_files() {
    let input = format!("<p>{}</p>", "<i>x</i>y".repeat(256));
    for failure in ["generation", "input", "output", "filesystem", "cancel"] {
        let (fs, mut shell) = setup(
            &input,
            if failure == "filesystem" {
                4096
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
            "generation" => limits.max_input_bytes = 4096,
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
        assert_eq!(read(&fs, b"/input.html"), input.as_bytes());
        assert_eq!(read(&fs, b"/output/input.docx"), b"old");
        assert_eq!(read(&fs, b"/unrelated"), b"keep");
        let entries = read_fuse_directory(&fs.fuse(), b"/output", &Default::default()).unwrap();
        assert_eq!(entries.len(), 1, "temporary output must be removed");
    }
}
