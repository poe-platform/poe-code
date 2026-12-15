use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits,
    commands::{archive::try_run_archive_command, codecs::inflate_raw},
};

const INPUT: &[u8] = include_bytes!("../../pdf-ast/src/render/fixtures/negative-crop.pdf");

#[test]
fn signed_crop_origins_preserve_pixels_padding_and_budgets() {
    for (command, transparent) in [
        ("pdftoppm", false),
        ("pdftocairo", false),
        ("pdftocairo", true),
    ] {
        for (x, y, red) in [
            (-5, -4, 90),
            (-5, 0, 150),
            (0, -4, 120),
            (0, 0, 200),
            (5, 4, 310),
            (-25, -24, 0),
        ] {
            let fs = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/in.pdf",
                INPUT,
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/out.png",
                b"original",
                &Default::default(),
            ))
            .unwrap();
            let entries = read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap();
            let budget = ExecutionBudget::new(ShellLimits::default(), None);
            let mut args: Vec<String> = [
                "-png",
                "-r",
                "72",
                "-singlefile",
                "-W",
                "20",
                "-H",
                "20",
                "-x",
            ]
            .into_iter()
            .map(str::to_owned)
            .collect();
            args.extend([x.to_string(), "-y".into(), y.to_string()]);
            if transparent {
                args.push("-transp".into());
            }
            args.extend(["/in.pdf".into(), "/out".into()]);
            let result = try_run_archive_command(
                command,
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &budget,
            )
            .unwrap();
            assert_eq!(result.exit_code, 0, "{command} {x},{y}: {}", result.stderr);
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                INPUT
            );
            assert_eq!(
                read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap(),
                entries
            );
            let png = run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default()))
                .unwrap();
            assert_eq!(u32::from_be_bytes(png[16..20].try_into().unwrap()), 20);
            assert_eq!(u32::from_be_bytes(png[20..24].try_into().unwrap()), 20);
            let channels = if png[25] == 6 {
                4
            } else {
                assert_eq!(png[25], 2);
                3
            };
            let mut compressed = Vec::new();
            let mut at = 8;
            while at < png.len() {
                let len = u32::from_be_bytes(png[at..at + 4].try_into().unwrap()) as usize;
                if &png[at + 4..at + 8] == b"IDAT" {
                    compressed.extend_from_slice(&png[at + 8..at + 8 + len]);
                }
                at += len + 12;
            }
            let raw = inflate_raw(&compressed[2..]).unwrap().0;
            let mut reds = 0;
            for (row, pixels) in raw.chunks_exact(20 * channels + 1).enumerate() {
                assert_eq!(pixels[0], 0);
                for (col, pixel) in pixels[1..].chunks_exact(channels).enumerate() {
                    let (sx, sy) = (x + col as i32, y + row as i32);
                    let outside = sx < 0 || sy < 0;
                    let is_red = !outside && (sx >= 20 || sy >= 10);
                    let expected = if outside && transparent {
                        [0, 0, 0, 0]
                    } else if is_red {
                        [255, 0, 0, 255]
                    } else {
                        [255; 4]
                    };
                    assert_eq!(
                        pixel,
                        &expected[..channels],
                        "{command} alpha={transparent} crop={x},{y} pixel={col},{row}"
                    );
                    reds += usize::from(is_red);
                }
            }
            assert_eq!(reds, red);
        }
    }
}
