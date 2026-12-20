use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, commands::archive::try_run_archive_command};

#[test]
fn html_headers_preserve_standard_metadata_and_source_date_offsets() {
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/input.pdf",
        include_bytes!("fixtures/pdftotext-htmlmeta.pdf"),
        &Default::default(),
    ))
    .unwrap();
    // Recorded Poppler 24.02.0 header for this Helvetica PDF.
    let expected_head = concat!(
        "\n<title>Quarterly Report</title>\n",
        "<meta name=\"Subject\" content=\"Sales figures\"/>\n",
        "<meta name=\"Keywords\" content=\"alpha, beta\"/>\n",
        "<meta name=\"Author\" content=\"Jane Doe\"/>\n",
        "<meta name=\"Creator\" content=\"Report App\"/>\n",
        "<meta name=\"Producer\" content=\"Report Library\"/>\n",
        "<meta name=\"CreationDate\" content=\"2024-02-29T12:34:56+05:30\"/>\n",
        "<meta name=\"ModDate\" content=\"2025-01-01T00:00:00Z\"/>\n",
    );
    for flag in ["-htmlmeta", "-bbox"] {
        let result = try_run_archive_command(
            "pdftotext",
            &[flag.into(), "/input.pdf".into(), "-".into()],
            "",
            "/",
            &Default::default(),
            &fuse,
            &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(result.exit_code, 0, "{flag}: {}", result.stderr);
        assert!(result.stderr.is_empty(), "{flag}: {}", result.stderr);
        let head = result.stdout.split_once("<head>").unwrap().1;
        assert_eq!(
            head.split_once("</head>").unwrap().0,
            expected_head,
            "{flag}"
        );
        if flag == "-bbox" {
            assert!(
                result
                    .stdout
                    .contains("<page width=\"216.000000\" height=\"144.000000\">")
            );
            assert!(result.stdout.contains("<word xMin=\"18.000000\" yMin=\"27.384000\" xMax=\"54.012000\" yMax=\"38.484000\">Report</word>"));
            assert!(result.stdout.contains("<word xMin=\"57.348000\" yMin=\"27.384000\" xMax=\"83.364000\" yMax=\"38.484000\">body</word>"));
        } else {
            assert!(result.stdout.contains("Report body"));
        }
    }
}
