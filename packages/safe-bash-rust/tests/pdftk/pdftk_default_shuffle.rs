use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use std::fmt::Write;

fn document(count: usize, base: usize) -> Vec<u8> {
    let kids = (3..3 + count)
        .map(|id| format!("{id} 0 R"))
        .collect::<Vec<_>>()
        .join(" ");
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        format!("<< /Type /Pages /Kids [{kids}] /Count {count} >>"),
    ];
    for page in 1..=count {
        objects.push(format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {} 300] >>",
            base + page
        ));
    }
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = vec![];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    let size = objects.len() + 1;
    writeln!(pdf, "xref\n0 {size}\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Size {size} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn default_shuffle_preserves_input_order_and_uneven_tails() {
    let shuffled = [101, 201, 102, 202, 103, 203, 104, 105];
    let concatenated = [101, 102, 103, 104, 105, 201, 202, 203];
    for (args, expected) in [
        ("/a /b cat", concatenated.as_slice()),
        ("Z=/a A=/b cat", concatenated.as_slice()),
        ("A=/a B=/b shuffle A B", shuffled.as_slice()),
        ("/a shuffle", &[101, 102, 103, 104, 105]),
        ("/empty /b shuffle", &[201, 202, 203]),
        ("/a /b shuffle", shuffled.as_slice()),
        ("Z=/a A=/b shuffle", shuffled.as_slice()),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let inputs = [
            (b"/a".as_slice(), document(5, 100)),
            (b"/b", document(3, 200)),
            (b"/empty", document(0, 0)),
        ];
        for (path, bytes) in &inputs {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        let result = shell.exec(&format!("pdftk {args} output /out")).unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert!(!result.used_typescript_bridge);
        let report = shell.exec("pdftk /out dump_data_utf8").unwrap();
        assert_eq!(report.exit_code, 0, "{report:?}");
        let widths = report
            .stdout
            .lines()
            .filter_map(|line| line.strip_prefix("PageMediaDimensions: "))
            .map(|dimensions| {
                dimensions
                    .split_whitespace()
                    .next()
                    .unwrap()
                    .parse::<usize>()
                    .unwrap()
            })
            .collect::<Vec<_>>();
        assert_eq!(widths, expected, "{args}");
        for (path, bytes) in &inputs {
            assert_eq!(
                &run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                bytes
            );
        }
    }
}
