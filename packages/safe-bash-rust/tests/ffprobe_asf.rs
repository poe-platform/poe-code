use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use serde_json::{Value, json};
use std::sync::Arc;

const GROUPED: &[u8] =
    include_bytes!("../../mp4-ast/src/fixtures/probe-containers/asf-grouped.asf");

fn shell(bytes: &[u8]) -> Shell {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(&*fs, b"/input", bytes, &Default::default())).unwrap();
    Shell::new(
        fs,
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn asf_wmv2_stream_and_grouped_packets_match_recorded_ffprobe() {
    // FFprobe 6.1.1 and 8.0.1 agree on this projection. The fixture SHA-256 is
    // 0acd455d960197e786ef3663907225c533af2998c3abd7aacc30ec94e5654ca6.
    let mut shell = shell(GROUPED);
    for input in ["-f asf /input", "/input", "-f asf pipe:0"] {
        let result = shell.exec(&format!("cat /input | ffprobe -v error {input} -show_entries stream=index,codec_type,codec_name,width,height,time_base:packet=codec_type,stream_index,pts,dts,size,pos -of json")).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let actual: Value = serde_json::from_str(&result.stdout).unwrap();
        assert_eq!(
            json!({"streams":actual["streams"], "packets":actual["packets"]}),
            json!({
                "streams": [{"index":0,"codec_type":"video","codec_name":"wmv2","width":32,"height":32,"time_base":"1/1000"}],
                "packets": [
                    {"codec_type":"video","stream_index":0,"pts":0,"dts":0,"size":"941","pos":"639"},
                    {"codec_type":"video","stream_index":0,"pts":40,"dts":40,"size":"6","pos":"639"},
                    {"codec_type":"video","stream_index":0,"pts":80,"dts":80,"size":"5","pos":"639"},
                    {"codec_type":"video","stream_index":0,"pts":120,"dts":120,"size":"5","pos":"639"}
                ]
            })
        );
    }
}

#[test]
fn asf_fragmented_objects_keep_the_first_transport_packet_position() {
    let input = include_bytes!("../../mp4-ast/src/fixtures/probe-containers/fragmented.asf");
    let references: Value = serde_json::from_str(include_str!(
        "../../mp4-ast/src/fixtures/probe-containers/asf-packet-positions.json"
    ))
    .unwrap();
    let result = shell(input)
        .exec("ffprobe -v error -show_entries packet=stream_index,pts,size,pos -of json /input")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let actual: Value = serde_json::from_str(&result.stdout).unwrap();
    let mut expected = references["fragmented.asf"].clone();
    for packet in expected.as_array_mut().unwrap() {
        packet.as_object_mut().unwrap().remove("data_hash");
    }
    assert_eq!(actual["packets"], expected);
}

#[test]
fn asf_probe_uses_shared_writers_selection_and_counts() {
    let mut shell = shell(GROUPED);
    let result = shell.exec("ffprobe -v error -f asf -show_entries packet=pts,duration,duration_time -of compact /input").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        result.stdout,
        "packet|pts=0|duration=N/A|duration_time=N/A\npacket|pts=40|duration=N/A|duration_time=N/A\npacket|pts=80|duration=N/A|duration_time=N/A\npacket|pts=120|duration=N/A|duration_time=N/A\n"
    );
    let result = shell.exec("ffprobe -v error -f asf -count_packets -select_streams v:0 -show_entries stream=nb_read_packets:packet -of json /input").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let actual: Value = serde_json::from_str(&result.stdout).unwrap();
    assert_eq!(actual["streams"], json!([{"nb_read_packets":"4"}]));
    for packet in actual["packets"].as_array().unwrap() {
        assert!(packet.get("duration").is_none());
        assert!(packet.get("duration_time").is_none());
    }
    let result = shell
        .exec(
            "ffprobe -v error -f asf -select_streams a -show_streams -show_packets -of json /input",
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        serde_json::from_str::<Value>(&result.stdout).unwrap(),
        json!({"streams":[],"packets":[]})
    );
}

#[test]
fn asf_compressed_payload_timestamps_use_the_replication_delta() {
    let mut bytes = GROUPED.to_vec();
    let mut packet = vec![0x82, 0, 0, 0x11, 0x5d, 0, 0];
    packet.extend_from_slice(&[0; 6]); // Send time and duration.
    packet.extend_from_slice(&[0x81, 0x81, 1]); // One payload, keyframe stream 1, object 1.
    packet.extend_from_slice(&3100u32.to_le_bytes());
    packet.extend_from_slice(&[1, 40, 5, 0, 2, 0x11, 0x22, 1, 0x33]);
    let padding = 3200 - packet.len();
    packet[5..7].copy_from_slice(&(padding as u16).to_le_bytes());
    packet.resize(3200, 0);
    bytes[639..3839].copy_from_slice(&packet);
    let result = shell(&bytes)
        .exec("ffprobe -v error -f asf -show_entries packet=pts,size,pos -of json /input")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        serde_json::from_str::<Value>(&result.stdout).unwrap()["packets"],
        json!([
            {"pts":0,"size":"2","pos":"639"}, {"pts":40,"size":"1","pos":"639"}
        ])
    );
}

#[test]
fn asf_rejects_truncated_and_malformed_headers_and_packets_natively() {
    let command = "ffprobe -v error -f asf -show_streams -show_packets -of json /input";
    for end in [0, 16, 23, 29, 133, 389, 522, 588, 589, 638, 639, 1000, 3838] {
        let result = shell(&GROUPED[..end]).exec(command).unwrap();
        assert_eq!(result.exit_code, 1, "truncation {end}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert!(result.stderr.contains("ASF"), "{}", result.stderr);
    }
    // Header size/count, child size, packet size, stream parameters, object size,
    // data count, padding, stream id, replicated data, payload size, fragment offset.
    for (offset, replacement) in [
        (0, vec![0]),
        (16, u64::MAX.to_le_bytes().to_vec()),
        (24, u32::MAX.to_le_bytes().to_vec()),
        (46, 0u64.to_le_bytes().to_vec()),
        (126, 0u32.to_le_bytes().to_vec()),
        (478, vec![0, 0]),
        (483, 0i32.to_le_bytes().to_vec()),
        (487, i32::MIN.to_le_bytes().to_vec()),
        (589 + 40, u64::MAX.to_le_bytes().to_vec()),
        (644, vec![255, 255]),
        (653, vec![0]),
        (659, vec![2]),
        (660, u32::MAX.to_le_bytes().to_vec()),
        (668, vec![255, 255]),
        (655, vec![1]),
    ] {
        let mut bytes = GROUPED.to_vec();
        bytes[offset..offset + replacement.len()].copy_from_slice(&replacement);
        let result = shell(&bytes).exec(command).unwrap();
        assert_eq!(result.exit_code, 1, "mutation {offset}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert!(result.stderr.contains("ASF"), "{}", result.stderr);
    }
}

#[test]
fn asf_probe_respects_shell_budgets_and_cancellation() {
    let command = "ffprobe -v error -f asf -show_streams -show_packets -of json /input";
    let mut shell = shell(GROUPED);
    for limits in [
        ShellLimits {
            max_input_bytes: GROUPED.len() - 1,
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
        ShellLimits {
            max_loop_iterations: 1,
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
}
