use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use serde_json::{Value, json};
use std::sync::Arc;

fn shell(bytes: &[u8]) -> Shell {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/in.nut",
        bytes,
        &Default::default(),
    ))
    .unwrap();
    Shell::new(
        fs,
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn compressed_nut_streams_and_packets_match_recorded_ffprobe() {
    let fixture: Value =
        serde_json::from_str(include_str!("fixtures/nut-compressed.json")).unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let hex = case["input"].as_str().unwrap();
        let bytes: Vec<u8> = (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
            .collect();
        let mut shell = shell(&bytes);
        let result = shell.exec("ffprobe -v error -f nut -show_entries stream=index,codec_type,codec_name,width,height,time_base:packet=codec_type,stream_index,pts,dts,duration,duration_time,size,pos -of json /in.nut").unwrap();
        assert_eq!(result.exit_code, 0, "{}: {}", case["codec"], result.stderr);
        assert!(!result.used_typescript_bridge);
        let output: Value = serde_json::from_str(&result.stdout).unwrap();
        assert_eq!(output["streams"], case["expected"]["streams"]);
        assert_eq!(output["packets"], case["expected"]["packets"]);

        let result = shell
            .exec("ffprobe -show_streams -of json /in.nut")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let output: Value = serde_json::from_str(&result.stdout).unwrap();
        let stream = &output["streams"][0];
        assert_eq!(stream["codec_name"], case["codec"]);
        assert!(
            stream.get("pix_fmt").is_none(),
            "Do not label compressed bytes as RGB"
        );
        assert!(stream.get("coded_width").is_none());
        assert!(stream.get("has_b_frames").is_none());

        for command in [
            "ffprobe -show_frames -of json /in.nut",
            "ffprobe -show_streams -count_frames -of json /in.nut",
            "ffmpeg -i /in.nut -f rawvideo /out.rgb",
        ] {
            let result = shell.exec(command).unwrap();
            assert_eq!(result.exit_code, 1, "{command}: {}", result.stdout);
            assert!(
                result
                    .stderr
                    .contains("NUT compressed video decoding is not supported"),
                "{}",
                result.stderr
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn nut_rawvideo_and_pcm_controls_still_probe_and_decode() {
    for (bytes, codec, kind, output) in [
        (
            include_bytes!("../../safe-bash-command-ffprobe/src/fixtures/mp4-ast/rgb.nut")
                .as_slice(),
            "rawvideo",
            "video",
            "rawvideo",
        ),
        (
            include_bytes!("../../safe-bash-command-ffprobe/src/fixtures/mp4-ast/tone.nut")
                .as_slice(),
            "pcm_s16le",
            "audio",
            "s16le",
        ),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/in.nut",
            bytes,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec("ffprobe -show_entries stream=codec_name,codec_type -of json /in.nut")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            serde_json::from_str::<Value>(&result.stdout).unwrap()["streams"],
            json!([{"codec_name": codec, "codec_type": kind}])
        );
        let result = shell
            .exec(&format!("ffmpeg -i /in.nut -f {output} /out"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert!(
            !run_fuse_future(read_fuse_file(fs.as_ref(), b"/out", &Default::default()))
                .unwrap()
                .is_empty()
        );
    }
}
