use safe_bash_rust::commands::codecs::parse_zip_archive;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn fixture(source: &str) -> (MemoryVfs, Shell) {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.html",
        source.as_bytes(),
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

fn read(fs: &MemoryVfs, path: &str) -> Vec<u8> {
    run_fuse_future(read_fuse_file(
        &fs.fuse(),
        path.as_bytes(),
        &Default::default(),
    ))
    .unwrap()
}

#[test]
fn pre_tabs_match_recorded_libreoffice_text() {
    // Recorded LibreOfficeDev 27.2.0.0.alpha0 output, commit 7528c0d406012e10c6ce34c3f24bf277302ec695.
    // Tests use the recorded text and never launch a reference executable.
    let (fs, mut shell) = fixture(concat!(
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\"></head><body>",
        "<p>Before</p><pre>A\tB\tC\nAAAA\tBBBB\tC</pre><p>After</p></body></html>"
    ));
    let expected = "Before\nA       B       C\nAAAA    BBBB    C\nAfter\n";
    for command in [
        "soffice --headless --convert-to txt --outdir direct input.html",
        "soffice --headless --convert-to 'docx:Office Open XML Text' --outdir word input.html",
        "soffice --headless --convert-to txt --outdir roundtrip word/input.docx",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
    }
    assert_eq!(read(&fs, "/direct/input.txt"), expected.as_bytes());
    assert_eq!(
        read(&fs, "/roundtrip/input.txt"),
        format!("\u{feff}{expected}").as_bytes()
    );
    let parts = parse_zip_archive(&read(&fs, "/word/input.docx")).unwrap();
    let xml = String::from_utf8(
        parts
            .into_iter()
            .find(|p| p.name == "word/document.xml")
            .unwrap()
            .content,
    )
    .unwrap();
    for line in ["A       B       C", "AAAA    BBBB    C"] {
        assert!(
            xml.contains(&format!("<w:t xml:space=\"preserve\">{line}</w:t>")),
            "{xml}"
        );
    }
    assert!(!xml.contains('\t'));
}

#[test]
fn pre_tab_columns_span_inline_nodes_and_reset_on_lines_and_blocks() {
    for (source, expected) in [
        (
            "<pre>12345678\tX\t\tY</pre>",
            "12345678        X               Y\n",
        ),
        ("<pre>AB<b>C\tD</b>\tE</pre>", "ABC     D       E\n"),
        (
            "<pre>\nA\tB\r\nCC\tD\rE\tF<br>G\tH</pre>",
            "A       B\nCC      D\nE       F\nG       H\n",
        ),
        ("<pre>é\tA&amp;\tB</pre>", "é       A&      B\n"),
        (
            "<p>A\tB</p><pre>A\tB</pre><p>C\tD</p><pre>\tE</pre>",
            "A B\nA       B\nC D\n        E\n",
        ),
    ] {
        let (fs, mut shell) = fixture(source);
        let result = shell
            .exec("soffice --headless --convert-to txt input.html")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert_eq!(read(&fs, "/input.txt"), expected.as_bytes(), "{source}");
    }
}

#[test]
fn pre_tab_conversion_preserves_files_on_cancellation_and_output_limit() {
    for cancel in [false, true] {
        let source = format!("<pre>{}</pre>", "\t".repeat(32));
        let (fs, mut shell) = fixture(&source);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.txt",
            b"original",
            &Default::default(),
        ))
        .unwrap();
        let token = CancellationToken::new();
        if cancel {
            token.cancel();
        } else {
            shell.set_limits(ShellLimits {
                max_output_bytes: 128,
                ..Default::default()
            });
        }
        let result = shell.exec_cancellable(
            "soffice --headless --convert-to txt input.html",
            Default::default(),
            token,
        );
        if cancel {
            assert!(result.unwrap_err().contains("cancelled"));
        } else {
            assert_eq!(
                result.unwrap_err(),
                "Execution aborted: Shell limit exceeded: maxOutputBytes (128)"
            );
        }
        assert_eq!(read(&fs, "/input.txt"), b"original");
        assert_eq!(read(&fs, "/input.html"), source.as_bytes());
    }
}
