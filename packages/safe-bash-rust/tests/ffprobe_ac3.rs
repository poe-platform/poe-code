use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn ffprobe_ac3_preserves_unknown_single_frame_packet_timing() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("../../mp4-ast/src/fixtures/ac3-packet-timing.json"))
            .unwrap();
    let input = include_bytes!("../../mp4-ast/src/fixtures/packet-copy.ac3");
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for case in fixture["cases"].as_array().unwrap() {
        let frames = case["frames"].as_u64().unwrap() as usize;
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/input.ac3",
            &input[..frames * 384],
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("ffprobe -v error -f ac3 -show_entries stream=codec_name,sample_rate,channels,time_base:packet -of json /input.ac3").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let actual: serde_json::Value = serde_json::from_str(&result.stdout).unwrap();
        assert_eq!(actual["streams"], case["streams"], "{frames} frames");
        let mut packets = case["packets"].clone();
        for packet in packets.as_array_mut().unwrap() {
            packet.as_object_mut().unwrap().remove("data_hash");
        }
        assert_eq!(actual["packets"], packets, "{frames} frames");
        if frames == 1 {
            let result = shell.exec("ffprobe -v error -f ac3 -show_entries packet=pts,pts_time,dts,dts_time,duration,duration_time -of default /input.ac3").unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(result.stdout, "[PACKET]\npts=N/A\npts_time=N/A\ndts=N/A\ndts_time=N/A\nduration=N/A\nduration_time=N/A\n[/PACKET]\n");
        }
    }
}
