use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{fmt::Write, sync::Arc};

fn date_pdf(date: &str) -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>".to_string(),
        format!("<< /CreationDate ({date}) /ModDate ({date}) >>"),
    ];
    let mut pdf = "%PDF-1.4\n".to_string();
    let mut offsets = Vec::new();
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", index + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 5\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size 5 /Root 1 0 R /Info 4 0 R >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn metadata_dates_convert_source_offsets_to_utc_and_preserve_iso_and_raw() {
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (raw, normal, iso) in [
        (
            "D:20261214093000+05'30'",
            "Mon Dec 14 04:00:00 2026 UTC",
            "2026-12-14T09:30:00+05:30",
        ),
        (
            "D:20261214101530+05'45'",
            "Mon Dec 14 04:30:30 2026 UTC",
            "2026-12-14T10:15:30+05:45",
        ),
        (
            "D:20261214003000-08'00'",
            "Mon Dec 14 08:30:00 2026 UTC",
            "2026-12-14T00:30:00-08",
        ),
        (
            "D:20260101003000+02'00'",
            "Wed Dec 31 22:30:00 2025 UTC",
            "2026-01-01T00:30:00+02",
        ),
        (
            "D:20261231234530-03'30'",
            "Fri Jan  1 03:15:30 2027 UTC",
            "2026-12-31T23:45:30-03:30",
        ),
        (
            "D:20240301001500+00'30'",
            "Thu Feb 29 23:45:00 2024 UTC",
            "2024-03-01T00:15:00+00:30",
        ),
        (
            "D:20260301001500+00'30'",
            "Sat Feb 28 23:45:00 2026 UTC",
            "2026-03-01T00:15:00+00:30",
        ),
        (
            "D:20260430234500-00'30'",
            "Fri May  1 00:15:00 2026 UTC",
            "2026-04-30T23:45:00-00:30",
        ),
        (
            "D:19700101001500+00'30'",
            "Wed Dec 31 23:45:00 1969 UTC",
            "1970-01-01T00:15:00+00:30",
        ),
        (
            "D:20261214101530Z",
            "Mon Dec 14 10:15:30 2026 UTC",
            "2026-12-14T10:15:30Z",
        ),
        (
            "D:20261214101530",
            "Mon Dec 14 10:15:30 2026 UTC",
            "2026-12-14T10:15:30Z",
        ),
        (
            "D:2026",
            "Thu Jan  1 00:00:00 2026 UTC",
            "2026-01-01T00:00:00Z",
        ),
    ] {
        let bytes = date_pdf(raw);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        for report in ["", "-custom"] {
            for (flag, expected) in [
                ("", normal),
                ("-isodates", iso),
                ("-rawdates", raw),
                ("-isodates -rawdates", iso),
                ("-rawdates -isodates", iso),
            ] {
                let result = shell
                    .exec(&format!("pdfinfo {report} {flag} /in.pdf"))
                    .unwrap();
                assert_eq!(
                    result.exit_code, 0,
                    "{raw} {report} {flag}: {}",
                    result.stderr
                );
                assert!(result.stderr.is_empty(), "{}", result.stderr);
                assert!(!result.used_typescript_bridge);
                let dates = format!("CreationDate:    {expected}\nModDate:         {expected}\n");
                if report == "-custom" {
                    assert_eq!(result.stdout, dates, "{raw} {report} {flag}");
                } else {
                    assert!(
                        result.stdout.starts_with(&dates),
                        "{raw} {report} {flag}: {}",
                        result.stdout
                    );
                }
            }
        }
    }
}
