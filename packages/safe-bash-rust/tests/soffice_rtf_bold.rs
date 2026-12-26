use office_package_rust::xml::{Node, parse};
use safe_bash_rust::commands::codecs::parse_zip_archive;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, CancellationToken, MemoryVfs, MemoryVfsLimits, Shell, ShellOptions,
};
use std::sync::Arc;

const INPUT: &str = r"{\rtf1\ansi Plain {\b Bold} Plain}";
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

fn document(fs: &MemoryVfs, shell: &mut Shell, expected: &[&[(&str, bool)]]) -> String {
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
    let mut pending: Vec<_> = doc.nodes.iter().rev().map(|node| (node, false)).collect();
    let mut paragraphs = Vec::<Vec<(char, bool)>>::new();
    while let Some((node, mut bold)) = pending.pop() {
        if let Node::Element(el) = node {
            match el.tag.as_str() {
                "w:p" => paragraphs.push(Vec::new()),
                "w:r" => {
                    bold = el.children.iter().any(|node| {
                        let Node::Element(props) = node else {
                            return false;
                        };
                        props.tag == "w:rPr"
                            && props.children.iter().any(|node| {
                                let Node::Element(prop) = node else {
                                    return false;
                                };
                                prop.tag == "w:b"
                                    && !prop.attrs.iter().any(|(key, value)| {
                                        key == "w:val"
                                            && matches!(value.as_str(), "0" | "false" | "off")
                                    })
                            })
                    });
                }
                "w:tab" => paragraphs.last_mut().unwrap().push(('\t', bold)),
                "w:br" => paragraphs.last_mut().unwrap().push(('\n', bold)),
                "w:t" => {
                    for child in &el.children {
                        if let Node::Text(text, _) = child {
                            if text.starts_with(' ') || text.ends_with(' ') {
                                assert!(
                                    el.attrs
                                        .iter()
                                        .any(|(k, v)| k == "xml:space" && v == "preserve")
                                );
                            }
                            paragraphs
                                .last_mut()
                                .unwrap()
                                .extend(text.chars().map(|c| (c, bold)));
                        }
                    }
                }
                _ => {}
            }
            pending.extend(el.children.iter().rev().map(|node| (node, bold)));
        }
    }
    let expected: Vec<Vec<_>> = expected
        .iter()
        .map(|runs| {
            runs.iter()
                .flat_map(|(text, bold)| text.chars().map(|c| (c, *bold)))
                .collect()
        })
        .collect();
    assert_eq!(paragraphs, expected, "{xml}");
    xml
}

#[test]
fn grouped_bold_matches_recorded_libreoffice_docx() {
    // Recorded LibreOffice WASM port 0.2.0, LO commit
    // 7528c0d406012e10c6ce34c3f24bf277302ec695, original-rtf-bold.docx SHA256
    // 06c9f420ef4a7b51eb82410008c891de0188862bf8eb80f3b0823caa93aad5b8.
    // Inspect editable text and bold scope only; no live reference runs here.
    let (fs, mut shell) = setup(INPUT, usize::MAX);
    document(
        &fs,
        &mut shell,
        &[&[("Plain ", false), ("Bold", true), (" Plain", false)]],
    );
    assert_eq!(read(&fs, b"/input.rtf"), INPUT.as_bytes());
}

#[test]
fn bold_groups_resets_and_decoded_text_keep_their_scope() {
    let input = concat!(
        r"{\rtf1\ansi  Plain {\b A{\b0 B}C{\plain D}E} end\par",
        r"{\b Caf\'e9 \u945?\tab <&>\par Still bold\sect\sectd\sbknone Bold}",
        r" plain{\*\ignored \b hidden}\par{\b \par \u945? }\par ",
        r"\b One\b0 two\b1 three\plain four\\b\{five\}}"
    );
    let (fs, mut shell) = setup(input, usize::MAX);
    let xml = document(
        &fs,
        &mut shell,
        &[
            &[
                ("Plain ", false),
                ("A", true),
                ("B", false),
                ("C", true),
                ("D", false),
                ("E", true),
                (" end", false),
            ],
            &[("Café α\t<&>", true)],
            &[("Still bold", true)],
            &[("Bold", true), (" plain", false)],
            &[],
            &[("α", true)],
            &[
                ("One", true),
                ("two", false),
                ("three", true),
                (r"four\b{five}", false),
            ],
        ],
    );
    assert!(xml.contains("<w:sectPr><w:type w:val=\"continuous\"/></w:sectPr>"));
    assert_eq!(read(&fs, b"/input.rtf"), input.as_bytes());
    let result = shell
        .exec("soffice --convert-to txt --outdir /text /output/input.docx")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    assert_eq!(read(&fs, b"/text/input.txt"),
        "\u{feff}Plain ABCDE end\nCafé α\t<&>\nStill bold\nBold plain\nα\nOnetwothreefour\\b{five}\n".as_bytes());
}

#[test]
fn bold_limits_and_cancellation_preserve_existing_files() {
    let input = format!(r"{{\rtf1 {}}}", r"{\b B} ".repeat(256));
    for failure in [
        "generation",
        "input",
        "output",
        "memory",
        "filesystem",
        "cancel",
    ] {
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
            "memory" => limits.max_memory_bytes = 128,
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
            "memory" => assert!(result.unwrap_err().contains("maxMemoryBytes")),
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
        assert_eq!(
            read_fuse_directory(&fs.fuse(), b"/output", &Default::default())
                .unwrap()
                .len(),
            1
        );
    }
}
