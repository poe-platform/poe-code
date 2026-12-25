use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellOptions,
    vfs::{
        fuse_runtime::{run_fuse_future, write_fuse_file},
        stream_string_to_bytes,
    },
};
use std::sync::Arc;

// FFmpeg 6.1.1 and FFmpeg 8.0.1 WASM both return these exact 768 RGB bytes
// for the rawvideo and PPM null-filter commands. No reference process is needed.
fn pixels() -> Vec<u8> {
    (0..16)
        .flat_map(|y| {
            (0..16).flat_map(move |x| (0..3).map(move |c| ((17 * x + 29 * y + 71 * c) % 256) as u8))
        })
        .collect()
}

fn shell() -> Shell {
    let fs = MemoryVfs::new();
    let rgb = pixels();
    let mut ppm = b"P6\n16 16\n255\n".to_vec();
    ppm.extend_from_slice(&rgb);
    for (path, bytes) in [
        (b"/in.rgb".as_slice(), rgb.as_slice()),
        (b"/in.ppm", ppm.as_slice()),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn explicit_rgb24_rawvideo_matches_recorded_pixels() {
    let result = shell().exec("ffmpeg -v error -f rawvideo -pix_fmt rgb24 -video_size 16x16 -i in.rgb -vf null -frames:v 1 -threads 1 -pix_fmt rgb24 -f rawvideo -").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    assert_eq!(stream_string_to_bytes(&result.stdout), pixels());
}

#[test]
fn ppm_null_control_matches_recorded_pixels() {
    let result = shell().exec("ffmpeg -v error -i in.ppm -vf null -frames:v 1 -threads 1 -pix_fmt rgb24 -f rawvideo -").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    assert_eq!(stream_string_to_bytes(&result.stdout), pixels());
}

#[test]
fn rawvideo_frames_filters_and_input_options_are_scoped() {
    let mut shell = shell();
    let rgb = pixels();
    let reversed = rgb
        .as_chunks::<48>()
        .0
        .iter()
        .flat_map(|row| row.as_chunks::<3>().0.iter().rev().flatten().copied())
        .collect::<Vec<_>>();
    let mut frames = rgb.clone();
    frames.extend_from_slice(&reversed);
    run_fuse_future(write_fuse_file(
        shell.fs().as_ref(),
        b"/frames.rgb",
        &frames,
        &Default::default(),
    ))
    .unwrap();
    for (command, expected) in [
        (
            "ffmpeg -f rawvideo -pix_fmt rgb24 -video_size 16x16 -i frames.rgb -pix_fmt rgb24 -f rawvideo -",
            frames,
        ),
        (
            "ffmpeg -f rawvideo -pixel_format rgb24 -s 16x16 -i in.rgb -vf hflip -pix_fmt rgb24 -f rawvideo -",
            reversed,
        ),
        (
            "cat in.rgb | ffmpeg -f rawvideo -pix_fmt rgb24 -video_size 16x16 -i pipe:0 -pix_fmt rgb24 -f rawvideo -",
            rgb.clone(),
        ),
        (
            "ffmpeg -f rawvideo -pix_fmt rgb24 -video_size 16x16 -i in.rgb -i in.ppm -map 1:v -pix_fmt rgb24 -f rawvideo -",
            rgb,
        ),
        (
            "ffmpeg -f rawvideo -pix_fmt rgb24 -video_size 16x16 -i in.rgb -pix_fmt rgba -f rawvideo -",
            pixels()
                .as_chunks::<3>()
                .0
                .iter()
                .flat_map(|p| [p[0], p[1], p[2], 255])
                .collect(),
        ),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            expected,
            "{command}"
        );
    }
}

#[test]
fn invalid_rawvideo_descriptors_and_partial_frames_preserve_output() {
    use safe_bash_rust::vfs::fuse_runtime::read_fuse_file;
    let mut shell = shell();
    for input in [
        "-f rawvideo -pix_fmt rgb24 -i in.rgb",
        "-f rawvideo -pix_fmt rgb24 -video_size 0x16 -i in.rgb",
        "-f rawvideo -pix_fmt rgb24 -video_size 16xbad -i in.rgb",
        "-f rawvideo -pix_fmt rgb24 -video_size 18446744073709551615x16 -i in.rgb",
        "-f rawvideo -pix_fmt rgb24 -video_size 17x16 -i in.rgb",
        "-f rawvideo -pix_fmt rgb24 -video_size 15x16 -i in.rgb",
        "-f rawvideo -pix_fmt bogus -video_size 16x16 -i in.rgb",
        "-f rawvideo -video_size 16x16 -i in.rgb",
        "-f rawvideo -pix_fmt rgb24 -video_size 16x16 -i in.rgb -f rawvideo -i in.rgb",
    ] {
        run_fuse_future(write_fuse_file(
            shell.fs().as_ref(),
            b"/output",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!(
                "ffmpeg -y {input} -pix_fmt rgb24 -f rawvideo output"
            ))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{input}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                shell.fs().as_ref(),
                b"/output",
                &Default::default()
            ))
            .unwrap(),
            b"KEEP",
            "{input}"
        );
    }
}

#[test]
fn rawvideo_budget_and_cancellation_failures_preserve_output() {
    use safe_bash_rust::vfs::fuse_runtime::read_fuse_file;
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command,
    };
    let shell = shell();
    for (input_limit, memory_limit, cancelled, error) in [
        (768, 1024 * 1024, false, "memory budget"),
        (1024 * 1024, 1024, false, "Memory budget"),
        (1024 * 1024, 1024 * 1024, true, "cancelled"),
        (1024 * 1024, 1024 * 1024, false, ""),
    ] {
        run_fuse_future(write_fuse_file(
            shell.fs().as_ref(),
            b"/output",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_input_bytes: input_limit,
                max_memory_bytes: memory_limit,
                ..Default::default()
            },
            None,
        );
        if cancelled {
            budget.cancel_token.cancel();
        }
        let args = "-y -f rawvideo -pix_fmt rgb24 -video_size 16x16 -i in.rgb -pix_fmt rgb24 -f rawvideo output".split_whitespace().map(str::to_owned).collect::<Vec<_>>();
        let result = try_run_archive_command(
            "ffmpeg",
            &args,
            "",
            "/",
            &Default::default(),
            shell.fs().as_ref(),
            &budget,
        )
        .unwrap();
        assert_eq!(
            result.exit_code == 0,
            error.is_empty(),
            "{error}: {result:?}"
        );
        assert!(result.stderr.contains(error), "{error}: {result:?}");
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        let actual = run_fuse_future(read_fuse_file(
            shell.fs().as_ref(),
            b"/output",
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(
            actual,
            if error.is_empty() {
                pixels()
            } else {
                b"KEEP".to_vec()
            }
        );
    }
}
