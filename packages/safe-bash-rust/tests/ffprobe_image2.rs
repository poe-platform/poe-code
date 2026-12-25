use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use serde_json::{Value, json};
use std::sync::Arc;

#[test]
fn forced_image2_omits_packet_positions_and_preserves_timing_and_size() {
    // Reuse the recorded PNG input from the FFprobe image position regressions.
    let fixtures: Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-ffprobe/src/fixtures/image-frame-position.json"
    ))
    .unwrap();
    let hex = fixtures[0]["inputHex"].as_str().unwrap();
    let bytes: Vec<u8> = (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
        .collect();
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/input.png",
        &bytes,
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

    // Forced image2 has an unknown position; automatic PNG and image2pipe
    // retain byte offsets. FFprobe 6.1.1 and 8.0.1 agree on this distinction.
    for format in ["-f image2", "", "-f image2pipe"] {
        let result = shell.exec(&format!("ffprobe -v error {format} -show_entries stream=index,codec_type,codec_name,width,height,time_base:packet=codec_type,stream_index,pts,dts,duration,duration_time,size,pos -of json /input.png")).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        let actual: Value = serde_json::from_str(&result.stdout).unwrap();
        let mut packet = json!({
            "codec_type":"video", "stream_index":0, "pts":0, "dts":0,
            "duration":1, "duration_time":"0.040000", "size":"72"
        });
        if format != "-f image2" {
            packet["pos"] = json!("0");
        }
        assert_eq!(actual["packets"], json!([packet]), "{format}");
        assert_eq!(
            actual["streams"],
            json!([{"index":0,"codec_type":"video","codec_name":"png","width":2,"height":1,"time_base":"1/25"}]),
            "{format}"
        );
    }
}
