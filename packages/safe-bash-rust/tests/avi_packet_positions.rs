use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use serde_json::{Value, json};
use std::sync::Arc;

fn check_packets(bytes: &[u8], expected: &[(u64, u64)]) {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/in.avi",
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
    let command = "ffprobe -v error -show_entries packet=stream_index,pos,size -of json /in.avi";
    let result = shell.exec(command).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let packets: Vec<_> = expected
        .iter()
        .map(|(pos, size)| json!({"stream_index": 0, "pos": pos.to_string(), "size": size.to_string()}))
        .collect();
    let output: Value = serde_json::from_str(&result.stdout).unwrap();
    let video: Vec<_> = output["packets"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|packet| packet["stream_index"] == 0)
        .cloned()
        .collect();
    assert_eq!(video, packets);
    assert_eq!(
        run_fuse_future(read_fuse_file(fs.as_ref(), b"/in.avi", &Default::default())).unwrap(),
        bytes
    );
}

#[test]
fn rawvideo_packets_retain_recorded_file_positions() {
    // Recorded FFprobe 7.0.2 results for the same two fixtures as the TS parser.
    for (compressed, expected) in [
        (
            include_bytes!("../../mp4-ast/src/fixtures/bgr-clock-0.avi.gz").as_slice(),
            [(5686, 768), (6462, 768), (7238, 768)],
        ),
        (
            include_bytes!("../../mp4-ast/src/fixtures/bgr-clock-1.avi.gz").as_slice(),
            [(5686, 1536), (7230, 1536), (8774, 1536)],
        ),
    ] {
        let mut buffer = [0; 16384];
        let (bytes, code) = zlib_rs::decompress_slice(
            &mut buffer,
            compressed,
            zlib_rs::InflateConfig { window_bits: 31 },
        );
        assert_eq!(code, zlib_rs::ReturnCode::Ok);
        check_packets(bytes, &expected);
    }
}

#[test]
fn mpeg4_packets_retain_offsets_across_audio_and_odd_chunk_padding() {
    // FFmpeg 7.0.2 XVID/PCM fixture; positions are the 00dc payload offsets.
    check_packets(
        include_bytes!("../../mp4-ast/src/fixtures/xvid.avi"),
        &[
            (9994, 947),
            (11982, 12),
            (13034, 125),
            (14200, 12),
            (15252, 68),
            (15328, 14),
            (16382, 74),
            (17496, 16),
        ],
    );
}

#[test]
fn avi_probe_preserves_limits_and_cancellation() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let bytes = include_bytes!("fixtures/av.avi");
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/in.avi",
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
    let command = "ffprobe -show_entries packet=pos,size -of json /in.avi";
    for limits in [
        ShellLimits {
            max_input_bytes: bytes.len() - 1,
            ..Default::default()
        },
        ShellLimits {
            max_memory_bytes: 1,
            ..Default::default()
        },
        ShellLimits {
            max_output_bytes: 1,
            ..Default::default()
        },
    ] {
        shell.set_limits(limits);
        let result = shell.exec(command);
        assert!(
            result.is_err() || result.as_ref().unwrap().exit_code != 0,
            "{result:?}"
        );
    }
    shell.set_limits(ShellLimits::default());
    let token = CancellationToken::new();
    token.cancel();
    assert!(
        shell
            .exec_cancellable(command, Default::default(), token)
            .unwrap_err()
            .contains("cancelled")
    );
    let result = shell.exec_with_options(
        command,
        safe_bash_rust::ExecOptions {
            timeout_ms: Some(0),
            ..Default::default()
        },
    );
    assert!(
        result.is_err() || result.as_ref().unwrap().exit_code != 0,
        "{result:?}"
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(fs.as_ref(), b"/in.avi", &Default::default())).unwrap(),
        bytes
    );
}
