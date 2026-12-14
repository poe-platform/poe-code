use safe_bash_rust::vfs::{
    fuse::FuseFileSystem,
    fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file},
    mount::{FuseMount, MountFuse},
    overlay::OverlayFuse,
};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn magick_png_stdin_preserves_pixels_and_retained_descriptors() {
    // Recorded PNG inputs and independently decoded ImageMagick 7.1.2-32 RGBA output.
    let fixtures: &[(usize, usize, &[u8], &[u8])] = &[
        (
            5,
            4,
            include_bytes!("../fixtures/magick-stdin-rgba.png"),
            include_bytes!("../fixtures/magick-stdin-rgba.rgba"),
        ),
        (
            3,
            2,
            include_bytes!("../fixtures/magick-stdin-gray.png"),
            include_bytes!("../fixtures/magick-stdin-gray.rgba"),
        ),
    ];
    let mut failures = Vec::new();
    for profile in ["memory", "mount", "overlay"] {
        for &(width, height, source, expected) in fixtures {
            let lower = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &lower.fuse(),
                b"/input.png",
                source,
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
            for repeat in 0..2 {
                for command in [
                    "magick input.png output.png",
                    "magick png:input.png output.png",
                    "magick - output.png < input.png",
                    "magick png:- output.png < input.png",
                    "cat input.png | magick - output.png",
                    "cat input.png | magick png:- output.png",
                    "exec 3< input.png; magick - output.png <&3; exec 3<&-",
                    "exec 3< input.png; magick png:- output.png <&3; exec 3<&-",
                    "magick 'png:-[0]' output.png < input.png",
                    "magick - -write copy.png output.png < input.png",
                    "convert png:- output.png < input.png",
                ] {
                    let result = shell.exec(command).unwrap();
                    let label = format!("{profile} {width}x{height} repeat {repeat}: {command}");
                    if result.exit_code != 0
                        || !result.stderr.is_empty()
                        || !result.stdout.is_empty()
                        || result.used_typescript_bridge
                    {
                        failures.push(format!("{label}: {result:?}"));
                    } else {
                        match run_fuse_future(read_fuse_file(
                            fs.as_ref(),
                            b"/output.png",
                            &Default::default(),
                        ))
                        .and_then(|bytes| {
                            terminal_png_rust::png::decode(&bytes, 4096).map_err(str::to_owned)
                        }) {
                            Ok(image)
                                if image.width == width
                                    && image.height == height
                                    && image.pixels.as_flattened() == expected => {}
                            output => {
                                failures.push(format!("{label}: invalid pixels or PNG: {output:?}"))
                            }
                        }
                    }
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            fs.as_ref(),
                            b"/input.png",
                            &Default::default()
                        ))
                        .unwrap(),
                        source
                    );
                    assert_eq!(
                        shell.exec("rm -f output.png copy.png").unwrap().exit_code,
                        0
                    );
                }
            }
            // Replacing the name must not replace the already-open image stream.
            let result = shell.exec("exec 3< input.png; mv input.png retained.png; printf bad > input.png; magick png:- output.png <&3; status=$?; exec 3<&-; exit $status").unwrap();
            assert_eq!(result.exit_code, 0, "{profile}: {}", result.stderr);
            assert!(result.stderr.is_empty(), "{profile}: {}", result.stderr);
            let bytes = run_fuse_future(read_fuse_file(
                fs.as_ref(),
                b"/output.png",
                &Default::default(),
            ))
            .unwrap();
            let image = terminal_png_rust::png::decode(&bytes, 4096).unwrap();
            assert_eq!(
                image.pixels.as_flattened(),
                expected,
                "{profile}: retained descriptor"
            );
            drop(shell);
            run_fuse_future(fs.destroy()).unwrap();
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn magick_bad_input_never_publishes_placeholder_output() {
    let (mut shell, memory) = Shell::with_memory_fs();
    let fs = memory.fuse();
    let png = include_bytes!("../fixtures/magick-stdin-rgba.png");
    for input in [&b""[..], &b"not an image"[..], &png[..40]] {
        run_fuse_future(write_fuse_file(
            &fs,
            b"/input.png",
            input,
            &Default::default(),
        ))
        .unwrap();
        for operand in [
            "-",
            "png:-",
            "input.png",
            "png:input.png",
            "missing.png",
            "png:missing.png",
        ] {
            for operator in ["", "-write copy.png"] {
                run_fuse_future(write_fuse_file(
                    &fs,
                    b"/output.png",
                    b"keep",
                    &Default::default(),
                ))
                .unwrap();
                let command = format!("magick {operand} {operator} output.png < input.png");
                let result = shell.exec(&command).unwrap();
                assert_ne!(result.exit_code, 0, "{command}: {result:?}");
                assert!(!result.stderr.is_empty(), "{command}");
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs, b"/output.png", &Default::default()))
                        .unwrap(),
                    b"keep",
                    "{command}"
                );
                assert!(
                    run_fuse_future(read_fuse_file(&fs, b"/copy.png", &Default::default()))
                        .is_err(),
                    "{command}"
                );
            }
        }
    }
}
