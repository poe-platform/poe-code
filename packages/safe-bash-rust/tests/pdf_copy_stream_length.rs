use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, ShellLimits};
use std::collections::BTreeMap;
use std::fmt::Write;

const MISSING: &[u8] =
    include_bytes!("../../pdf-ast/src/fixtures/stream-length-reference/missing.pdf");
const VALID: &[u8] = include_bytes!("../../pdf-ast/src/fixtures/stream-length-reference/valid.pdf");
const CONTENT: &str =
    "BT /F1 18 Tf 20 100 Td (ORIGINAL CONTENT) Tj ET\n0 0.3 0.7 rg 20 20 100 30 re f\n";
const ASSEMBLY: [&str; 2] = [
    "qpdf in.pdf --pages . 1 -- out.pdf",
    "pdftk in.pdf cat output out.pdf dont_ask",
];

fn run(
    fs: &MemoryVfs,
    command: &str,
    budget: &ExecutionBudget,
) -> safe_bash_rust::shell::builtins::BuiltinOutcome {
    let mut words = command.split_whitespace();
    try_run_archive_command(
        words.next().unwrap(),
        &words.map(String::from).collect::<Vec<_>>(),
        "",
        "/",
        &BTreeMap::new(),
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

// Keep correct xref offsets when varying only the stream dictionary.
fn with_dictionary(dictionary: &str) -> Vec<u8> {
    let text = std::str::from_utf8(VALID).unwrap();
    let mut output = String::from("%PDF-1.7\n");
    let mut offsets = Vec::new();
    for object in text.split("endobj\n").take(6) {
        offsets.push(output.len());
        let object = object.strip_prefix("%PDF-1.7\n").unwrap_or(object);
        output.push_str(&object.replace("<< /Length 6 0 R >>", dictionary));
        output.push_str("endobj\n");
    }
    let xref = output.len();
    output.push_str("xref\n0 7\n0000000000 65535 f \n");
    for offset in offsets {
        writeln!(output, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        output,
        "trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    output.into_bytes()
}

fn assert_content(fs: &MemoryVfs) -> String {
    let budget = ExecutionBudget::default();
    let check = run(fs, "qpdf out.pdf --check", &budget);
    assert_eq!(check.exit_code, 0, "{}", check.stderr);
    let pages = run(fs, "qpdf out.pdf --show-pages", &budget);
    assert_eq!(pages.exit_code, 0, "{}", pages.stderr);
    let id = pages
        .stdout
        .split("  content:\n")
        .nth(1)
        .unwrap()
        .split_whitespace()
        .next()
        .unwrap();
    let stream = run(
        fs,
        &format!("qpdf out.pdf --show-object={id} --filtered-stream-data"),
        &budget,
    );
    assert_eq!(stream.exit_code, 0, "{}", stream.stderr);
    assert_eq!(stream.stdout, CONTENT);
    let object = run(fs, &format!("qpdf out.pdf --show-object={id}"), &budget);
    assert_eq!(object.exit_code, 0, "{}", object.stderr);
    let mut length = object
        .stdout
        .split("/Length ")
        .nth(1)
        .unwrap()
        .split_whitespace();
    assert!(length.next().unwrap().parse::<usize>().unwrap() > 0);
    assert_ne!(
        length.next(),
        Some("0"),
        "length must be direct: {}",
        object.stdout
    );
    assert!(!String::from_utf8_lossy(&read(fs, b"/out.pdf")).contains("99 0 R"));
    object.stdout
}

#[test]
fn dangling_and_valid_lengths_survive_assembly_and_ordinary_rewrites() {
    for (input, recovered) in [(MISSING, true), (VALID, false)] {
        for command in ASSEMBLY.into_iter().chain([
            "qpdf in.pdf out.pdf",
            "pdftk in.pdf output out.pdf dont_ask",
        ]) {
            let fs = MemoryVfs::new();
            write(&fs, b"/in.pdf", input);
            write(&fs, b"/out.pdf", b"KEEP");
            let budget = ExecutionBudget::default();
            let result = run(&fs, command, &budget);
            let expected = if recovered && command.starts_with("qpdf") {
                3
            } else {
                0
            };
            assert_eq!(
                result.exit_code, expected,
                "{command}/{recovered}: {}",
                result.stderr
            );
            assert_content(&fs);
            assert_eq!(read(&fs, b"/in.pdf"), input);
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}

#[test]
fn discarded_compound_lengths_do_not_copy_their_dependencies() {
    for dictionary in ["<< /Length [99 0 R] >>", "<< /Length << /Old 99 0 R >> >>"] {
        for command in ASSEMBLY {
            let fs = MemoryVfs::new();
            write(&fs, b"/in.pdf", &with_dictionary(dictionary));
            let result = run(&fs, command, &ExecutionBudget::default());
            assert_eq!(
                result.exit_code,
                if command.starts_with("qpdf") { 3 } else { 0 },
                "{command}/{dictionary}: {}",
                result.stderr
            );
            assert_content(&fs);
        }
    }
}

#[test]
fn dependencies_reachable_outside_length_are_still_copied_or_rejected() {
    for command in ASSEMBLY {
        for (dictionary, valid) in [
            ("<< /Length 6 0 R /Alias 6 0 R >>", true),
            ("<< /Length 99 0 R /Alias 99 0 R >>", false),
        ] {
            let fs = MemoryVfs::new();
            let input = with_dictionary(dictionary);
            write(&fs, b"/in.pdf", &input);
            write(&fs, b"/out.pdf", b"KEEP");
            let result = run(&fs, command, &ExecutionBudget::default());
            if valid {
                assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
                let object = assert_content(&fs);
                let id = object
                    .split("/Alias ")
                    .nth(1)
                    .unwrap()
                    .split_whitespace()
                    .next()
                    .unwrap();
                let alias = run(
                    &fs,
                    &format!("qpdf out.pdf --show-object={id}"),
                    &ExecutionBudget::default(),
                );
                assert_eq!((alias.exit_code, alias.stdout.trim()), (0, "79"));
            } else {
                assert_eq!(
                    result.exit_code,
                    if command.starts_with("qpdf") { 2 } else { 1 },
                    "{command}: {}",
                    result.stderr
                );
                assert_eq!(read(&fs, b"/out.pdf"), b"KEEP");
            }
            assert_eq!(read(&fs, b"/in.pdf"), input);
        }
    }
}

#[test]
fn recovered_length_copy_keeps_seeded_output_on_budget_and_cancellation_failures() {
    for command in ASSEMBLY {
        for (memory, output, cancelled) in [
            (1024, 1024 * 1024, false),
            (8 * 1024 * 1024, 100, false),
            (8 * 1024 * 1024, 1024 * 1024, true),
        ] {
            let fs = MemoryVfs::new();
            write(&fs, b"/in.pdf", MISSING);
            write(&fs, b"/out.pdf", b"KEEP");
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_memory_bytes: memory,
                    max_output_bytes: output,
                    ..Default::default()
                },
                None,
            );
            if cancelled {
                budget.cancel_token.cancel();
            }
            let result = run(&fs, command, &budget);
            assert!(
                ![0, 3].contains(&result.exit_code),
                "{command}: {}",
                result.stderr
            );
            assert_eq!(read(&fs, b"/out.pdf"), b"KEEP");
            assert_eq!(read(&fs, b"/in.pdf"), MISSING);
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}
