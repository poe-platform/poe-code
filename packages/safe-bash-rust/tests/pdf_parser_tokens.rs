use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{CancellationToken, ExecOptions, Shell, ShellLimits};

fn document() -> Vec<u8> {
    let mut pdf = b"%PDF-1.4\n".to_vec();
    let nested = format!("<< /K [{}] >>", "<< /K [0 [1 2]] >> ".repeat(40));
    let mut offsets = Vec::new();
    for body in [
        "<< /Type /Catalog /Pages 2 0 R /StructTreeRoot 4 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] /Resources <<>> >>",
        &nested,
    ] {
        offsets.push(pdf.len());
        pdf.extend_from_slice(format!("{} 0 obj\n{body}\nendobj\n", offsets.len()).as_bytes());
    }
    let xref = pdf.len();
    pdf.extend_from_slice(b"xref\n0 5\n0000000000 65535 f \n");
    for offset in offsets {
        pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(format!("trailer << /Size 5 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n").as_bytes());
    pdf
}

#[test]
fn pdf_parser_tokens_bound_nested_and_compressed_objects_before_commit() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let input = document();
    run_fuse_future(write_fuse_file(shell.fs().as_ref(), b"/plain.pdf", &input, &Default::default())).unwrap();
    let packed = shell.exec("qpdf /plain.pdf --object-streams=generate /packed.pdf").unwrap();
    assert_eq!((packed.exit_code, packed.stderr.as_str()), (0, ""));
    for file in ["plain", "packed"] {
        for operation in ["/out.pdf", "--pages . 1 -- /out.pdf", "-", "--replace-input"] {
            let command = format!("qpdf /{file}.pdf {operation}");
            let original = fs.export_entries().unwrap();
            let mut low = 0;
            let mut high = 4096;
            // Find the command's boundary, then exercise exact and one-short budgets.
            while low < high {
                let limit = low + (high - low) / 2;
                shell.set_limits(ShellLimits { max_pdf_parser_tokens: limit, ..Default::default() });
                let result = shell.exec(&command).unwrap();
                fs.replace_entries(&original).unwrap();
                if result.exit_code == 0 { high = limit; } else { low = limit + 1; }
            }
            assert!(high > 40 && high < 4096, "{command}: {high}");
            for limit in [0, 1, high - 1, high] {
                run_fuse_future(write_fuse_file(shell.fs().as_ref(), b"/out.pdf", b"KEEP", &Default::default())).unwrap();
                let before = fs.export_entries().unwrap();
                shell.set_limits(ShellLimits { max_pdf_parser_tokens: limit, ..Default::default() });
                let result = shell.exec(&command).unwrap();
                assert!(!result.used_typescript_bridge);
                if limit == high {
                    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""), "{command}: {limit}");
                } else {
                    assert_eq!(result.exit_code, 2, "{command}: {limit}");
                    assert!(result.stderr.contains("PDF parser token limit exceeded"), "{command}: {limit}: {}", result.stderr);
                    assert!(result.stdout.is_empty());
                    assert_eq!(fs.export_entries().unwrap(), before, "input, destination and scratch: {command}");
                }
                fs.replace_entries(&original).unwrap();
            }
        }
    }
}

#[test]
fn pdf_parser_allowance_keeps_other_limits_and_cancellation_independent() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let input = document();
    for (path, bytes) in [(b"/in.pdf".as_slice(), input.as_slice()), (b"/out.pdf", b"KEEP")] {
        run_fuse_future(write_fuse_file(shell.fs().as_ref(), path, bytes, &Default::default())).unwrap();
    }
    let before = fs.export_entries().unwrap();
    for limits in [
        ShellLimits { max_memory_bytes: 0, ..Default::default() },
        ShellLimits { max_input_bytes: input.len() - 1, ..Default::default() },
        ShellLimits { max_output_bytes: 0, ..Default::default() },
        ShellLimits { max_commands: 0, ..Default::default() },
    ] {
        shell.set_limits(ShellLimits { max_pdf_parser_tokens: 10_000_000, ..limits });
        let result = shell.exec("qpdf /in.pdf /out.pdf");
        assert!(result.is_err() || result.unwrap().exit_code != 0);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
    shell.set_limits(Default::default());
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(shell.exec_cancellable("qpdf /in.pdf /out.pdf", ExecOptions::default(), cancel).unwrap_err().contains("cancelled"));
    assert_eq!(fs.export_entries().unwrap(), before);
    for command in ["qpdf /in.pdf --show-npages", "pdfinfo /in.pdf", "pdftotext /in.pdf -"] {
        shell.set_limits(ShellLimits { max_pdf_parser_tokens: 0, ..Default::default() });
        assert_ne!(shell.exec(command).unwrap().exit_code, 0, "{command}");
        shell.set_limits(Default::default());
        assert_eq!(shell.exec(command).unwrap().exit_code, 0, "{command}");
    }
    assert_eq!(run_fuse_future(read_fuse_file(shell.fs().as_ref(), b"/out.pdf", &Default::default())).unwrap(), b"KEEP");
}
