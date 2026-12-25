use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn ffprobe_preserves_unknown_loas_packet_timestamps() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../mp4-ast/src/fixtures/loas-timestamps.json"
    ))
    .unwrap();
    let fs = Arc::new(MemoryVfs::new().fuse());
    let bytes =
        mcp_protocol_rust::formats::base64_decode(fixture["input"].as_str().unwrap()).unwrap();
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/input.latm",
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
    for input in ["/input.latm", "pipe:0"] {
        for writer in ["json", "compact"] {
            let command = format!(
                "ffprobe -v error -f loas -show_streams -show_packets -of {writer} {input}"
            );
            let command = if input == "pipe:0" {
                format!("cat /input.latm | {command}")
            } else {
                command
            };
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert!(!result.used_typescript_bridge);
            if writer == "json" {
                let actual: serde_json::Value = serde_json::from_str(&result.stdout).unwrap();
                assert_eq!(actual["packets"], fixture["packets"]);
                for (key, value) in fixture["streams"][0].as_object().unwrap() {
                    assert_eq!(&actual["streams"][0][key], value, "{key}");
                }
            } else {
                let packets: Vec<_> = result
                    .stdout
                    .lines()
                    .filter(|line| line.starts_with("packet|"))
                    .collect();
                assert_eq!(packets.len(), 3);
                for packet in packets {
                    for field in [
                        "pts",
                        "pts_time",
                        "dts",
                        "dts_time",
                        "duration",
                        "duration_time",
                    ] {
                        assert!(
                            packet
                                .split('|')
                                .any(|entry| entry == format!("{field}=N/A")),
                            "{packet}"
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn ffprobe_learns_loas_timing_after_the_first_demux_read() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../mp4-ast/src/fixtures/loas-timestamps.json"
    ))
    .unwrap();
    let input =
        mcp_protocol_rust::formats::base64_decode(fixture["input"].as_str().unwrap()).unwrap();
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // FFprobe 6.1.1: 1016 bytes leave timing unknown; 1026 bytes establish it.
    for repeats in [44, 45] {
        let mut bytes = input.clone();
        for _ in 0..repeats {
            bytes.extend_from_slice(&input[input.len() - 10..]);
        }
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/input.latm",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("ffprobe -v error -f loas -show_packets -of json /input.latm")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let actual: serde_json::Value = serde_json::from_str(&result.stdout).unwrap();
        let packets = actual["packets"].as_array().unwrap();
        assert_eq!(packets.len(), 3 + repeats);
        for (index, packet) in packets.iter().enumerate() {
            let pts = if repeats == 45 {
                serde_json::json!(index * 655360)
            } else {
                serde_json::Value::Null
            };
            assert_eq!(packet["pts"], pts);
            assert_eq!(packet["dts"], pts);
            assert_eq!(
                packet["duration"],
                if repeats == 45 {
                    serde_json::json!(655360)
                } else {
                    serde_json::Value::Null
                }
            );
        }
    }
}
