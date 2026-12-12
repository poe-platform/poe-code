use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use std::fmt::Write;

fn widget_pdf(
    flags: &str,
    indirect: bool,
    appearance: bool,
    parent: bool,
    detached: bool,
) -> Vec<u8> {
    let flag_value = flags.strip_prefix("/F ").unwrap_or("0");
    let flags = if indirect && !flags.is_empty() {
        "/F 7 0 R"
    } else {
        flags
    };
    let paint = "1 0 0 rg 0 0 40 30 re f";
    let objects = [
        format!("<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [{} 0 R] >> >>", if parent { 6 } else { 4 }),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /Font << /Original 9 0 R >> >> /Annots [{}8 0 R] >>", if detached { "" } else { "4 0 R " }),
        format!("<< /Type /Annot /Subtype /Widget /Rect [10 10 50 40] {flags} {} {} >>", if parent { "/Parent 6 0 R" } else { "/FT /Tx /T (field) /V (VISIBLE_VALUE)" }, if appearance { "/AP << /N 5 0 R >>" } else { "" }),
        format!("<< /Type /XObject /Subtype /Form /BBox [0 0 40 30] /Resources << >> /Length {} >>\nstream\n{paint}\nendstream", paint.len()),
        if parent { "<< /FT /Tx /T (field) /V (PARENT_VALUE) /Kids [4 0 R] >>".into() } else { "null".into() },
        flag_value.into(),
        "<< /Type /Annot /Subtype /Link /Rect [60 60 90 90] /A << /S /URI /URI (https://example.com) >> >>".into(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),
    ];
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = vec![];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 10\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Size 10 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn flatten_respects_widget_visibility_and_removes_editable_fields() {
    for (flags, visible) in [
        ("", true),
        ("/F 0", true),
        ("/F 1", false),
        ("/F 2", false),
        ("/F 3", false),
        ("/F 4", true),
        ("/F 6", false),
        ("/F 7", false),
        ("/F 32", true),
    ] {
        for indirect in [false, true] {
            for appearance in [false, true] {
                for (parent, detached) in [(false, false), (true, false), (false, true)] {
                    let context = format!(
                        "{flags}, indirect={indirect}, appearance={appearance}, parent={parent}, detached={detached}"
                    );
                    let (mut shell, fs) = Shell::with_memory_fs();
                    run_fuse_future(write_fuse_file(
                        &fs.fuse(),
                        b"/in.pdf",
                        &widget_pdf(flags, indirect, appearance, parent, detached),
                        &Default::default(),
                    ))
                    .unwrap();
                    let result = shell
                        .exec("pdftk /in.pdf output /out.pdf flatten uncompress")
                        .unwrap();
                    assert_eq!(result.exit_code, 0, "{context}: {result:?}");
                    let output = run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/out.pdf",
                        &Default::default(),
                    ))
                    .unwrap();
                    let output = String::from_utf8_lossy(&output);
                    assert_eq!(
                        output.contains(" Do Q") || output.contains(") Tj"),
                        visible,
                        "{context}: {output}"
                    );
                    let result = shell.exec("pdftk /out.pdf dump_data_fields").unwrap();
                    assert_eq!(result.exit_code, 0);
                    assert_eq!(result.stdout, "", "{context}");
                    assert!(
                        output.contains("/Original"),
                        "{context}: existing font resource"
                    );
                    // Only the link remains in the page's annotation array.
                    let annots = output
                        .split("/Annots")
                        .nth(1)
                        .unwrap()
                        .split(']')
                        .next()
                        .unwrap();
                    assert_eq!(annots.matches(" R").count(), 1, "{context}: {annots}");
                    assert!(output.contains("/Subtype /Link"), "{context}");
                }
            }
        }
    }
}

#[test]
fn unknown_output_options_preserve_form_and_destination() {
    for options in [
        "flaten",
        "encrypt_256bit",
        "uncompress --this-is-invalid",
        "flatten compress unexpected",
        "allow Printing Prnting",
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let input = widget_pdf("", false, true, false, false);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            &input,
            &Default::default(),
        ))
        .unwrap();
        shell
            .exec("mkdir /scratch; printf keep > /out.pdf")
            .unwrap();
        let before = shell.exec("find / -type f").unwrap().stdout;
        let result = shell
            .exec(&format!(
                "TMPDIR=/scratch pdftk /in.pdf output /out.pdf {options}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{options}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            format!(
                "Error: Unexpected data in output section: {}\n",
                options.split_whitespace().last().unwrap()
            )
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"keep"
        );
        assert_eq!(shell.exec("find / -type f").unwrap().stdout, before);
    }
}

#[test]
fn output_options_preserve_operands_and_option_like_values() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/--input.pdf",
        &widget_pdf("", false, true, false, false),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("cd /; pdftk --input.pdf cat 1 output --output.pdf user_pw --secret owner_pw --owner allow Printing encrypt_128bit").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let result = shell
        .exec("cd /; pdftk --output.pdf input_pw --secret dump_data")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(result.stdout.contains("NumberOfPages: 1"));
}
