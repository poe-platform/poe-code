use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use serde_json::{Value, json};
use std::sync::Arc;

// Packet clocks recorded with FFprobe WASM 5.1.4; the 1/90000 stream time base
// also agrees with original FFprobe 6.1.1 and WASM 8.0.1.
#[test]
fn ico_packets_have_no_clock_in_native_only_mode() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("fixtures/ico-clock.json")).unwrap();
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for case in cases {
        let bytes: Vec<_> = case["inputHex"]
            .as_str()
            .unwrap()
            .as_bytes()
            .as_chunks::<2>().0.iter()
            .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
            .collect();
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/in.ico",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        for format in ["", "-f ico"] {
            for selection in ["", "-select_streams v:0", "-select_streams v:1"] {
                let expected: Vec<_> = case["packets"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|p| {
                        selection.is_empty()
                            || selection.ends_with(&format!("v:{}", p["stream_index"]))
                    })
                    .cloned()
                    .collect();
                for frames in ["", "-show_frames"] {
                    let command = format!(
                        "ffprobe -v error {format} {selection} {frames} -show_entries packet=stream_index,pts,pts_time,dts,dts_time,duration,duration_time -of json /in.ico"
                    );
                    let result = shell.exec(&command).unwrap();
                    assert_eq!(result.exit_code, 0, "{}: {}", case["name"], result.stderr);
                    assert!(!result.used_typescript_bridge);
                    let mut output: Value = serde_json::from_str(&result.stdout).unwrap();
                    let packets = if frames.is_empty() {
                        output["packets"].clone()
                    } else {
                        let packets: Vec<_> = output["packets_and_frames"]
                            .as_array_mut()
                            .unwrap()
                            .iter_mut()
                            .filter(|row| row["type"] == "packet")
                            .map(|row| {
                                row.as_object_mut().unwrap().remove("type");
                                row.clone()
                            })
                            .collect();
                        json!(packets)
                    };
                    assert_eq!(packets, json!(expected), "{}: {command}", case["name"]);
                }
                let result = shell.exec(&format!(
                    "ffprobe -v error {format} {selection} -show_entries stream=index,time_base -of json /in.ico"
                )).unwrap();
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                assert!(!result.used_typescript_bridge);
                let output: Value = serde_json::from_str(&result.stdout).unwrap();
                let streams: Vec<_> = expected
                    .iter()
                    .map(|p| {
                        json!({
                            "index": p["stream_index"], "time_base": "1/90000"
                        })
                    })
                    .collect();
                assert_eq!(
                    output["streams"],
                    json!(streams),
                    "{}: {format} {selection}",
                    case["name"]
                );
            }
        }
    }
}

#[test]
fn ico_probing_keeps_pixel_stream_and_execution_limits() {
    let fixture: Value = serde_json::from_str(include_str!("fixtures/ico-clock.json")).unwrap();
    let input: Vec<_> = fixture[0]["inputHex"]
        .as_str()
        .unwrap()
        .as_bytes()
        .as_chunks::<2>().0.iter()
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect();
    let mut huge = input.clone();
    huge[6..8].copy_from_slice(&[128, 128]);
    let mut many = input.clone();
    many[4..6].copy_from_slice(&33u16.to_le_bytes());
    many.resize(6 + 33 * 16, 0);
    for (bytes, message) in [
        (huge, "image exceeds memory budget"),
        (many, "input stream count exceeds limit"),
    ] {
        let fs = MemoryVfs::new().fuse();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/in.ico",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.set_limits(ShellLimits {
            max_input_bytes: 1024,
            ..Default::default()
        });
        let command = "ffprobe -show_packets -of json /in.ico";
        let result = shell.exec(command).unwrap();
        assert_ne!(result.exit_code, 0);
        assert!(!result.used_typescript_bridge);
        assert!(result.stderr.contains(message), "{}", result.stderr);
        let token = CancellationToken::new();
        token.cancel();
        assert!(
            shell
                .exec_cancellable(command, Default::default(), token)
                .unwrap_err()
                .contains("cancelled")
        );
    }
}
