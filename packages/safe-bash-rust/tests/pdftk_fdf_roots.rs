use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

// Canonical inputs from the PDFtk parity audit; all command I/O stays in MemoryVfs.
const PLAIN: &[u8] = include_bytes!("fixtures/pdftk-fdf-base-plain.pdf");
const NESTED: &[u8] = include_bytes!("fixtures/pdftk-fdf-base-nested.pdf");
const CATALOG: &str = "1 0 obj << /FDF << /Fields [2 0 R] >> >> endobj";
const SELECTED: &str = "2 0 obj << /T (answer) /V (RIGHT) >> endobj";
const ORPHAN: &str = "3 0 obj << /T (answer) /V (WRONG) >> endobj";

fn fill(input: &[u8], data: &str, expected: &str, limits: ShellLimits, failure: bool) -> Vec<u8> {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (path, bytes) in [
        (b"/in".as_slice(), input),
        (b"/data", data.as_bytes()),
        (b"/out", b"KEEP"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    shell.exec("mkdir /scratch").unwrap();
    let before = shell.exec("find / -type f").unwrap().stdout;
    shell.set_limits(limits);
    let result = shell.exec("TMPDIR=/scratch pdftk /in fill_form /data output /out uncompress");
    if failure {
        assert!(
            !matches!(result, Ok(ref r) if r.exit_code == 0),
            "{result:?}"
        );
    } else {
        let result = result.unwrap();
        assert_eq!(result.exit_code, 0, "{data}: {result:?}");
        assert!(!result.used_typescript_bridge);
    }
    shell.set_limits(Default::default());
    let output = run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap();
    if failure {
        assert_eq!(output, b"KEEP");
    } else {
        let report = shell.exec("pdftk /out dump_data_fields_utf8").unwrap();
        assert_eq!(report.exit_code, 0, "{report:?}");
        assert!(
            report.stdout.contains(&format!("FieldValue: {expected}\n")),
            "{data}: {report:?}"
        );
        let pdf = String::from_utf8_lossy(&output);
        assert!(pdf.contains(&format!("({expected}) Tj")), "{data}: {pdf}");
        assert!(!pdf.contains("WRONG"), "{data}: {pdf}");
    }
    for (path, bytes) in [(b"/in".as_slice(), input), (b"/data", data.as_bytes())] {
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
            bytes
        );
    }
    assert_eq!(shell.exec("find / -type f").unwrap().stdout, before);
    output
}

#[test]
fn selected_graph_ignores_physical_after_orphan() {
    let mut outputs = vec![];
    for orphan in ["", ORPHAN] {
        let data = format!(
            "%FDF-1.2\n{CATALOG}\n{SELECTED}\n{orphan}\ntrailer << /Root 1 0 R >>\n%%EOF\n"
        );
        outputs.push(fill(PLAIN, &data, "RIGHT", Default::default(), false));
    }
    assert_eq!(outputs[0], outputs[1]);
}

#[test]
fn canonical_and_abbreviated_roots_select_only_their_fields() {
    for (body, expected) in [
        (format!("{CATALOG} {ORPHAN} {SELECTED} trailer << /Root 1 0 R >>"), "RIGHT"),
        (format!("1 0 obj << /FDF << /Fields [] >> >> endobj {ORPHAN} trailer << /Root 1 0 R >>"), "OLD"),
        (format!("1 0 obj << /FDF << >> >> endobj {ORPHAN} trailer << /Root 1 0 R >>"), "OLD"),
        (format!("{CATALOG} {SELECTED} trailer << /Root 99 0 R >>"), "OLD"),
        (format!("9 0 obj << /FDF << /Fields [3 0 R] >> >> endobj {ORPHAN} {CATALOG} {SELECTED} trailer << /Root 1 0 R >>"), "RIGHT"),
        (format!("{CATALOG} {SELECTED} {ORPHAN}"), "RIGHT"),
        (format!("<< /Fields [2 0 R] >> {SELECTED} {ORPHAN}"), "RIGHT"),
        ("<< /T (answer) /V (RIGHT) >>".into(), "RIGHT"),
        (format!("{ORPHAN} trailer << /Root << /FDF << /Fields [<< /T (answer) /V (RIGHT) >>] >> >> >>"), "RIGHT"),
        (format!("{CATALOG} 2 0 obj << /T (answer) /V (RIGHT) /Other << /T (answer) /V (WRONG) >> >> endobj trailer << /Root 1 0 R >>"), "RIGHT"),
        (format!("{CATALOG} {SELECTED} trailer << /Root 99 0 R >> trailer << /Root 1 0 R >>"), "RIGHT"),
        ("1 7 obj << /FDF 4 7 R >> endobj 4 7 obj << /Fields 5 0 R >> endobj 5 0 obj [2 7 R] endobj 2 7 obj << /T (answer) /V (RIGHT) >> endobj 2 0 obj << /T (answer) /V (WRONG) >> endobj 1 0 obj << /FDF << /Fields [2 0 R] >> >> endobj trailer << /Root 1 7 R >>".into(), "RIGHT"),
        (format!("{CATALOG} 2 7 obj << /T (answer) /V (WRONG) >> endobj trailer << /Root 1 0 R >>"), "OLD"),
    ] {
        fill(PLAIN, &format!("%FDF-1.2\n{body}\n%%EOF"), expected, Default::default(), false);
    }
}

#[test]
fn hierarchical_kids_follow_indirect_arrays_and_bound_cycles() {
    let data = "%FDF-1.2\n1 0 obj << /FDF << /Fields [2 0 R] >> >> endobj\n2 0 obj << /T (group) /Kids 4 0 R >> endobj\n4 0 obj [2 0 R 5 7 R 5 7 R] endobj\n5 7 obj << /T (answer) /V (RIGHT) >> endobj\n5 0 obj << /T (group.answer) /V (WRONG) >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF";
    fill(NESTED, data, "RIGHT", Default::default(), false);
}

#[test]
fn selected_graph_limits_preserve_inputs_destination_and_scratch() {
    let data = format!("%FDF-1.2\n{CATALOG} {SELECTED} {ORPHAN} trailer << /Root 1 0 R >>");
    for limits in [
        ShellLimits {
            max_input_bytes: 1,
            ..Default::default()
        },
        ShellLimits {
            max_memory_bytes: 1024,
            ..Default::default()
        },
        ShellLimits {
            max_output_bytes: 1,
            ..Default::default()
        },
    ] {
        fill(PLAIN, &data, "", limits, true);
    }
    let mut deep = format!("%FDF-1.2\n{CATALOG}\n");
    for id in 2..80 {
        deep.push_str(&format!("{id} 0 obj << /Kids [{} 0 R] >> endobj\n", id + 1));
    }
    deep.push_str("80 0 obj << /T (answer) /V (RIGHT) >> endobj trailer << /Root 1 0 R >>");
    fill(PLAIN, &deep, "", Default::default(), true);
}
