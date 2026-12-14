use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions, commands::codecs::parse_zip_archive,
};
use std::sync::Arc;

fn docx(source: &str, from: &str) -> String {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/source.md",
        source.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec(&format!(
            "pandoc -f {from} -t docx -o result.docx source.md"
        ))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let archive = parse_zip_archive(
        &run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/result.docx",
            &Default::default(),
        ))
        .unwrap(),
    )
    .unwrap();
    String::from_utf8(
        archive
            .into_iter()
            .find(|p| p.name == "word/document.xml")
            .unwrap()
            .content,
    )
    .unwrap()
}

#[test]
fn markdown_exports_inline_and_display_equations_as_office_math() {
    let xml = docx(
        "Calculate $x^2+2x+1$ here.\n\n$$\\sum_{i=1}^n i$$\n",
        "markdown",
    );
    assert_eq!(xml.matches("<m:oMath>").count(), 2, "{xml}");
    assert_eq!(xml.matches("<m:oMathPara>").count(), 1);
    assert!(xml.contains("<m:sSup>"), "polynomial exponent: {xml}");
    assert!(xml.contains("<m:nary>"), "summation: {xml}");
    assert!(xml.contains("m:val=\"∑\""));
    assert!(!xml.contains('$'));
    assert!(!xml.contains("\\sum"));
    assert!(xml.contains("Calculate"));
    assert!(xml.contains("here."));
}

#[test]
fn json_math_uses_the_same_word_export_path() {
    let xml = docx(
        r#"{"blocks":[{"t":"Para","c":[{"t":"Math","c":[{"t":"InlineMath"},"x^2+2x+1"]}]},{"t":"Para","c":[{"t":"Math","c":[{"t":"DisplayMath"},"\\sum_{i=1}^n i"]}]}]}"#,
        "json",
    );
    assert_eq!(xml.matches("<m:oMath>").count(), 2);
    assert_eq!(xml.matches("<m:oMathPara>").count(), 1);
    assert!(xml.contains("<m:sSup>"));
    assert!(xml.contains("<m:nary>"));
}

#[test]
fn dollar_math_respects_code_escapes_currency_and_disabled_extension() {
    for (source, from) in [
        (r"`$x^2$` and \$5 and $20 and $30.", "markdown"),
        ("$ x$ and $x $ and $x$2", "markdown"),
        ("$x^2$ and $$x$$", "markdown-tex_math_dollars"),
        ("$x^2$", "commonmark"),
    ] {
        let xml = docx(source, from);
        assert!(!xml.contains("<m:oMath>"), "{source}: {xml}");
    }
}

#[test]
fn math_stays_opaque_to_emphasis_links_and_smart_punctuation() {
    let xml = docx(
        r"**$x_i^2$** and $a*b*c$ and $[x](y)$ and $x--y$",
        "markdown",
    );
    assert_eq!(xml.matches("<m:oMath>").count(), 4, "{xml}");
    assert!(xml.contains("<m:sSubSup>"));
    assert!(!xml.contains("<w:hyperlink"));
    assert!(!xml.contains('–'));
}

#[test]
fn invalid_or_unsupported_math_preserves_the_destination() {
    for source in [
        "$x^{2$",
        r"$\unknown{x}$",
        "$x^^2$",
        &format!("${}x{}$", "{".repeat(70), "}".repeat(70)),
    ] {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/saved.docx",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                "pandoc -f markdown -t docx -o saved.docx",
                ExecOptions {
                    stdin: Some(source.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{source}");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/saved.docx",
                &Default::default()
            ))
            .unwrap(),
            b"KEEP"
        );
    }
}

#[test]
fn math_nodes_survive_json_and_markdown_round_trips() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec_with_options(
            "pandoc -f markdown -t json",
            ExecOptions {
                stdin: Some("$x^2$ and $$\\sum_{i=1}^n i$$".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        result.stdout.matches("\"Math\"").count(),
        2,
        "{}",
        result.stdout
    );
    let result = shell
        .exec_with_options(
            "pandoc -f json -t markdown",
            ExecOptions {
                stdin: Some(result.stdout),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(result.stdout.contains("$x^2$"), "{}", result.stdout);
    assert!(
        result.stdout.contains("$$\\sum_{i=1}^n i$$"),
        "{}",
        result.stdout
    );
}
