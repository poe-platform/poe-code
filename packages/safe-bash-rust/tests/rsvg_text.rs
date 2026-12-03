use safe_bash_rust::{BackendMode, MemoryVfs, SafeBashFs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> (Arc<MemoryVfs>, Shell) {
    let fs = Arc::new(MemoryVfs::new());
    let shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (fs, shell)
}

#[test]
fn win_ansi_svg_text_keeps_accents_currency_and_pdf_delimiters() {
    let (fs, mut shell) = shell();
    for text in [
        "Résumé café £25 €30",
        "Œuvre — ‘quoted’ ™ © ÿ",
        "(escaped) \\ ?",
        "þÿ",
    ] {
        let svg = format!(
            r#"<svg width="480" height="60"><text x="12" y="30" font-size="20">{text}</text></svg>"#
        );
        fs.write_file("/text.svg", svg.as_bytes()).unwrap();
        let result = shell
            .exec("rsvg-convert -f pdf text.svg -o text.pdf && pdftotext text.pdf -")
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout.trim_matches(['\r', '\n', '\u{000c}']), text);
    }
}

#[test]
fn unsupported_svg_text_does_not_publish_replacement_glyphs() {
    let (fs, mut shell) = shell();
    for text in [
        "東京",
        "Привет",
        "مرحبا",
        "🙂",
        "e\u{0301}",
        "a\u{202e}b",
        "a\u{0080}b",
    ] {
        let svg =
            format!(r#"<svg width="300" height="60"><text x="12" y="30">{text}</text></svg>"#);
        fs.write_file("/text.svg", svg.as_bytes()).unwrap();
        for format in ["pdf", "png"] {
            fs.write_file("/output", b"original").unwrap();
            let result = shell
                .exec(&format!("rsvg-convert -f {format} text.svg -o output"))
                .unwrap();
            assert_ne!(result.exit_code, 0, "{format}: {text}");
            assert!(
                result.stderr.contains("Unsupported SVG text"),
                "{}",
                result.stderr
            );
            assert_eq!(fs.read_file("/output").unwrap(), b"original");
        }
    }
}
