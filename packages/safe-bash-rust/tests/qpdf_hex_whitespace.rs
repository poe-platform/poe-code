use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn pdf(title: &str) -> Vec<u8> {
    // Minimal one-page outline fixture, checked with native qpdf 12.4.2.
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /Outlines 4 0 R >>".to_owned(),
        "<< /Type /Pages /Count 1 /Kids [3 0 R] >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> >>".to_owned(),
        "<< /Type /Outlines /First 5 0 R /Last 5 0 R /Count 1 >>".to_owned(),
        format!("<< /Title <{title}> /Parent 4 0 R /Dest [3 0 R /Fit] >>"),
    ];
    let mut pdf = String::from("%PDF-1.4\n");
    let mut xref = String::from("xref\n0 6\n0000000000 65535 f \n");
    for (index, object) in objects.iter().enumerate() {
        xref.push_str(&format!("{:010} 00000 n \n", pdf.len()));
        pdf.push_str(&format!("{} 0 obj\n{object}\nendobj\n", index + 1));
    }
    let offset = pdf.len();
    pdf.push_str(&xref);
    pdf.push_str(&format!(
        "trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n{offset}\n%%EOF\n"
    ));
    pdf.into_bytes()
}

fn shell(input: &[u8], limits: ShellLimits) -> (Shell, Arc<MemoryVfs>) {
    let fs = Arc::new(MemoryVfs::new());
    for (path, bytes) in [(b"/in.pdf".as_slice(), input), (b"/out.pdf", b"KEEP")] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(limits);
    (shell, fs)
}

#[test]
fn selection_decodes_pdf_hex_whitespace_and_odd_nibbles() {
    // PDF whitespace is exactly NUL, TAB, LF, FF, CR and SPACE.
    for separator in ["\0", "\t", "\n", "\x0c", "\r", " ", "", "\0\t\n\x0c\r "] {
        for (digits, title) in [("4869", "Hi"), ("486", "H`")] {
            let hex = format!(
                "{separator}{}{separator}{}{separator}{}{separator}{}{separator}",
                &digits[..1],
                &digits[1..2],
                &digits[2..3],
                &digits[3..]
            );
            let input = pdf(&hex);
            let (mut shell, fs) = shell(&input, ShellLimits::default());
            let result = shell.exec("qpdf in.pdf --pages . 1 -- out.pdf").unwrap();
            assert_eq!(result.exit_code, 0, "{hex:?}: {}", result.stderr);
            assert!(result.stdout.is_empty());
            assert!(result.stderr.is_empty());
            assert!(!result.used_typescript_bridge);
            for command in ["qpdf out.pdf --check", "qpdf out.pdf --json"] {
                let result = shell.exec(command).unwrap();
                assert_eq!(result.exit_code, 0, "{hex:?}/{command}: {}", result.stderr);
                assert!(result.stderr.is_empty());
                assert!(!result.used_typescript_bridge);
                if command.ends_with("--json") {
                    let report = json::parse(result.stdout.as_bytes(), Default::default()).unwrap();
                    let Some(Value::Array(outlines)) = report.get("outlines") else {
                        panic!("missing outlines: {report:?}");
                    };
                    assert_eq!(outlines.len(), 1);
                    assert_eq!(
                        outlines[0].get("title"),
                        Some(&Value::String(title.encode_utf16().collect()))
                    );
                    let Some(Value::Array(pages)) = report.get("pages") else {
                        panic!("missing pages: {report:?}");
                    };
                    assert_eq!(pages.len(), 1);
                }
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                input
            );
        }
    }
}

#[test]
fn malformed_hex_preserves_existing_destination() {
    for invalid in ["g", "\x0b", "\x01", "\u{a0}", "/"] {
        let input = pdf(&format!("48{invalid}69"));
        let (mut shell, fs) = shell(&input, ShellLimits::default());
        let result = shell.exec("qpdf in.pdf --pages . 1 -- out.pdf").unwrap();
        assert_eq!(result.exit_code, 2, "{invalid:?}: {result:?}");
        assert!(!result.used_typescript_bridge);
        for (path, expected) in [
            (b"/in.pdf".as_slice(), input.as_slice()),
            (b"/out.pdf", b"KEEP"),
        ] {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                expected
            );
        }
        let listing = shell.exec("ls -1 /").unwrap();
        assert_eq!(listing.stdout, "dev\nin.pdf\nout.pdf\n");
    }
}

#[test]
fn hex_selection_limits_preserve_existing_destination() {
    let input = pdf("48\x0069");
    for (name, limits) in [
        (
            "memory",
            ShellLimits {
                max_memory_bytes: 1024,
                ..Default::default()
            },
        ),
        (
            "input",
            ShellLimits {
                max_input_bytes: input.len() - 1,
                ..Default::default()
            },
        ),
        (
            "output",
            ShellLimits {
                max_output_bytes: 100,
                ..Default::default()
            },
        ),
    ] {
        let (mut shell, fs) = shell(&input, limits);
        let result = shell.exec("qpdf in.pdf --pages . 1 -- out.pdf");
        if name == "input" {
            assert!(result.unwrap_err().contains("maxInputBytes"));
        } else {
            let result = result.unwrap();
            assert_eq!(result.exit_code, 2, "{name}: {result:?}");
            assert!(!result.stderr.is_empty(), "{name}: missing diagnostic");
            assert!(!result.used_typescript_bridge);
        }
        for (path, expected) in [
            (b"/in.pdf".as_slice(), input.as_slice()),
            (b"/out.pdf", b"KEEP"),
        ] {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                expected
            );
        }
        shell.set_limits(ShellLimits::default());
        let listing = shell.exec("ls -1 /").unwrap();
        assert_eq!(listing.stdout, "dev\nin.pdf\nout.pdf\n");
    }
}
