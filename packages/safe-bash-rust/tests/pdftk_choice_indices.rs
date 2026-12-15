use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use std::fmt::Write;

fn input(flags: u32, empty_option: bool) -> Vec<u8> {
    let empty = if empty_option { "[()()]" } else { "" };
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R 5 0 R] >> >>".into(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 250 150] /Resources << >> /Annots [4 0 R] >>"
            .into(),
        format!(
            "<< /Subtype /Widget /FT /Ch /T (field) /Ff {flags} /V (C) /I [2] /DA (/Helvetica 12 Tf) /Rect [10 10 240 140] /Opt [[(A)(Alpha)] [(B)(Bee)] [(C)(See)] {empty}] >>"
        ),
        "<< /FT /Ch /T (untouched) /V (C) /I [2] /Opt [(A)(B)(C)] >>".into(),
    ];
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = vec![];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 6\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn choice_fill_replaces_previous_indices_and_preserves_values_and_appearances() {
    for flags in [(1 << 17) | (1 << 18), 1 << 17, 0, 1 << 21] {
        for empty_option in [false, true] {
            for (value, label, index) in [
                ("Custom", "Custom", None),
                ("", "", empty_option.then_some(3)),
                ("B", "Bee", Some(1)),
                ("C", "See", Some(2)),
            ] {
                let multi = flags == 1 << 21;
                let combo = flags & (1 << 17) != 0;
                // Custom text is valid only for editable combos. An empty array clears lists.
                if value == "Custom" && flags != ((1 << 17) | (1 << 18)) {
                    continue;
                }
                let values = if multi {
                    if value.is_empty() {
                        "[]".into()
                    } else {
                        format!("[({value})]")
                    }
                } else {
                    format!("({value})")
                };
                let index = if multi && value.is_empty() {
                    None
                } else {
                    index
                };
                let (mut shell, fs) = Shell::with_memory_fs();
                let original = input(flags, empty_option);
                let data = format!("%FDF-1.2\n<< /Fields [<< /T (field) /V {values} >>] >>");
                for (path, bytes) in [
                    (b"/in".as_slice(), original.as_slice()),
                    (b"/data", data.as_bytes()),
                ] {
                    run_fuse_future(write_fuse_file(
                        &fs.fuse(),
                        path,
                        bytes,
                        &Default::default(),
                    ))
                    .unwrap();
                }
                let result = shell
                    .exec("pdftk /in fill_form /data output /out uncompress")
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
                let output =
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default()))
                        .unwrap();
                let output = String::from_utf8_lossy(&output);
                let field = output
                    .split("endobj")
                    .find(|object| object.contains("/T (field)"))
                    .unwrap()
                    .split_whitespace()
                    .collect::<String>();
                let indices = index.map(|i| i.to_string()).unwrap_or_default();
                assert!(
                    field.contains(&format!("/I[{indices}]")),
                    "flags={flags}, value={value:?}, empty={empty_option}: {field}"
                );
                assert!(field.contains(&format!("/V{values}")), "{field}");
                let untouched = output
                    .split("endobj")
                    .find(|object| object.contains("/T (untouched)"))
                    .unwrap()
                    .split_whitespace()
                    .collect::<String>();
                assert!(untouched.contains("/V(C)"), "{untouched}");
                assert!(untouched.contains("/I[2]"), "{untouched}");
                if combo {
                    assert!(field.contains("/AP"), "{field}");
                    if !label.is_empty() {
                        assert!(output.contains(&format!("({label}) Tj")), "{output}");
                    }
                    if value != "C" {
                        assert!(!output.contains("(See) Tj"), "{output}");
                    }
                } else {
                    assert_eq!(
                        output.matches(" re f").count(),
                        usize::from(index.is_some()),
                        "{output}"
                    );
                }
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default()))
                        .unwrap(),
                    original
                );
            }
        }
    }
}
