use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, ShellLimits};
use std::{collections::BTreeSet, fmt::Write};

const SHARED: &[u8] = include_bytes!("../../pdf-ast/src/fixtures/shared-image-eight-pages.pdf");

fn run(fs: &MemoryVfs, command: &str, budget: &ExecutionBudget) -> String {
    let result = execute(fs, command, budget);
    assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
    result.stdout
}

fn execute(
    fs: &MemoryVfs,
    command: &str,
    budget: &ExecutionBudget,
) -> safe_bash_rust::shell::builtins::BuiltinOutcome {
    let mut words = command.split_whitespace();
    try_run_archive_command(
        words.next().unwrap(),
        &words.map(str::to_owned).collect::<Vec<_>>(),
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        budget,
    )
    .unwrap()
}

fn write(fs: &MemoryVfs, path: &[u8], bytes: &[u8]) {
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        path,
        bytes,
        &Default::default(),
    ))
    .unwrap();
}

fn read(fs: &MemoryVfs, path: &[u8]) -> Vec<u8> {
    run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap()
}

fn limits() -> ShellLimits {
    ShellLimits {
        max_memory_bytes: 64 << 20,
        max_input_bytes: 4 << 20,
        max_output_bytes: 8 << 20,
        ..Default::default()
    }
}

fn text(value: &Value) -> String {
    let Value::String(value) = value else {
        panic!("{value:?}")
    };
    String::from_utf16(value).unwrap()
}

fn array(value: &Value) -> &[Value] {
    let Value::Array(value) = value else {
        panic!("{value:?}")
    };
    value
}

fn images(fs: &MemoryVfs) -> Vec<String> {
    let report = run(
        fs,
        "qpdf /out --json --json-key=pages",
        &ExecutionBudget::new(limits(), None),
    );
    let report = json::parse(report.as_bytes(), Default::default()).unwrap();
    let pages = array(report.get("pages").unwrap());
    let page_ids: BTreeSet<_> = pages
        .iter()
        .map(|page| text(page.get("object").unwrap()))
        .collect();
    assert_eq!(
        page_ids.len(),
        pages.len(),
        "page occurrences must remain independent"
    );
    pages
        .iter()
        .map(|page| {
            let images = array(page.get("images").unwrap());
            assert_eq!(images.len(), 1);
            text(images[0].get("object").unwrap())
        })
        .collect()
}

