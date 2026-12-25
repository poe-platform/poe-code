use safe_bash_rust::vfs::{
    fuse_runtime::{run_fuse_future, write_fuse_file},
    stream_string_to_bytes,
};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

// FFmpeg 6.1.1 testsrc2=size=320x240:rate=30:duration=1, 30 YUV420 frames.
// HEVC: libx265 -preset ultrafast -x265-params pools=none:frame-threads=1.
// VP9: libvpx-vp9 -threads 1 -deadline realtime -cpu-used 8.
// Hashes are independently recorded FFmpeg rawvideo output, not generated in tests.
const VIDEOS: [(&[u8], &str); 2] = [
    (
        include_bytes!("fixtures/video-compat/hevc-320x240-30.mp4"),
        "e6e7fe388fbc8d3905933b2d7d8db7d466934801cdb138ace9a0c5a6169abb92",
    ),
    (
        include_bytes!("fixtures/video-compat/vp9-320x240-30.webm"),
        "f7bc40c8ae99e9f99e2487bb851fb67d99aab2e417eeb886039e3e1b29aa79fb",
    ),
];

#[test]
fn video_decoding_uses_memory_instead_of_encoded_input_allowance() {
    for (input, expected) in VIDEOS {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input",
            input,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for (max_input_bytes, max_memory_bytes, error) in [
            (1024 * 1024, 16 * 1024 * 1024, Some("memory budget")),
            (32 * 1024 * 1024, 16 * 1024 * 1024, Some("memory budget")),
            (1024 * 1024, 64 * 1024 * 1024, None),
            (16 * 1024 * 1024, 64 * 1024 * 1024, None),
            (32768, 64 * 1024 * 1024, Some("EFBIG")),
        ] {
            shell.set_limits(ShellLimits {
                max_input_bytes,
                max_memory_bytes,
                ..Default::default()
            });
            let result = shell
                .exec("ffmpeg -v error -i /input -pix_fmt yuv420p -f rawvideo -")
                .unwrap();
            assert!(!result.used_typescript_bridge);
            if let Some(error) = error {
                assert_ne!(result.exit_code, 0);
                assert!(result.stderr.contains(error), "{}", result.stderr);
                assert!(result.stdout.is_empty());
            } else {
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                let bytes = stream_string_to_bytes(&result.stdout);
                assert_eq!(bytes.len(), 3_456_000);
                let digest = safe_bash_checksum_engine::sha256_bytes(&bytes);
                let actual: String = digest.iter().map(|b| format!("{b:02x}")).collect();
                assert_eq!(actual, expected);
            }
        }
    }
}
