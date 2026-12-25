use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn ffprobe_retains_mpeg2_transport_stream_packets() {
    for recording in [
        include_str!("../../mp4-ast/src/fixtures/mpegts-mpeg2.json"),
        include_str!("../../mp4-ast/src/fixtures/mpegts-mpeg2-reordered.json"),
    ] {
        let fixture: serde_json::Value = serde_json::from_str(recording).unwrap();
        let fs = Arc::new(MemoryVfs::new().fuse());
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let bytes =
            mcp_protocol_rust::formats::base64_decode(fixture["input"].as_str().unwrap()).unwrap();
        for single in [false, true] {
            run_fuse_future(write_fuse_file(
                &*fs,
                b"/input.ts",
                if single { &bytes[..1504] } else { &bytes },
                &Default::default(),
            ))
            .unwrap();
            let result = shell
                .exec("ffprobe -v error -f mpegts -show_streams -show_packets -of json /input.ts")
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert!(!result.used_typescript_bridge);
            let actual: serde_json::Value = serde_json::from_str(&result.stdout).unwrap();
            assert_eq!(actual["streams"].as_array().unwrap().len(), 1);
            for (key, value) in fixture["streams"][0].as_object().unwrap() {
                assert_eq!(&actual["streams"][0][key], value, "{key}");
            }
            let packets = actual["packets"].as_array().unwrap();
            assert_eq!(packets.len(), if single { 1 } else { 4 });
            for (packet, expected) in packets.iter().zip(fixture["packets"].as_array().unwrap()) {
                for key in ["pts", "dts", "duration", "size", "pos"] {
                    assert_eq!(packet[key], expected[key], "{key}");
                }
                assert_eq!(
                    packet["flags"].as_str().unwrap().starts_with('K'),
                    expected["flags"] == "K__"
                );
            }
        }
    }
}

#[test]
fn mpeg2_support_keeps_h264_and_aac_transport_streams() {
    for (bytes, codec, count) in [
        (
            include_bytes!(
                "../../safe-bash-command-ffmpeg/src/fixtures/mpegts-subrip-native.ts.bin"
            )
            .as_slice(),
            "h264",
            1,
        ),
        (
            include_bytes!("../../safe-bash-command-ffprobe/src/fixtures/programs.mpegts")
                .as_slice(),
            "aac",
            2,
        ),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/input.ts",
            bytes,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            fs,
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec("ffprobe -v error -f mpegts -show_streams -of json /input.ts")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let actual: serde_json::Value = serde_json::from_str(&result.stdout).unwrap();
        let streams = actual["streams"].as_array().unwrap();
        assert_eq!(streams.len(), count);
        assert!(streams.iter().all(|stream| stream["codec_name"] == codec));
    }
}