// Small valid PDFs use image object 4, generation 7, in both source documents.
fn source(pixel: &str, entries: &str, dependency: &str) -> Vec<u8> {
    let content = "q 40 0 0 40 10 10 cm /Im Do Q";
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".into(),
        "<< /Type /Pages /Count 2 /Kids [3 0 R 6 0 R] >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 60 60] /Resources << /XObject << /Im 4 7 R >> >> /Contents 5 0 R >>".into(),
        format!("<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /Filter /ASCIIHexDecode {entries} >>\nstream\n{pixel}>\nendstream"),
        format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len()),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 60 60] /Resources << /XObject << /Im 4 7 R >> >> /Contents 5 0 R >>".into(),
        dependency.into(),
    ];
    let mut pdf = String::from("%PDF-1.7\n");
    let mut offsets = Vec::new();
    for (i, body) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(
            pdf,
            "{} {} obj\n{body}\nendobj",
            i + 1,
            if i == 3 { 7 } else { 0 }
        )
        .unwrap();
    }
    let xref = pdf.len();
    pdf.push_str("xref\n0 8\n0000000000 65535 f \n");
    for (i, offset) in offsets.iter().enumerate() {
        writeln!(pdf, "{offset:010} {:05} n ", if i == 3 { 7 } else { 0 }).unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn shared_images_survive_selection_reordering_and_repetition() {
    // Recorded PDFtk Java 3.3.3 oracle: eight selected pages retain one image
    // payload of 245,845 encoded bytes. Page objects remain distinct.
    for (selection, count) in [("cat 1-8", 8), ("cat 8 2 2 1", 4), ("shuffle 8-1", 8)] {
        let fs = MemoryVfs::new();
        write(&fs, b"/in", SHARED);
        write(&fs, b"/keep", b"KEEP");
        write(&fs, b"/out", b"KEEP");
        let before: Vec<_> = read_fuse_directory(&fs.fuse(), b"/", &Default::default())
            .unwrap()
            .into_iter()
            .map(|entry| entry.name)
            .collect();
        let budget = ExecutionBudget::new(limits(), None);
        run(&fs, &format!("pdftk /in {selection} output /out"), &budget);
        let refs = images(&fs);
        assert_eq!(refs.len(), count);
        assert_eq!(refs.iter().collect::<BTreeSet<_>>().len(), 1);
        assert!(read(&fs, b"/out").len() < 260_000);
        let object = refs[0].split_whitespace().next().unwrap();
        let stream = run(
            &fs,
            &format!("qpdf /out --show-object={object} --raw-stream-data"),
            &ExecutionBudget::new(limits(), None),
        );
        assert_eq!(stream.len(), 245_845);
        assert_eq!(read(&fs, b"/in"), SHARED);
        assert_eq!(read(&fs, b"/keep"), b"KEEP");
        assert_eq!(
            read_fuse_directory(&fs.fuse(), b"/", &Default::default())
                .unwrap()
                .into_iter()
                .map(|entry| entry.name)
                .collect::<Vec<_>>(),
            before
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}

#[test]
fn image_identity_includes_the_source_and_generation() {
    let fs = MemoryVfs::new();
    let red = source("ff0000", "/ColorSpace /DeviceRGB /Length 7", "null");
    let blue = source("0000ff", "/ColorSpace /DeviceRGB /Length 7", "null");
    write(&fs, b"/a", &red);
    write(&fs, b"/b", &blue);
    write(&fs, b"/c", &red);
    let budget = ExecutionBudget::new(limits(), None);
    run(
        &fs,
        "pdftk A=/a B=/b C=/c cat A1 B1 A2 B2 A1 C1 output /out",
        &budget,
    );
    let refs = images(&fs);
    assert_eq!(
        &refs[..5],
        [
            refs[0].clone(),
            refs[1].clone(),
            refs[0].clone(),
            refs[1].clone(),
            refs[0].clone()
        ]
    );
    assert_ne!(
        refs[0], refs[5],
        "identical bytes in separate sources must not alias"
    );
    assert_ne!(refs[0], refs[1]);
    for (reference, pixel) in refs.iter().take(2).zip(["ff0000>", "0000ff>"]) {
        let id = reference.split_whitespace().next().unwrap();
        assert_eq!(
            run(
                &fs,
                &format!("qpdf /out --show-object={id} --raw-stream-data"),
                &ExecutionBudget::new(limits(), None)
            ),
            pixel
        );
    }
    assert_eq!(read(&fs, b"/a"), red);
    assert_eq!(read(&fs, b"/b"), blue);
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
}

#[test]
fn reference_bearing_images_keep_occurrence_local_copies() {
    for (entries, dependency) in [
        ("/ColorSpace 7 0 R /Length 7", "/DeviceRGB"),
        ("/ColorSpace /DeviceRGB /Length 7 0 R", "7"),
        (
            "/ColorSpace /DeviceRGB /Length 7 /OC 7 0 R",
            "<< /Type /OCG /Name (Layer) >>",
        ),
        (
            "/ColorSpace /DeviceRGB /Length 7 /Mask 7 0 R",
            "[0 0 0 0 0 0]",
        ),
        (
            "/ColorSpace /DeviceRGB /Length 7 /Custom << /Nested [7 0 R] >>",
            "<< /Page 3 0 R >>",
        ),
        (
            "/ColorSpace /DeviceRGB /Length 7 /SMask 7 0 R",
            "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length 3 >>\nstream\nff>\nendstream",
        ),
    ] {
        let fs = MemoryVfs::new();
        write(&fs, b"/in", &source("ff0000", entries, dependency));
        run(
            &fs,
            "pdftk /in cat 2 1 1 output /out",
            &ExecutionBudget::new(limits(), None),
        );
        assert_eq!(
            images(&fs).iter().collect::<BTreeSet<_>>().len(),
            3,
            "{entries}"
        );
        run(
            &fs,
            "qpdf /out --check",
            &ExecutionBudget::new(limits(), None),
        );
    }
}

#[test]
fn image_assembly_limits_and_cancellation_preserve_files_and_release_memory() {
    for (memory, input, output, cancelled) in [
        (1024, 4 << 20, 8 << 20, false),
        (64 << 20, SHARED.len() - 1, 8 << 20, false),
        (64 << 20, 4 << 20, 1024, false),
        (64 << 20, 4 << 20, 8 << 20, true),
    ] {
        let fs = MemoryVfs::new();
        write(&fs, b"/in", SHARED);
        write(&fs, b"/out", b"KEEP");
        let before = read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap();
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: memory,
                max_input_bytes: input,
                max_output_bytes: output,
                ..limits()
            },
            None,
        );
        if cancelled {
            budget.cancel_token.cancel();
        }
        let result = execute(&fs, "pdftk /in cat 8 2 2 1 output /out", &budget);
        assert_ne!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(read(&fs, b"/out"), b"KEEP");
        assert_eq!(read(&fs, b"/in"), SHARED);
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        assert_eq!(
            read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap(),
            before
        );
        run(
            &fs,
            "pdftk /in cat 8 2 2 1 output /out",
            &ExecutionBudget::new(limits(), None),
        );
        assert_eq!(images(&fs).iter().collect::<BTreeSet<_>>().len(), 1);
    }
}
