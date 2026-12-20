use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

const INPUT: &[u8] = include_bytes!("../../safe-bash-command-pdftoppm/src/fixtures/eps-range.pdf");
// Recorded Poppler 24 DSC placement and tokens; these are spooler comments.
const REQUIREMENT: &str = "%%Requirements: duplex\n";
const SETUP: &str = "%%BeginSetup\n%%IncludeFeature: *Duplex DuplexNoTumble\n%%EndSetup\n";

#[test]
fn duplex_dsc_preserves_postscript_pages_and_pdf_bytes() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        INPUT,
        &Default::default(),
    ))
    .unwrap();
    for format in ["-ps", "-eps", "-pdf"] {
        for level in [None, Some("-level2"), Some("-level3")] {
            let mut outputs = Vec::new();
            for duplex in [false, true] {
                let args = [format, "-r", "72", "-origpagesizes", "-f", "2", "-l", "2"]
                    .into_iter()
                    .chain(level)
                    .chain(duplex.then_some("-duplex"))
                    .chain(["/in.pdf", "-"])
                    .map(str::to_owned)
                    .collect::<Vec<_>>();
                let budget = ExecutionBudget::new(Default::default(), None);
                let result = try_run_archive_command(
                    "pdftocairo",
                    &args,
                    "",
                    "/",
                    &Default::default(),
                    &fs.fuse(),
                    &budget,
                )
                .unwrap();
                assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
                assert_eq!(result.stderr, "");
                assert_eq!(budget.alloc_guard.current_bytes(), 0);
                outputs.push(result.stdout);
            }
            let plain = &outputs[0];
            let duplex = &outputs[1];
            if format == "-pdf" {
                assert_eq!(duplex, plain);
                continue;
            }
            assert!(!plain.contains(REQUIREMENT));
            assert!(!plain.contains("%%IncludeFeature:"));
            assert!(duplex.contains(&format!("{REQUIREMENT}%%BoundingBox: 0 0 60 40\n")));
            assert!(duplex.contains(&format!("%%EndComments\n{SETUP}%%Page: 1 1\n")));
            assert_eq!(duplex.replace(REQUIREMENT, "").replace(SETUP, ""), *plain);
            if format == "-ps" {
                assert!(!duplex.contains("colorimage"));
                assert!(duplex.contains("0 0 1 setrgbcolor"));
                assert!(duplex.contains("60 40 lineto"));
            } else {
                let pixels = duplex
                    .split("colorimage\n")
                    .nth(1)
                    .unwrap()
                    .split("\ngrestore")
                    .next()
                    .unwrap()
                    .replace('\n', "");
                assert_eq!(pixels, "0000ff".repeat(60 * 40));
            }
        }
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
        INPUT
    );
}

#[test]
fn duplex_dsc_counts_toward_the_output_limit_before_publication() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        INPUT,
        &Default::default(),
    ))
    .unwrap();
    for format in ["-ps", "-eps"] {
        let args = [format, "-r", "72", "-f", "2", "-l", "2", "/in.pdf", "-"].map(str::to_owned);
        let plain = try_run_archive_command(
            "pdftocairo",
            &args,
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &ExecutionBudget::new(Default::default(), None),
        )
        .unwrap();
        assert_eq!(plain.exit_code, 0);
        let target = format!("/out.{}", &format[1..]);
        for extra in [0, REQUIREMENT.len() + SETUP.len()] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                target.as_bytes(),
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_output_bytes: plain.stdout.len() + extra,
                    ..Default::default()
                },
                None,
            );
            let args = [
                format, "-r", "72", "-f", "2", "-l", "2", "-duplex", "/in.pdf", &target,
            ]
            .map(str::to_owned);
            let result = try_run_archive_command(
                "pdftocairo",
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &budget,
            )
            .unwrap();
            let output = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                target.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            assert_eq!(result.stdout, "");
            if extra == 0 {
                assert_eq!(result.exit_code, 1);
                assert_eq!(output, b"KEEP");
            } else {
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                assert_eq!(output.len(), plain.stdout.len() + extra);
            }
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}
