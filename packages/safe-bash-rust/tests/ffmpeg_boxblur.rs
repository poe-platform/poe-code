use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn pixels() -> Vec<u8> {
    (0..16)
        .flat_map(|y| {
            (0..16).flat_map(move |x| (0..3).map(move |c| ((17 * x + 29 * y + 71 * c) % 256) as u8))
        })
        .collect()
}

fn shell() -> Shell {
    let fs = MemoryVfs::new();
    let mut ppm = b"P6\n16 16\n255\n".to_vec();
    ppm.extend(pixels());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.ppm",
        &ppm,
        &Default::default(),
    ))
    .unwrap();
    Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn boxblur_matches_recorded_ffmpeg_rgb_pixels() {
    // Exact RGB24 output recorded independently from FFmpeg 6.1.1 and 8.0.1
    // for the PPM fixture above; both references agree byte for byte.
    let expected: &[u8] = &[
        16, 87, 158, 27, 98, 169, 44, 115, 186, 61, 132, 203, 78, 149, 191, 95, 166, 180, 112, 183,
        112, 129, 200, 71, 146, 217, 32, 163, 205, 49, 180, 137, 66, 197, 68, 83, 214, 29, 100,
        202, 46, 117, 191, 63, 134, 173, 74, 145, 35, 106, 177, 46, 117, 188, 63, 134, 205, 80,
        151, 194, 97, 168, 154, 114, 185, 114, 131, 202, 74, 148, 191, 62, 165, 179, 51, 182, 139,
        68, 199, 99, 85, 188, 59, 102, 176, 48, 119, 136, 65, 136, 125, 82, 153, 107, 93, 164, 64,
        135, 206, 75, 146, 189, 92, 163, 177, 109, 180, 137, 126, 197, 97, 143, 186, 57, 160, 174,
        46, 177, 134, 63, 194, 123, 80, 183, 83, 97, 171, 71, 114, 131, 60, 131, 120, 77, 148, 80,
        94, 165, 68, 111, 182, 51, 122, 193, 93, 164, 150, 104, 175, 132, 121, 192, 121, 138, 209,
        81, 155, 198, 69, 172, 158, 58, 189, 118, 75, 206, 78, 92, 195, 66, 109, 155, 55, 126, 115,
        72, 143, 75, 89, 160, 63, 106, 177, 52, 123, 194, 69, 140, 183, 80, 151, 165, 122, 193, 93,
        133, 204, 76, 150, 193, 64, 167, 181, 53, 184, 141, 70, 201, 101, 87, 190, 61, 104, 178,
        50, 121, 138, 67, 138, 98, 84, 155, 58, 101, 172, 47, 118, 189, 64, 135, 206, 81, 152, 195,
        98, 169, 155, 109, 180, 109, 151, 193, 37, 162, 176, 48, 179, 136, 65, 196, 125, 82, 185,
        85, 99, 173, 73, 116, 133, 62, 133, 122, 79, 150, 82, 96, 167, 70, 113, 184, 59, 130, 201,
        76, 147, 190, 93, 164, 178, 110, 181, 138, 127, 198, 98, 138, 209, 53, 180, 137, 66, 191,
        120, 77, 208, 80, 94, 197, 68, 111, 157, 57, 128, 117, 74, 145, 77, 91, 162, 65, 108, 179,
        54, 125, 196, 71, 142, 185, 88, 159, 173, 105, 176, 133, 122, 193, 122, 139, 182, 82, 156,
        170, 70, 167, 153, 53, 209, 81, 95, 192, 63, 106, 180, 52, 123, 140, 69, 140, 100, 86, 157,
        60, 103, 174, 49, 120, 191, 66, 137, 208, 83, 154, 197, 100, 171, 157, 117, 188, 117, 134,
        205, 77, 151, 194, 65, 168, 154, 54, 185, 114, 71, 196, 96, 82, 153, 53, 124, 135, 64, 135,
        124, 81, 152, 84, 98, 169, 72, 115, 186, 61, 132, 203, 78, 149, 192, 95, 166, 180, 112,
        183, 140, 129, 200, 100, 146, 189, 60, 163, 177, 49, 180, 137, 66, 197, 97, 83, 186, 57,
        100, 168, 40, 111, 96, 82, 153, 79, 93, 164, 67, 110, 181, 56, 127, 198, 73, 144, 187, 90,
        161, 175, 107, 178, 135, 124, 195, 124, 141, 184, 84, 158, 172, 72, 175, 132, 61, 192, 121,
        78, 209, 81, 95, 198, 69, 112, 158, 58, 129, 112, 69, 140, 40, 111, 182, 51, 122, 193, 68,
        139, 182, 85, 156, 170, 102, 173, 130, 119, 190, 119, 136, 207, 79, 153, 196, 67, 170, 156,
        56, 187, 116, 73, 204, 76, 90, 193, 64, 107, 181, 53, 124, 141, 70, 141, 101, 87, 158, 56,
        98, 169, 69, 140, 211, 80, 151, 194, 97, 168, 154, 114, 185, 114, 131, 202, 74, 148, 191,
        62, 165, 179, 51, 182, 139, 68, 199, 99, 85, 188, 59, 102, 176, 48, 119, 136, 65, 136, 125,
        82, 153, 85, 99, 170, 73, 116, 187, 56, 127, 198, 98, 169, 155, 109, 180, 137, 126, 197,
        97, 143, 186, 57, 160, 174, 46, 177, 134, 63, 194, 123, 80, 183, 83, 97, 171, 71, 114, 131,
        60, 131, 120, 77, 148, 80, 94, 165, 68, 111, 182, 57, 128, 199, 74, 145, 188, 85, 156, 170,
        127, 198, 98, 138, 209, 81, 155, 198, 69, 172, 158, 58, 189, 118, 75, 206, 78, 92, 195, 66,
        109, 155, 55, 126, 115, 72, 143, 75, 89, 160, 63, 106, 177, 52, 123, 194, 69, 140, 183, 86,
        157, 171, 103, 174, 131, 114, 185, 114, 156, 198, 42, 167, 181, 53, 184, 141, 70, 201, 101,
        87, 190, 61, 104, 178, 50, 121, 138, 67, 138, 98, 84, 155, 58, 101, 172, 47, 118, 189, 64,
        135, 206, 81, 152, 195, 98, 169, 155, 115, 186, 115, 132, 203, 75, 143, 214, 58, 175, 189,
        61, 186, 143, 72, 203, 75, 89, 220, 64, 106, 181, 52, 123, 140, 69, 140, 72, 86, 157, 61,
        103, 174, 49, 120, 191, 66, 137, 208, 83, 154, 225, 100, 171, 186, 117, 188, 117, 134, 205,
        49, 151, 222, 37, 162, 233, 48,
    ];
    let mut shell = shell();
    for filter in [
        "boxblur=1:1",
        "boxblur=lr=1:lp=1",
        "boxblur=luma_power=1:luma_radius=1",
    ] {
        let result = shell.exec(&format!("ffmpeg -v error -i in.ppm -vf {filter} -frames:v 1 -threads 1 -pix_fmt rgb24 -f rawvideo -")).unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert_eq!(stream_string_to_bytes(&result.stdout), expected, "{filter}");
    }
}

