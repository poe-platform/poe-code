use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{fmt::Write, sync::Arc};

fn pdf(page: &str, parent: &str, two_pages: bool) -> Vec<u8> {
    let kids = if two_pages { "4 0 R 3 0 R" } else { "4 0 R" };
    let count = if two_pages { 2 } else { 1 };
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        format!("<< /Type /Pages /Kids [{kids}] /Count {count} /MediaBox [0 0 120 80] {parent} >>"),
        "<< /Type /Page /Parent 2 0 R /CropBox [20 20 100 60] >>".to_owned(),
        format!("<< /Type /Page /Parent 2 0 R {page} >>"),
        "[5 5 115 75]".to_owned(),
        "[15 15 105 65]".to_owned(),
        "[25 25 95 55]".to_owned(),
    ];
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = Vec::new();
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", index + 1).unwrap();
    }
    let xref = pdf.len();
    let size = objects.len() + 1;
    writeln!(pdf, "xref\n0 {size}\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size {size} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    pdf.into_bytes()
}

fn check(bytes: &[u8], flags: &str, expected: &str) {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        bytes,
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
        .exec(&format!("pdfinfo -box {flags} /in.pdf"))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    let boxes = result
        .stdout
        .lines()
        .filter(|line| line.contains("Box:"))
        .collect::<Vec<_>>()
        .join("\n");
    assert_eq!(boxes, expected.trim_end(), "{flags}");
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
        bytes
    );
}

fn expected(prefix: &str, crop: &str, ancillary: [&str; 3]) -> String {
    let width = if prefix.is_empty() { 17 } else { 21 };
    let mut output = String::new();
    for (name, coordinates) in [
        ("MediaBox", "    0.00     0.00   120.00    80.00"),
        ("CropBox", crop),
        ("BleedBox", ancillary[0]),
        ("TrimBox", ancillary[1]),
        ("ArtBox", ancillary[2]),
    ] {
        let label = format!("{prefix}{name}:");
        writeln!(output, "{label:<width$}{coordinates}").unwrap();
    }
    output
}

const CROP: &str = "   10.00    10.00   110.00    70.00";
const DISTINCT: [&str; 3] = [
    "    5.00     5.00   115.00    75.00",
    "   15.00    15.00   105.00    65.00",
    "   25.00    25.00    95.00    55.00",
];

#[test]
fn reports_distinct_page_local_boxes_and_indirect_arrays() {
    for page in [
        "/BleedBox [5 5 115 75] /TrimBox [15 15 105 65] /ArtBox [25 25 95 55]",
        "/BleedBox 5 0 R /TrimBox 6 0 R /ArtBox 7 0 R",
    ] {
        check(
            &pdf(page, "/CropBox [10 10 110 70]", false),
            "",
            &expected("", CROP, DISTINCT),
        );
    }
}

#[test]
fn defaults_each_omitted_box_to_crop_independently() {
    let entries = ["/BleedBox 5 0 R", "/TrimBox 6 0 R", "/ArtBox 7 0 R"];
    for omitted in 0..3 {
        let page = entries
            .iter()
            .enumerate()
            .filter_map(|(index, entry)| (index != omitted).then_some(*entry))
            .collect::<Vec<_>>()
            .join(" ");
        let mut ancillary = DISTINCT;
        ancillary[omitted] = CROP;
        check(
            &pdf(&page, "/CropBox [10 10 110 70]", false),
            "",
            &expected("", CROP, ancillary),
        );
    }
    check(
        &pdf("", "/CropBox [10 10 110 70]", false),
        "",
        &expected("", CROP, [CROP; 3]),
    );
}

#[test]
fn does_not_inherit_ancillary_boxes_from_page_tree() {
    check(
        &pdf(
            "",
            "/CropBox [10 10 110 70] /BleedBox 5 0 R /TrimBox 6 0 R /ArtBox 7 0 R",
            false,
        ),
        "",
        &expected("", CROP, [CROP; 3]),
    );
}

#[test]
fn preserves_page_tree_order_and_selected_page_formatting() {
    let bytes = pdf(
        "/BleedBox 5 0 R /TrimBox 6 0 R /ArtBox 7 0 R",
        "/CropBox [10 10 110 70]",
        true,
    );
    let crop2 = "   20.00    20.00   100.00    60.00";
    check(&bytes, "", &expected("", CROP, DISTINCT));
    check(
        &bytes,
        "-f 1 -l 2",
        &(expected("Page    1 ", CROP, DISTINCT) + &expected("Page    2 ", crop2, [crop2; 3])),
    );
    check(
        &bytes,
        "-f 2 -l 2",
        &expected("Page    2 ", crop2, [crop2; 3]),
    );
}

#[test]
fn defaults_all_boxes_to_media_when_crop_is_omitted() {
    let media = "    0.00     0.00   120.00    80.00";
    check(&pdf("", "", false), "", &expected("", media, [media; 3]));
}
