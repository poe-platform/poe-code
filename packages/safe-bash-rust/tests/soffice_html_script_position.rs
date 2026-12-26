use office_package_rust::xml::{Node, parse};
use safe_bash_rust::commands::codecs::parse_zip_archive;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, CancellationToken, MemoryVfs, MemoryVfsLimits, Shell, ShellOptions,
};
use std::sync::Arc;

const INPUT: &str = "<!DOCTYPE html><html><head><meta charset=\"utf-8\"></head><body><p>H<sub>2</sub>O x<sup>2</sup></p></body></html>";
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

fn runs(fs: &MemoryVfs, shell: &mut Shell) -> Vec<(String, String, bool, bool, bool)> {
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
                "w:r" => runs.push((String::new(), String::new(), false, false, false)),
                "w:vertAlign" => {
                    runs.last_mut().unwrap().1 = el
                        .attrs
                        .iter()
                        .find(|(key, _)| key == "w:val")
                        .unwrap()
                        .1
                        .clone()
                }
                "w:b" => runs.last_mut().unwrap().2 = true,
                "w:i" => runs.last_mut().unwrap().3 = true,
                "w:u" => runs.last_mut().unwrap().4 = true,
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
fn scoped_script_position_matches_recorded_libreoffice_docx() {
    // LibreOffice WASM port 0.2.0, LO commit
    // 7528c0d406012e10c6ce34c3f24bf277302ec695; original-supsub.docx SHA256:
    // 5a95d54ab1800493c5167473f1138c78faf0702564f369b6350c737bfb8d0dde.
    // Recorded runs: H (plain), 2 (position -2, size 19), O x (plain),
    // 2 (position 8, size 19). Compare text and scoped sub/sup semantics:
    // DOCX vertAlign provides positioning and reduced size relative to the font.
    // This is not a pixel/layout comparison and needs no live reference.
    let (fs, mut shell) = setup(INPUT, usize::MAX);
    assert_eq!(
        runs(&fs, &mut shell),
        [
            ("H".into(), "".into(), false, false, false),
            ("2".into(), "subscript".into(), false, false, false),
            ("O x".into(), "".into(), false, false, false),
            ("2".into(), "superscript".into(), false, false, false),
        ]
    );
    assert_eq!(read(&fs, b"/input.html"), INPUT.as_bytes());
}

#[test]
fn nested_script_scopes_preserve_styles_text_order_and_whitespace() {
    let input = "<ol><li>  <b>H<sub>é\t <i>β<sup><u>終</u></sup>γ</i><br>δ</sub>O</b> tail</li></ol><p>x<sup>2<sub>n</sub>3</sup> plain</p>";
    let (fs, mut shell) = setup(input, usize::MAX);
    let actual = runs(&fs, &mut shell);
    let chars: Vec<_> = actual
        .iter()
        .flat_map(|(s, pos, b, i, u)| s.chars().map(move |c| (c, pos.as_str(), *b, *i, *u)))
        .collect();
    let expected: Vec<_> = [
        ("1. ", "", false, false, false),
        ("H", "", true, false, false),
        ("é ", "subscript", true, false, false),
        ("β", "subscript", true, true, false),
        ("終", "superscript", true, true, true),
        ("γ", "subscript", true, true, false),
        ("\nδ", "subscript", true, false, false),
        ("O", "", true, false, false),
        (" tailx", "", false, false, false),
        ("2", "superscript", false, false, false),
        ("n", "subscript", false, false, false),
        ("3", "superscript", false, false, false),
        (" plain", "", false, false, false),
    ]
    .into_iter()
    .flat_map(|(s, pos, b, i, u)| s.chars().map(move |c| (c, pos, b, i, u)))
    .collect();
    assert_eq!(chars, expected);
    assert_eq!(read(&fs, b"/input.html"), input.as_bytes());
}

#[test]
fn script_run_limits_and_cancellation_preserve_existing_files() {
    let input = format!("<p>{}</p>", "<sub>x</sub>y<sup>z</sup>".repeat(128));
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
        assert_eq!(
            read_fuse_directory(&fs.fuse(), b"/output", &Default::default())
                .unwrap()
                .len(),
            1
        );
    }
}
