use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, ExecutionBudget, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

const SOURCE: &[u8] = include_bytes!("fixtures/vips-rgb.png");

#[test]
fn vips_inverts_a_single_rgb_pixel_and_can_replace_the_input() {
    let mut header = SOURCE[..33].to_vec();
    header[16..20].copy_from_slice(&1u32.to_be_bytes());
    header[20..24].copy_from_slice(&1u32.to_be_bytes());
    let crc = terminal_png_rust::png::crc32(&header[12..29]);
    header[29..33].copy_from_slice(&crc.to_be_bytes());
    let input = terminal_png_rust::png::finish_png(
        header,
        terminal_png_rust::png::deflate(&[0, 0, 127, 255]),
    );
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/pixel.png",
        &input,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("vips invert pixel.png pixel.png").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let output = run_fuse_future(read_fuse_file(&*fs, b"/pixel.png", &Default::default())).unwrap();
    assert_eq!(
        terminal_png_rust::png::decode(&output, 1024)
            .unwrap()
            .pixels,
        [[255, 128, 0, 255]]
    );
}

#[test]
fn vips_inverts_recorded_rgb_png_through_caller_filesystem() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/input.png",
        SOURCE,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("command -v vips && which vips && vips invert input.png 'output image.png'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(!result.used_typescript_bridge);
    assert!(result.stderr.is_empty());
    let output = run_fuse_future(read_fuse_file(
        &*fs,
        b"/output image.png",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(&output[24..26], &[8, 2]);
    let decoded = terminal_png_rust::png::decode(&output, 1 << 20).unwrap();
    assert_eq!((decoded.width, decoded.height), (256, 256));
    for (i, pixel) in decoded.pixels.iter().enumerate() {
        let (x, y) = (i % 256, i / 256);
        assert_eq!(
            *pixel,
            [255 - x as u8, 255 - y as u8, 255 - (x * 7) as u8, 255]
        );
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(&*fs, b"/input.png", &Default::default())).unwrap(),
        SOURCE
    );
}

#[test]
fn vips_rejects_bad_input_and_unsupported_profiles_without_replacing_output() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let rgba = terminal_png_rust::png::encode(1, 1, &[1, 2, 3, 4]).unwrap();
    let mut corrupt = SOURCE.to_vec();
    corrupt[45] ^= 1;
    for (input, command) in [
        (SOURCE, "vips resize input.png output.png"),
        (SOURCE, "vips invert input.png"),
        (SOURCE, "vips invert input.png output.png --unknown"),
        (SOURCE, "vips invert missing.png output.png"),
        (SOURCE, "vips invert input.png output.jpg"),
        (SOURCE, "vips invert input.png 'output.png[compression=1]'"),
        (b"not PNG".as_slice(), "vips invert input.png output.png"),
        (
            &SOURCE[..SOURCE.len() - 8],
            "vips invert input.png output.png",
        ),
        (&corrupt, "vips invert input.png output.png"),
        (&rgba, "vips invert input.png output.png"),
        (
            include_bytes!("fixtures/png16-rgb-full.png").as_slice(),
            "vips invert input.png output.png",
        ),
    ] {
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/input.png",
            input,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/output.png",
            b"keep me",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 1, "{command}: {result:?}");
        assert!(result.stderr.starts_with("vips:"), "{result:?}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/output.png", &Default::default())).unwrap(),
            b"keep me"
        );
    }
}

#[test]
fn vips_resource_limits_and_cancellation_preserve_output() {
    for (cancelled, limits) in [
        (
            false,
            ShellLimits {
                max_input_bytes: SOURCE.len() - 1,
                ..Default::default()
            },
        ),
        (
            false,
            ShellLimits {
                max_memory_bytes: 65536,
                ..Default::default()
            },
        ),
        (
            false,
            ShellLimits {
                max_output_bytes: 128,
                ..Default::default()
            },
        ),
        (
            false,
            ShellLimits {
                max_loop_iterations: 2,
                ..Default::default()
            },
        ),
        (true, ShellLimits::default()),
    ] {
        let fs = MemoryVfs::new().fuse();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/input.png",
            SOURCE,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/output.png",
            b"keep me",
            &Default::default(),
        ))
        .unwrap();
        let budget = ExecutionBudget::new(limits, None);
        if cancelled {
            budget.cancel_token.cancel();
        }
        let result = safe_bash_rust::commands::archive::try_run_archive_command(
            "vips",
            &["invert", "input.png", "output.png"].map(str::to_owned),
            "",
            "/",
            &Default::default(),
            &fs,
            &budget,
        )
        .expect("vips must be registered");
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/output.png", &Default::default())).unwrap(),
            b"keep me"
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
