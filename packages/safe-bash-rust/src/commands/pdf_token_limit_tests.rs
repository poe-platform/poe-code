use super::{Cursor, Tokens};
use crate::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};

fn document(extra: &str) -> Vec<u8> {
    let bodies = [
        "<< /Type /Catalog /Pages 2 0 R /StructTreeRoot 4 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] /Resources <<>> >>",
        extra,
    ];
    let mut pdf = b"%PDF-1.4\n".to_vec();
    let mut offsets = Vec::new();
    for (index, body) in bodies.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend_from_slice(format!("{} 0 obj\n{body}\nendobj\n", index + 1).as_bytes());
    }
    let xref = pdf.len();
    pdf.extend_from_slice(b"xref\n0 5\n0000000000 65535 f \n");
    for offset in offsets {
        pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!("trailer << /Size 5 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n").as_bytes(),
    );
    pdf
}

#[test]
fn qpdf_token_limit_reports_resource_failure_without_publishing() {
    let input = document(&format!("<< /K [{}] >>", "0 ".repeat(400)));
    let malformed = document("<< /K <GG> >>");
    let (mut shell, _) = crate::Shell::with_memory_fs();
    shell.exec("cd /").unwrap();
    for (input, expected, selected_expected) in [
        (
            &input,
            "qpdf: PDF parser token limit exceeded\n",
            "qpdf: PDF parser token limit exceeded\n",
        ),
        (
            &malformed,
            "qpdf: invalid PDF object graph\n",
            "qpdf: could not copy primary PDF catalog\n",
        ),
    ] {
        for limit in [200, 350] {
            for (operation, expected) in [
                ("out.pdf", expected),
                ("--pages . 1 -- out.pdf", selected_expected),
                ("-", expected),
                ("--replace-input", expected),
            ] {
                for (path, bytes) in [
                    (b"/in.pdf".as_slice(), input.as_slice()),
                    (b"/out.pdf", b"KEEP"),
                ] {
                    run_fuse_future(write_fuse_file(
                        shell.fs().as_ref(),
                        path,
                        bytes,
                        &Default::default(),
                    ))
                    .unwrap();
                }
                let result = {
                    shell.set_limits(crate::ShellLimits { max_pdf_parser_tokens: limit, ..Default::default() });
                    shell.exec(&format!("qpdf in.pdf {operation}")).unwrap()
                };
                assert_eq!(
                    (
                        result.exit_code,
                        result.stdout.as_str(),
                        result.stderr.as_str()
                    ),
                    (2, "", expected),
                    "{operation}"
                );
                assert!(!result.used_typescript_bridge);
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        shell.fs().as_ref(),
                        b"/in.pdf",
                        &Default::default()
                    ))
                    .unwrap(),
                    *input
                );
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        shell.fs().as_ref(),
                        b"/out.pdf",
                        &Default::default()
                    ))
                    .unwrap(),
                    b"KEEP"
                );
            }
        }
    }
    run_fuse_future(write_fuse_file(
        shell.fs().as_ref(),
        b"/in.pdf",
        &input,
        &Default::default(),
    ))
    .unwrap();
    shell.set_limits(Default::default());
    let result = shell.exec("qpdf in.pdf out.pdf").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let output = run_fuse_future(read_fuse_file(
        shell.fs().as_ref(),
        b"/out.pdf",
        &Default::default(),
    ))
    .unwrap();
    let (mut objects, trailer) = super::index(&output, "", true, &Default::default(), None).unwrap();
    let root = trailer.get(b"Root").unwrap().reference().unwrap();
    assert!(
        objects
            .object(root)
            .unwrap()
            .0
            .get(b"StructTreeRoot")
            .is_some()
    );
}

#[test]
fn token_limit_is_distinct_from_syntax_at_the_budget_boundary() {
    for (bytes, succeeds) in [(b"0".as_slice(), true), (b"<GG>", false)] {
        let mut tokens = Tokens::new(1);
        assert_eq!(
            Cursor(bytes).value(0, &mut tokens, false).is_some(),
            succeeds
        );
        assert_eq!(tokens.remaining, 0);
        assert!(!tokens.exceeded);
    }
    for bytes in [b"[0]".as_slice(), b"<< /K 0 >>"] {
        let mut tokens = Tokens::new(1);
        assert!(Cursor(bytes).value(0, &mut tokens, false).is_none());
        assert!(tokens.exceeded);
    }
    let mut tokens = Tokens::new(2);
    assert!(tokens.consume(3).is_none());
    assert!(tokens.exceeded);
    assert!(
        tokens.consume(1).is_none(),
        "exhausted budgets cannot resume parsing"
    );
}

#[test]
fn parser_token_failures_release_memory_and_keep_exact_reader_boundaries() {
    let input = document("<< /K [<< /K [0 [1 2]] >>] >>");
    let guard = crate::AllocationGuard::new(1_000_000);
    let allowance = 4096;
    let limits = crate::ShellLimits { max_pdf_parser_tokens: allowance, ..Default::default() };
    let (objects, _) = super::index(&input, "", true, &limits, Some(guard.scope())).unwrap();
    let used = allowance - objects.tokens.remaining;
    assert!(used > 1);
    drop(objects);
    assert_eq!(guard.current_bytes(), 0);
    for limit in [0, 1, used - 1, used] {
        let limits = crate::ShellLimits { max_pdf_parser_tokens: limit, ..Default::default() };
        let result = super::index(&input, "", true, &limits, Some(guard.scope()));
        if limit == used {
            assert!(result.is_ok());
        } else {
            assert_eq!(result.err(), Some(super::TOKEN_LIMIT));
            assert_eq!(guard.current_bytes(), 0);
        }
    }
    assert_eq!(guard.current_bytes(), 0);
}
