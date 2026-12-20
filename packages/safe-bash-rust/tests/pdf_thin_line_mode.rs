use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, ShellLimits};

const INPUT: &[u8] = include_bytes!("fixtures/thin-lines.pdf");

fn render(mode: &str, failure: &str) -> Vec<u8> {
    let fs = MemoryVfs::new();
    for (path, bytes) in [
        (b"/input.pdf".as_slice(), INPUT),
        (b"/out.ppm", b"KEEP"),
        (b"/unrelated", b"KEEP"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let mut limits = ShellLimits::default();
    match failure {
        "memory" => limits.max_memory_bytes = 32,
        "output" => limits.max_output_bytes = 32,
        _ => (),
    }
    let budget = ExecutionBudget::new(limits, None);
    if failure == "cancel" {
        budget.cancel_token.cancel();
    }
    let mut args = vec!["-r", "72", "-singlefile"];
    if !mode.is_empty() {
        args.extend(["-thinlinemode", mode]);
    }
    args.extend(["/input.pdf", "/out"]);
    let result = try_run_archive_command(
        "pdftoppm",
        &args.into_iter().map(str::to_owned).collect::<Vec<_>>(),
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &budget,
    )
    .unwrap();
    assert_eq!(result.exit_code == 0, failure.is_empty(), "{result:?}");
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
    for (path, bytes) in [(b"/input.pdf".as_slice(), INPUT), (b"/unrelated", b"KEEP")] {
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
            bytes
        );
    }
    let output =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.ppm", &Default::default())).unwrap();
    if !failure.is_empty() {
        assert_eq!(output, b"KEEP");
        return output;
    }
    assert!(result.stderr.is_empty(), "{}", result.stderr);
    let header = b"P6\n128 96\n255\n";
    assert!(output.starts_with(header));
    assert_eq!(output.len(), header.len() + 128 * 96 * 3);
    output[header.len()..].to_vec()
}

#[test]
fn shape_matches_recorded_poppler_axis_interiors_without_changing_controls() {
    let none = render("none", "");
    assert_eq!(render("", ""), none);
    assert_eq!(render("solid", ""), none);
    let shape = render("shape", "");
    // Poppler 24.02.0: one-pixel coverage proportional to the 0.1/0.3pt
    // widths. These samples are away from caps and intersections.
    for (x, y, gray) in [
        (80, 50, 230),
        (90, 50, 179),
        (101, 50, 179),
        (30, 76, 230),
        (30, 65, 179),
        (30, 55, 230),
    ] {
        let offset = (y * 128 + x) * 3;
        assert_eq!(&shape[offset..offset + 3], &[gray; 3], "({x}, {y})");
        for (nx, ny) in if x == 30 {
            [(x, y - 1), (x, y + 1)]
        } else {
            [(x - 1, y), (x + 1, y)]
        } {
            let offset = (ny * 128 + nx) * 3;
            assert_eq!(
                &shape[offset..offset + 3],
                &[255; 3],
                "neighbor ({nx}, {ny})"
            );
        }
    }
    // Preserve native none/solid coverage without asserting full Poppler parity.
    for x in [80, 90] {
        let offset = (50 * 128 + x) * 3;
        assert_eq!(&none[offset..offset + 3], &[191; 3]);
    }
    for y in 0..96 {
        for x in 0..128 {
            if y < 32 || x >= 105 {
                let offset = (y * 128 + x) * 3;
                assert_eq!(
                    &shape[offset..offset + 3],
                    &none[offset..offset + 3],
                    "control ({x}, {y})"
                );
            }
        }
    }
}

#[test]
fn shape_failures_preserve_files_and_release_admission() {
    for failure in ["memory", "output", "cancel"] {
        render("shape", failure);
    }
}
