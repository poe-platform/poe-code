use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use serde_json::Value;
use std::{fmt::Write, sync::Arc};

fn input(boxes: &str) -> Vec<u8> {
    let bodies = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        format!("<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 {boxes} >>"),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R >>".to_owned(),
    ];
    let mut pdf = "%PDF-1.7\n".to_owned();
    let mut offsets = Vec::new();
    for (i, body) in bodies.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{body}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 5\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer << /Size 5 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    pdf.into_bytes()
}

fn run(shell: &mut Shell, command: &str) -> String {
    let result = shell.exec(command).unwrap();
    assert_eq!(result.exit_code, 0, "{command}: {result:?}");
    assert_eq!(result.stderr, "", "{command}");
    assert!(!result.used_typescript_bridge);
    result.stdout
}

fn resolve<'a>(objects: &'a Value, value: &'a Value) -> &'a Value {
    value
        .as_str()
        .and_then(|reference| objects.get(format!("obj:{reference}")))
        .map_or(value, |object| &object["value"])
}

#[test]
fn page_attachment_icons_are_separate_and_inside_the_selected_page() {
    for (boxes, bounds, count) in [
        ("/MediaBox [0 0 200 100]", [0., 0., 200., 100.], 2),
        ("/MediaBox [0 0 612 792]", [0., 0., 612., 792.], 3),
        (
            "/MediaBox [100 200 300 300] /CropBox [120 210 280 290] /Rotate 90",
            [120., 210., 280., 290.],
            9,
        ),
        ("/MediaBox [-10 -20 10 -10]", [-10., -20., 10., -10.], 4),
    ] {
        let fs = Arc::new(MemoryVfs::new());
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let original = input(boxes);
        let payloads: [&[u8]; 3] = [b"z payload\0\xff", b"a,b\n1,2\n", b""];
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            &original,
            &Default::default(),
        ))
        .unwrap();
        let mut command = "pdftk /in.pdf attach_files".to_owned();
        for i in 0..count {
            let path = format!("/file{i}");
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path.as_bytes(),
                payloads[i % 3],
                &Default::default(),
            ))
            .unwrap();
            write!(command, " {path}").unwrap();
        }
        command.push_str(" to_page 2 output /out.pdf");
        assert_eq!(run(&mut shell, &command), "");
        let report: Value = serde_json::from_str(&run(
            &mut shell,
            "qpdf /out.pdf --json --json-key=pages --json-key=qpdf",
        ))
        .unwrap();
        let objects = &report["qpdf"][1];
        let catalog = resolve(objects, &objects["trailer"]["value"]["/Root"]);
        assert!(catalog.get("/AF").is_none());
        assert!(
            resolve(objects, &catalog["/Names"])
                .get("/EmbeddedFiles")
                .is_none()
        );
        let pages = report["pages"].as_array().unwrap();
        assert_eq!(pages.len(), 2);
        assert!(
            resolve(objects, &pages[0]["object"])
                .get("/Annots")
                .is_none()
        );
        let page = resolve(objects, &pages[1]["object"]);
        let annots = resolve(objects, &page["/Annots"]).as_array().unwrap();
        assert_eq!(annots.len(), count);
        let mut rectangles: Vec<[f64; 4]> = Vec::new();
        for (i, annot) in annots.iter().enumerate() {
            let annot = resolve(objects, annot);
            assert_eq!(annot["/Subtype"], "/FileAttachment");
            let rect = resolve(objects, &annot["/Rect"]).as_array().unwrap();
            assert_eq!(rect.len(), 4);
            let rect: [f64; 4] = std::array::from_fn(|j| rect[j].as_f64().unwrap());
            assert!(rect[0] < rect[2] && rect[1] < rect[3], "{boxes}: {rect:?}");
            assert!(
                rect[0] >= bounds[0]
                    && rect[1] >= bounds[1]
                    && rect[2] <= bounds[2]
                    && rect[3] <= bounds[3],
                "{boxes}: {rect:?}"
            );
            for other in &rectangles {
                assert!(
                    rect[0] >= other[2]
                        || rect[2] <= other[0]
                        || rect[1] >= other[3]
                        || rect[3] <= other[1],
                    "{boxes}: overlapping {rect:?} and {other:?}"
                );
            }
            rectangles.push(rect);
            let spec = resolve(objects, &annot["/FS"]);
            assert_eq!(spec["/F"], format!("u:file{i}"));
            let ef = resolve(objects, &spec["/EF"]);
            let stream = ef["/F"]
                .as_str()
                .unwrap()
                .split_whitespace()
                .next()
                .unwrap();
            run(
                &mut shell,
                &format!("qpdf /out.pdf --show-object={stream} --filtered-stream-data > /payload"),
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/payload", &Default::default()))
                    .unwrap(),
                payloads[i % 3]
            );
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            original
        );
    }
}
