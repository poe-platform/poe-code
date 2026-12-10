use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> (Arc<MemoryVfs>, Shell) {
    let fs = Arc::new(MemoryVfs::new());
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
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/text.svg",
            svg.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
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
    for text in ["مرحبا", "e\u{0301}", "a\u{202e}b", "a\u{0080}b"] {
        let svg =
            format!(r#"<svg width="300" height="60"><text x="12" y="30">{text}</text></svg>"#);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/text.svg",
            svg.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        for format in ["pdf", "png"] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/output",
                b"original",
                &Default::default(),
            ))
            .unwrap();
            let result = shell
                .exec(&format!("rsvg-convert -f {format} text.svg -o output"))
                .unwrap();
            assert_ne!(result.exit_code, 0, "{format}: {text}");
            assert!(
                result.stderr.contains("Unsupported SVG text"),
                "{}",
                result.stderr
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/output", &Default::default()))
                    .unwrap(),
                b"original"
            );
        }
    }
}

#[test]
fn unicode_svg_text_embeds_searchable_fallback_faces() {
    let (fs, mut shell) = shell();
    let text = "Résumé Ελληνικά Привет 東京 あいう カタカナ 😀 ⚽";
    let svg = format!(
        r#"<svg width="900" height="80"><text x="12" y="40" font-size="24">{text}</text></svg>"#
    );
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/text.svg",
        svg.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("rsvg-convert -f pdf text.svg -o text.pdf && pdftotext text.pdf -")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout.trim_matches(['\r', '\n', '\u{000c}']), text);
    let bytes = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/text.pdf",
        &Default::default(),
    ))
    .unwrap();
    let pdf = String::from_utf8_lossy(&bytes);
    assert!(pdf.contains("/FontFile2"));
    assert!(pdf.contains("+DocumentCjkFallback /Encoding"));
    assert!(pdf.contains("+DocumentSymbolFallback /Encoding"));
    assert!(pdf.contains("+DejaVuSans /Encoding"));
    let result = shell
        .exec("rsvg-convert -f png text.svg -o text.png")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let png = terminal_png_rust::png::decode(
        &run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/text.png",
            &Default::default(),
        ))
        .unwrap(),
        1024 * 1024,
    )
    .unwrap();
    assert!(png.pixels.iter().filter(|p| p[0] < 128).count() > 1200);
}

#[test]
fn svg_inherited_font_styles_select_embedded_faces_and_restore_siblings() {
    let (fs, mut shell) = shell();
    let svg = r#"<svg width="300" height="150" font-family="Arial"><g font-family="Arial" font-weight="bold"><text x="10" y="30">Bold</text><text x="10" y="60" font-style="italic">Both</text></g><text x="10" y="90" font-style="italic">Italic</text><text x="10" y="120">Regular</text></svg>"#;
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/text.svg",
        svg.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("rsvg-convert -f pdf text.svg -o text.pdf && pdftotext text.pdf -")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(
        result
            .stdout
            .lines()
            .filter(|s| !s.trim().is_empty())
            .collect::<Vec<_>>(),
        ["Bold", "Both", "Italic", "Regular"]
    );
    let bytes = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/text.pdf",
        &Default::default(),
    ))
    .unwrap();
    let pdf = String::from_utf8_lossy(&bytes);
    for face in [
        "LiberationSans",
        "LiberationSans-Bold",
        "LiberationSans-Italic",
        "LiberationSans-BoldItalic",
    ] {
        assert!(pdf.contains(&format!("+{face} /Encoding")), "{face}");
    }
}

#[test]
fn font_objects_and_alpha_images_keep_separate_resource_numbers() {
    let (fs, mut shell) = shell();
    let png = terminal_png_rust::png::encode(2, 1, &[255, 0, 0, 255, 0, 0, 255, 128]).unwrap();
    let data = safe_bash_rust::commands::archive::base64_encode(&png);
    let svg = format!(
        r#"<svg width="180" height="90"><rect width="100%" height="100%" fill="white"/><text x="10" y="25">Café</text><image x="10" y="40" width="80" height="40" href="data:image/png;base64,{data}"/><text x="100" y="70" font-weight="bold">Bold</text></svg>"#
    );
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/text.svg",
        svg.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("rsvg-convert -f png text.svg -o text.png && rsvg-convert -f pdf text.svg -o text.pdf && pdftotext text.pdf -").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert!(result.stdout.contains("Café") && result.stdout.contains("Bold"));
    let png = terminal_png_rust::png::decode(
        &run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/text.png",
            &Default::default(),
        ))
        .unwrap(),
        1024 * 1024,
    )
    .unwrap();
    assert_eq!(png.pixels[60 * 180 + 20], [255, 0, 0, 255]);
    assert_eq!(png.pixels[60 * 180 + 80], [127, 127, 255, 255]);
}

