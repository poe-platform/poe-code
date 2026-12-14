use safe_bash_rust::vfs::{
    fuse::FuseFileSystem,
    fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file},
    mount::{FuseMount, MountFuse},
    overlay::OverlayFuse,
};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;
use terminal_png_rust::png;

#[test]
fn extent_rounds_translucent_pixels_to_native_rgba8() {
    // Recorded ImageMagick 7.1.2-32 Q16-HDRI PNG inputs and decoded RGBA8 results.
    let fixtures = [
        (
            include_bytes!("../fixtures/magick-extent-fractional.png").as_slice(),
            [7, 7, 7, 64],
            [193, 193, 193, 255],
        ),
        (
            include_bytes!("../fixtures/magick-extent-control.png").as_slice(),
            [50, 100, 150, 128],
            [152, 177, 202, 255],
        ),
    ];
    let mut failures = Vec::new();
    for profile in ["memory", "mount", "overlay"] {
        for (input, source, expected) in fixtures {
            assert_eq!(png::decode(input, 4096).unwrap().pixels, [source]);
            let lower = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &lower.fuse(),
                b"/input.png",
                input,
                &Default::default(),
            ))
            .unwrap();
            let fs: Arc<dyn FuseFileSystem> = match profile {
                "memory" => Arc::new(lower.fuse()),
                "mount" => Arc::new(
                    MountFuse::new(vec![FuseMount {
                        path: "/".into(),
                        core: Arc::new(lower.fuse()),
                        read_only: false,
                    }])
                    .unwrap(),
                ),
                _ => Arc::new(
                    OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(MemoryVfs::new().fuse()))
                        .unwrap(),
                ),
            };
            let mut shell = Shell::new(
                fs.clone(),
                ShellOptions {
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            for output in ["output.png", "-depth 8 output.png", "PNG32:output.png"] {
                let command = format!("magick input.png -background white -extent 2x2 {output}");
                let label = format!("{profile}, {source:?}: {command}");
                let result = shell.exec(&command).unwrap();
                assert_eq!(result.exit_code, 0, "{label}: {}", result.stderr);
                assert!(result.stderr.is_empty(), "{label}: {}", result.stderr);
                assert!(result.stdout.is_empty(), "{label}");
                assert!(!result.used_typescript_bridge, "{label}");
                let bytes = run_fuse_future(read_fuse_file(
                    fs.as_ref(),
                    b"/output.png",
                    &Default::default(),
                ))
                .unwrap_or_else(|error| panic!("{label}: {error}"));
                let image = png::decode(&bytes, 4096).unwrap();
                assert_eq!((image.width, image.height), (2, 2), "{label}");
                if image.pixels != [expected, [255; 4], [255; 4], [255; 4]] {
                    failures.push(format!(
                        "{label}: {:?}, expected {expected:?} and white padding",
                        image.pixels
                    ));
                }
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        fs.as_ref(),
                        b"/input.png",
                        &Default::default()
                    ))
                    .unwrap(),
                    input,
                    "{label}"
                );
                let cleanup = shell.exec("rm output.png").unwrap();
                assert_eq!(cleanup.exit_code, 0, "{label}: {}", cleanup.stderr);
                assert!(
                    cleanup.stdout.is_empty() && cleanup.stderr.is_empty(),
                    "{label}"
                );
                assert!(
                    run_fuse_future(read_fuse_file(
                        fs.as_ref(),
                        b"/output.png",
                        &Default::default()
                    ))
                    .is_err(),
                    "{label}"
                );
            }
            drop(shell);
            run_fuse_future(fs.destroy()).unwrap();
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
