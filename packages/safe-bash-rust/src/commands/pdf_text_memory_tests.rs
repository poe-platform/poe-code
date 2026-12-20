use crate::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use crate::{ExecutionBudget, ShellLimits};

fn input(kind: &str) -> Vec<u8> {
    if kind == "simple-map" {
        return include_bytes!("../../tests/fixtures/pdf-codespaces/simple-inconsistent.pdf")
            .to_vec();
    }
    if kind == "legacy" {
        return b"%PDF-1.4\n%%PAGE%%\nCaller owned text\n".to_vec();
    }
    let compressed = kind != "plain";
    let text = b"BT /F1 12 Tf 20 60 Td (Caller owned text) Tj ET";
    let mut stream = if compressed {
        crate::commands::codecs::zlib_compress(text)
    } else {
        text.to_vec()
    };
    if kind == "recovered" {
        stream.truncate(stream.len() - 4);
    }
    super::pdf_copy::write_objects("1.7", &[
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>".to_vec(),
        [format!("<< /Length {} {} >>\nstream\n", stream.len(), if compressed { "/Filter /FlateDecode" } else { "" }).into_bytes(), stream, b"\nendstream".to_vec()].concat(),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_vec(),
    ], 4096).unwrap()
}

#[test]
fn pdftotext_shares_caller_memory_and_retires_only_its_own_allocations() {
    for kind in ["plain", "compressed", "recovered", "legacy", "simple-map"] {
        let input = input(kind);
        let (shell, _) = crate::Shell::with_memory_fs();
        let fs = shell.fs().as_ref();
        run_fuse_future(write_fuse_file(fs, b"/in.pdf", &input, &Default::default())).unwrap();
        for option in ["", "-raw", "-layout", "-bbox"] {
            if kind == "legacy" && option == "-bbox" {
                continue;
            }
            for target in ["out.txt", "-"] {
                let mut expected = None;
                for mode in [
                    "unheld", "adequate", "held", "partial", "input", "output", "cancel", "io",
                    "zero", "one",
                ] {
                    let maximum = match mode {
                        "zero" => 0,
                        "one" => 1,
                        _ => 8_388_613,
                    };
                    let held = if mode == "held" {
                        maximum
                    } else if mode == "partial" {
                        maximum - 2048
                    } else if mode == "unheld" {
                        0
                    } else {
                        maximum.min(313)
                    };
                    let budget = ExecutionBudget::new(
                        ShellLimits {
                            max_memory_bytes: maximum,
                            max_input_bytes: if mode == "input" { 1 } else { 65536 },
                            max_output_bytes: if mode == "output" { 1 } else { 65536 },
                            ..Default::default()
                        },
                        None,
                    );
                    let parent = budget.alloc_guard.scope();
                    parent.reserve(held).unwrap();
                    if mode == "held" {
                        assert!(budget.alloc_guard.try_reserve(1).is_err());
                    }
                    if mode == "cancel" {
                        budget.cancel_token.cancel();
                    }
                    run_fuse_future(write_fuse_file(
                        fs,
                        b"/out.txt",
                        b"KEEP",
                        &Default::default(),
                    ))
                    .unwrap();
                    let mut args = Vec::new();
                    if !option.is_empty() {
                        args.push(option.into());
                    }
                    args.push("in.pdf".into());
                    args.push(
                        if mode == "io" {
                            "missing/out.txt"
                        } else {
                            target
                        }
                        .into(),
                    );
                    let result =
                        super::super::cmd_media_doc("pdftotext", &args, "", "/", fs, &budget);
                    assert_eq!(
                        result.exit_code == 0,
                        matches!(mode, "unheld" | "adequate"),
                        "kind={kind} {option} {target} {mode}: {result:?}"
                    );
                    let output =
                        run_fuse_future(read_fuse_file(fs, b"/out.txt", &Default::default()))
                            .unwrap();
                    if matches!(mode, "unheld" | "adequate") {
                        let text = if target == "-" {
                            result.stdout.as_bytes()
                        } else {
                            &output
                        };
                        let mapped = if kind == "simple-map" {
                            b"XYZ".as_slice()
                        } else {
                            b"Caller"
                        };
                        assert!(text.windows(mapped.len()).any(|bytes| bytes == mapped));
                        if let Some(expected) = &expected {
                            assert_eq!(text, expected);
                        } else {
                            expected = Some(text.to_vec());
                        }
                        assert_eq!(
                            result.stderr.contains("Recovered complete Flate stream"),
                            kind == "recovered"
                        );
                    } else {
                        assert!(result.stdout.is_empty());
                        assert_eq!(output, b"KEEP");
                        if matches!(mode, "held" | "partial" | "zero" | "one") {
                            assert!(result.stderr.contains("maxMemoryBytes"), "{result:?}");
                        }
                    }
                    assert_eq!(
                        run_fuse_future(read_fuse_file(fs, b"/in.pdf", &Default::default()))
                            .unwrap(),
                        input
                    );
                    assert_eq!(budget.alloc_guard.current_bytes(), held);
                    drop(parent);
                    assert_eq!(budget.alloc_guard.current_bytes(), 0);
                }
            }
        }
    }
}