#[test]
fn font_budgets_and_unsupported_direction_preserve_existing_exports() {
    let (fs, mut shell) = shell();
    for attrs in [
        "direction=\"rtl\"",
        "unicode-bidi=\"bidi-override\"",
        "font-family=\"unavailable\"",
    ] {
        run_fuse_future(write_fuse_file(&fs.fuse(), b"/text.svg", format!(r#"<svg width="180" height="60"><g {attrs}><text x="10" y="30">ABC</text></g></svg>"#).as_bytes(), &Default::default())).unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/output",
            b"original",
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("rsvg-convert -f pdf text.svg -o output")
            .unwrap();
        assert_ne!(result.exit_code, 0, "{attrs}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/output", &Default::default())).unwrap(),
            b"original"
        );
    }
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/text.svg",
        br#"<svg width="180" height="60"><text x="10" y="30">ABC</text></svg>"#,
        &Default::default(),
    ))
    .unwrap();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_memory_bytes: 4096,
        ..Default::default()
    });
    for format in ["pdf", "png"] {
        let result = shell
            .exec(&format!("rsvg-convert -f {format} text.svg -o output"))
            .unwrap();
        assert_ne!(result.exit_code, 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/output", &Default::default())).unwrap(),
            b"original"
        );
    }
}

#[test]
fn svg_default_serif_font_retains_bold_and_italic_faces() {
    let (fs, mut shell) = shell();
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/text.svg", br#"<svg width="300" height="150"><text x="10" y="30">Regular</text><text x="10" y="60" font-weight="bold">Bold</text><text x="10" y="90" font-style="italic">Italic</text><text x="10" y="120" font-weight="bold" font-style="italic">Both</text></svg>"#, &Default::default())).unwrap();
    let result = shell
        .exec("rsvg-convert -f pdf text.svg -o text.pdf")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let bytes = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/text.pdf",
        &Default::default(),
    ))
    .unwrap();
    let pdf = String::from_utf8_lossy(&bytes);
    for face in [
        "DejaVuSerif",
        "DejaVuSerif-Bold",
        "DejaVuSerif-Italic",
        "DejaVuSerif-BoldItalic",
    ] {
        assert!(pdf.contains(&format!("+{face} /Encoding")), "{face}");
    }
}

#[test]
#[ignore = "requires independent pypdfium2"]
fn independent_pdfium_reads_unicode_and_renders_images_with_embedded_fonts() {
    use std::{
        io::Write,
        process::{Command, Stdio},
    };
    let (fs, mut shell) = shell();
    let png = terminal_png_rust::png::encode(1, 1, &[0, 128, 0, 255]).unwrap();
    let data = safe_bash_rust::commands::archive::base64_encode(&png);
    let svg = format!(
        r#"<svg width="700" height="90"><rect width="100%" height="100%" fill="white"/><text x="10" y="30" font-size="20" font-family="Arial">東京 Ελληνικά Привет 😀 ⚽</text><image x="10" y="60" width="20" height="20" href="data:image/png;base64,{data}"/></svg>"#
    );
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/text.svg",
        svg.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("rsvg-convert -f pdf text.svg -o text.pdf")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let bytes = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/text.pdf",
        &Default::default(),
    ))
    .unwrap();
    let mut child = Command::new("python3")
        .args([
            "-c",
            r#"
import sys,pypdfium2 as pdfium
pdf=pdfium.PdfDocument(sys.stdin.buffer.read());page=pdf[0]
text=page.get_textpage().get_text_range()
assert text.strip()=='東京 Ελληνικά Привет 😀 ⚽',repr(text)
im=page.render(scale=4/3).to_pil().convert('RGB')
assert im.size==(700,90),im.size
assert im.getpixel((15,65))==(0,128,0),im.getpixel((15,65))
assert sum(1 for y in range(5,40) for x in range(10,680) if im.getpixel((x,y))[0]<128)>900
"#,
        ])
        .stdin(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(&bytes).unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}
