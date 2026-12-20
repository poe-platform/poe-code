use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

const PORTRAIT: &[u8] = include_bytes!("fixtures/pdftocairo-paper-a.pdf");
const LANDSCAPE: &[u8] = include_bytes!("fixtures/pdftocairo-paper-c.pdf");
const FULL_PAGE: &[u8] =
    include_bytes!("../../safe-bash-command-pdftoppm/src/fixtures/eps-range.pdf");
const OUTPUTS: [&str; 5] = [
    "/export",
    "/export.ps",
    "/export.eps",
    "/export-1.ps",
    "/export-1.eps",
];

fn run(input: &[u8], flags: &[&str], limit: usize) -> (i32, String) {
    let fs = MemoryVfs::new();
    for (path, bytes) in [("/in.pdf", input)]
        .into_iter()
        .chain(OUTPUTS.map(|path| (path, b"KEEP".as_slice())))
    {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let args = ["-ps", "-r", "72"]
        .into_iter()
        .chain(flags.iter().copied())
        .chain(["/in.pdf", "/export"])
        .map(str::to_owned)
        .collect::<Vec<_>>();
    let budget = ExecutionBudget::new(
        ShellLimits {
            max_output_bytes: limit,
            ..Default::default()
        },
        None,
    );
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
    assert_eq!(result.stdout, "");
    if result.exit_code == 0 {
        assert_eq!(result.stderr, "");
    }
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
        input
    );
    for path in &OUTPUTS[1..] {
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                path.as_bytes(),
                &Default::default()
            ))
            .unwrap(),
            b"KEEP"
        );
    }
    let output =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/export", &Default::default())).unwrap();
    (result.exit_code, String::from_utf8(output).unwrap())
}

fn pixels(page: &str) -> &str {
    page.split("colorimage\n")
        .nth(1)
        .unwrap()
        .split("\ngrestore")
        .next()
        .unwrap()
}

#[test]
fn custom_paper_centers_and_fits_every_page_without_changing_artwork() {
    // Poppler 24.02.0 at 72 DPI: portrait pages use 220x240 paper with
    // (50,30) margins. The Rotate180 landscape page uses equivalent rotated
    // 240x220 paper with (20,50) margins. Smaller paper shrinks to fit.
    for (input, source_size, count, paper, page_size, translation, scale) in [
        (
            PORTRAIT,
            "120 180",
            2,
            ["220", "240"],
            "220 240",
            "50 30",
            "120 180",
        ),
        (
            LANDSCAPE,
            "200 120",
            1,
            ["220", "240"],
            "240 220",
            "20 50",
            "200 120",
        ),
        (
            FULL_PAGE,
            "60 40",
            2,
            ["30", "30"],
            "30 30",
            "0 5",
            "0.5 0.5",
        ),
    ] {
        let (code, plain) = run(input, &[], 8 * 1024 * 1024);
        assert_eq!(code, 0);
        assert!(plain.contains(&format!("%%BoundingBox: 0 0 {source_size}\n")));
        assert_eq!(
            plain.matches(&format!("/PageSize [{source_size}]")).count(),
            count
        );
        let original = plain.split("%%Page: ").skip(1).collect::<Vec<_>>();
        let flags = ["-paperw", paper[0], "-paperh", paper[1]];
        let (code, output) = run(input, &flags, 8 * 1024 * 1024);
        assert_eq!(code, 0);
        assert!(
            output.contains(&format!("%%BoundingBox: 0 0 {page_size}\n")),
            "{page_size}"
        );
        assert!(output.contains(&format!("%%Pages: {count}\n")));
        assert_eq!(output.matches("showpage\n").count(), count);
        for (page, original) in output.split("%%Page: ").skip(1).zip(&original) {
            assert!(page.contains(&format!("/PageSize [{page_size}]")));
            assert!(page.contains(&format!("{translation} translate\n{scale} scale\n")));
            if input == FULL_PAGE {
                assert!(!page.contains("colorimage"));
                let drawing = |page: &str| page.split_once("] concat\n").unwrap().1.to_owned();
                assert_eq!(drawing(page), drawing(original));
                assert!(page.contains("60 40 lineto"));
            } else {
                assert_eq!(pixels(page), pixels(original));
                assert!(
                    pixels(page)
                        .as_bytes()
                        .as_chunks::<6>()
                        .0
                        .iter()
                        .any(|rgb| rgb != b"ffffff")
                );
            }
        }
        let (code, unchanged) = run(
            input,
            &[&flags[..], &["-origpagesizes"]].concat(),
            8 * 1024 * 1024,
        );
        assert_eq!(code, 0);
        assert_eq!(unchanged, plain);
    }
}

#[test]
fn custom_paper_preserves_selection_and_atomic_output_budgets() {
    let paper = ["-paperw", "220", "-paperh", "240"];
    let (code, all) = run(PORTRAIT, &paper, 8 * 1024 * 1024);
    assert_eq!(code, 0);
    let pages = all.split("%%Page: ").skip(1).collect::<Vec<_>>();
    for (selection, index) in [
        (vec!["-f", "2", "-l", "2"], 1),
        (vec!["-e"], 1),
        (vec!["-o"], 0),
    ] {
        let (code, output) = run(
            PORTRAIT,
            &[&paper[..], &selection].concat(),
            8 * 1024 * 1024,
        );
        assert_eq!(code, 0);
        assert!(output.contains("%%Pages: 1\n"));
        assert_eq!(output.matches("showpage\n").count(), 1);
        assert!(output.contains("/PageSize [220 240]"));
        assert!(output.contains("50 30 translate\n120 180 scale\n"));
        assert_eq!(pixels(&output), pixels(pages[index]));
    }
    let (code, exact) = run(PORTRAIT, &paper, all.len());
    assert_eq!(code, 0);
    assert_eq!(exact, all);
    let (code, failed) = run(PORTRAIT, &paper, all.len() - 1);
    assert_eq!(code, 1);
    assert_eq!(failed, "KEEP");
}

#[test]
fn custom_paper_uses_points_independently_of_raster_resolution() {
    let (code, output) = run(
        PORTRAIT,
        &["-paperw", "220", "-paperh", "240", "-r", "144"],
        8 * 1024 * 1024,
    );
    assert_eq!(code, 0);
    assert_eq!(output.matches("/PageSize [220 240]").count(), 2);
    assert_eq!(
        output
            .matches("50 30 translate\n120 180 scale\n240 360 8")
            .count(),
        2
    );
}