#[test]
fn pdftotext_buffered_stdin_keeps_parent_credits() {
    let input = input("plain");
    let stdin = crate::vfs::bytes_to_stream_string(&input);
    let (shell, _) = crate::Shell::with_memory_fs();
    for held in [313, 1_234_567] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: 1_234_567,
                ..Default::default()
            },
            None,
        );
        let parent = budget.alloc_guard.scope();
        parent.reserve(held).unwrap();
        let result = super::super::cmd_media_doc(
            "pdftotext",
            &["-".into(), "-".into()],
            &stdin,
            "/",
            shell.fs().as_ref(),
            &budget,
        );
        assert_eq!(result.exit_code == 0, held == 313, "{result:?}");
        if held == 313 {
            assert_eq!(result.stdout, "Caller owned text\n\n\x0c");
        } else {
            assert!(result.stdout.is_empty());
        }
        assert_eq!(budget.alloc_guard.current_bytes(), held);
        drop(parent);
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}

#[test]
fn pdftotext_admits_stdin_reads_and_retires_on_cancellation() {
    use crate::commands::{CommandInput, FileCommandInput, InputSource};
    use std::cell::Cell;
    use std::cell::RefCell;
    use std::rc::Rc;
    let input = input("plain");
    let (shell, _) = crate::Shell::with_memory_fs();
    for held in [313, 1_234_567] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: 1_234_567,
                ..Default::default()
            },
            None,
        );
        let parent = budget.alloc_guard.scope();
        parent.reserve(held).unwrap();
        let pulls = Rc::new(Cell::new(0));
        let observed = pulls.clone();
        let input = input.clone();
        let chunks = RefCell::new(move |budget: &ExecutionBudget| {
            assert!(budget.alloc_guard.current_bytes() > held);
            observed.set(observed.get() + 1);
            if observed.get() == 1 {
                Some(Ok(input.clone()))
            } else {
                budget.cancel_token.cancel();
                None
            }
        });
        let result = super::super::cmd_pdftotext(
            &["-".into(), "-".into()],
            CommandInput {
                text: &mut String::new(),
                file: Some(FileCommandInput {
                    position: &RefCell::new(Default::default()),
                    unread: &RefCell::new(String::new()),
                    source: InputSource::Chunks(&chunks),
                    budget: &budget,
                }),
            },
            "/",
            shell.fs().as_ref(),
            &budget,
        );
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stdout.is_empty());
        assert!(
            result.stderr.contains(if held == 313 {
                "Execution aborted"
            } else {
                "maxMemoryBytes"
            }),
            "{result:?}"
        );
        assert_eq!(pulls.get(), if held == 313 { 2 } else { 0 });
        assert_eq!(budget.alloc_guard.current_bytes(), held);
        drop(parent);
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