#[test]
fn null_and_disabled_boxblur_preserve_pixels() {
    let mut shell = shell();
    for filter in ["null", "boxblur=0:2", "boxblur=2:0"] {
        let result = shell
            .exec(&format!(
                "ffmpeg -v error -i in.ppm -vf {filter} -frames:v 1 -pix_fmt rgb24 -f rawvideo -"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert_eq!(stream_string_to_bytes(&result.stdout), pixels(), "{filter}");
    }
}

#[test]
fn repeated_passes_defaults_and_rgb_plane_options_match_ffmpeg() {
    let mut shell = shell();
    // Recorded FFmpeg 6.1.1 RGB24 hashes for the same PPM fixture.
    for (filter, expected) in [
        (
            "boxblur=2:1",
            "f95b22b782f5ced58d42d834fc37a403f33e4f6d367291fea601e7dbd1794473",
        ),
        (
            "boxblur=2:2",
            "c734cf0bcfb36cd84006ebb9447b8c9a722dfc86eefb0f2ffc8dad5d784a0a7e",
        ),
        (
            "boxblur",
            "c734cf0bcfb36cd84006ebb9447b8c9a722dfc86eefb0f2ffc8dad5d784a0a7e",
        ),
        (
            "boxblur=lr=2:lp=1:cr=0",
            "abdee0331044f6e77e51587a125dd59357e641dc6de707c6aed5b5303f684b2a",
        ),
        (
            "boxblur=lr=0:cr=2:cp=1",
            "bc618586e57b17fd61ea8742e822b4a156cea7daaeb6c6367d5cb3bb202791e3",
        ),
    ] {
        let result = shell.exec(&format!("ffmpeg -y -v error -i in.ppm -vf {filter} -frames:v 1 -pix_fmt rgb24 -f rawvideo out && sha256sum out")).unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            result.stdout.split_whitespace().next(),
            Some(expected),
            "{filter}"
        );
    }
}

#[test]
fn invalid_options_work_memory_and_cancellation_preserve_output() {
    use safe_bash_rust::vfs::fuse_runtime::read_fuse_file;
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command,
    };
    let shell = shell();
    for (filter, limit, cancelled, error) in [
        ("boxblur=-1:1", 1 << 20, false, "boxblur"),
        ("boxblur=9:1", 1 << 20, false, "boxblur"),
        ("boxblur=1:-1", 1 << 20, false, "boxblur"),
        ("boxblur=unknown=1", 1 << 20, false, "boxblur"),
        ("boxblur=1:1:1:1:1:1:1", 1 << 20, false, "boxblur"),
        ("boxblur=1:2147483647", 1 << 20, false, "work limit"),
        ("boxblur=1:1", 1040, false, "memory budget"),
        ("boxblur=1:1", 1 << 20, true, "cancelled"),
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
                max_input_bytes: limit,
                ..Default::default()
            },
            None,
        );
        if cancelled {
            budget.cancel_token.cancel();
        }
        let args =
            format!("-y -i in.ppm -vf {filter} -frames:v 1 -pix_fmt rgb24 -f rawvideo output")
                .split_whitespace()
                .map(str::to_owned)
                .collect::<Vec<_>>();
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
        assert_ne!(result.exit_code, 0, "{filter}");
        assert!(result.stderr.contains(error), "{filter}: {}", result.stderr);
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                shell.fs().as_ref(),
                b"/output",
                &Default::default()
            ))
            .unwrap(),
            b"KEEP",
            "{filter}"
        );
    }
}

#[test]
fn grayscale_repeated_blur_matches_recorded_ffmpeg() {
    let mut shell = shell();
    let mut data = b"P5\n32 32\n255\n".to_vec();
    data.extend((0..1024).map(|i| if i == 0 || i == 528 { 245 } else { 20 }));
    run_fuse_future(write_fuse_file(
        shell.fs().as_ref(),
        b"/in.pgm",
        &data,
        &Default::default(),
    ))
    .unwrap();
    // Recorded native FFmpeg grayscale impulse cases, shared with the command's
    // grayscale regressions. Horizontal repetitions must precede vertical ones.
    for (options, expected) in [
        (
            "2:1",
            "6e7baa36610343e8562d889cfcdeb26a012781c3d19111e40eb343216bd4a9d3",
        ),
        (
            "2:2",
            "ac3e5a47f62fc77e7c324aecae79639d6b00d41d41752ad567512b0434a9cc4d",
        ),
    ] {
        let result = shell.exec(&format!("ffmpeg -y -v error -i in.pgm -vf boxblur={options} -frames:v 1 -pix_fmt gray -f rawvideo out && sha256sum out")).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.stdout.split_whitespace().next(), Some(expected));
    }
}
