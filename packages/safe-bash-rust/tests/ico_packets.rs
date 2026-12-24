use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use serde_json::{Value, json};
use std::sync::Arc;

// Recorded FFprobe WASM 5.1.4 sizes, also verified against FFmpeg icodec.c.
#[test]
fn ico_bmp_packet_sizes_in_native_only_mode() {
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("fixtures/ico-bmp-packets.json")).unwrap();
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
            fs.as_ref(),
            b"/in.ico",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        let sizes = case["sizes"].as_array().unwrap();
        for options in ["", "-f ico", "-select_streams v:0", "-select_streams v:1"] {
            let result = shell.exec(&format!(
                "ffprobe -v error {options} -show_entries packet=stream_index,size -of json /in.ico"
            )).unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert!(!result.used_typescript_bridge);
            let packets: Vec<_> = sizes
                .iter()
                .enumerate()
                .filter(|(i, _)| {
                    !options.starts_with("-select_streams") || options.ends_with(&format!("v:{i}"))
                })
                .map(|(i, size)| json!({"stream_index": i, "size": size.to_string()}))
                .collect();
            assert_eq!(
                serde_json::from_str::<Value>(&result.stdout).unwrap(),
                json!({"packets": packets}),
                "{}: {options}",
                case["name"]
            );
        }
    }
    let token = safe_bash_rust::CancellationToken::new();
    token.cancel();
    assert!(
        shell
            .exec_cancellable("ffprobe /in.ico", Default::default(), token)
            .unwrap_err()
            .contains("cancelled")
    );
    let result = shell.exec_with_options(
        "ffprobe /in.ico",
        safe_bash_rust::ExecOptions {
            timeout_ms: Some(0),
            ..Default::default()
        },
    );
    assert!(result.is_err() || result.unwrap().exit_code != 0);
}
