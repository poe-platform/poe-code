use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn fixture(samples: &[i16]) -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    let bytes: Vec<_> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.raw",
        &bytes,
        &Default::default(),
    ))
    .unwrap();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            cwd: Some("/".into()),
            ..Default::default()
        },
    );
    (shell, fs)
}

#[test]
fn millisecond_delay_retains_every_input_sample_on_stdout() {
    let samples: Vec<i16> = (0..128).map(|i| (i * 509 - 32768) as i16).collect();
    let (mut shell, _) = fixture(&samples);
    let result = shell
        .exec("ffmpeg -v error -f s16le -ar 8000 -ac 1 -i in.raw -af adelay=1:all=1 -f s16le -")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(!result.used_typescript_bridge);
    // The recorded native/WASM result is eight silent samples followed by all
    // 128 input samples: 136 samples, 272 bytes, starting at timestamp zero.
    let expected: Vec<u8> = [
        vec![0; 16],
        samples.iter().flat_map(|s| s.to_le_bytes()).collect(),
    ]
    .concat();
    assert_eq!(
        safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
        expected
    );
}

#[test]
fn delay_units_channels_and_filter_order() {
    for (channels, filter, expected) in [
        (1, "adelay=0", vec![1000, -2000, 3000, -4000]),
        (1, "adelay=0.25", vec![0, 0, 1000, -2000, 3000, -4000]),
        (1, "adelay=0.00025s", vec![0, 0, 1000, -2000, 3000, -4000]),
        (2, "adelay=1S", vec![0, -2000, 1000, -4000, 3000, 0]),
        (2, "adelay=1S:all=1", vec![0, 0, 1000, -2000, 3000, -4000]),
        (
            2,
            "adelay=delays=1S|2S",
            vec![0, 0, 1000, 0, 3000, -2000, 0, -4000],
        ),
        (
            1,
            "adelay=2S,areverse",
            vec![-4000, 3000, -2000, 1000, 0, 0],
        ),
        (
            1,
            "areverse,adelay=2S",
            vec![0, 0, -4000, 3000, -2000, 1000],
        ),
        (
            1,
            "adelay=1S,volume=0.5,adelay=1S",
            vec![0, 0, 500, -1000, 1500, -2000],
        ),
    ] {
        let (mut shell, fs) = fixture(&[1000, -2000, 3000, -4000]);
        let result = shell.exec(&format!("ffmpeg -v error -f s16le -ar 8000 -ac {channels} -i in.raw -af '{filter}' -f s16le out.raw")).unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {result:?}");
        assert!(!result.used_typescript_bridge);
        let bytes =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.raw", &Default::default())).unwrap();
        assert_eq!(
            bytes,
            expected
                .iter()
                .flat_map(|s: &i16| s.to_le_bytes())
                .collect::<Vec<_>>(),
            "{filter}"
        );
    }
}

#[test]
fn output_seek_and_duration_use_the_delayed_timeline() {
    for (options, expected) in [
        ("-t 0.001", vec![0; 8]),
        (
            "-ss 0.0005 -t 0.001",
            vec![0, 0, 0, 0, 1000, -2000, 3000, -4000],
        ),
        ("-ss 0.001", vec![1000, -2000, 3000, -4000]),
    ] {
        let (mut shell, fs) = fixture(&[1000, -2000, 3000, -4000]);
        let result = shell.exec(&format!("ffmpeg -v error -f s16le -ar 8000 -ac 1 -i in.raw -af adelay=1:all=1 {options} -f s16le out.raw")).unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {result:?}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.raw", &Default::default())).unwrap(),
            expected
                .iter()
                .flat_map(|s: &i16| s.to_le_bytes())
                .collect::<Vec<_>>()
        );
    }
}

#[test]
fn delayed_wav_duration_includes_silence() {
    let (mut shell, _) = fixture(&[1000; 128]);
    let result = shell.exec("ffmpeg -v error -f s16le -ar 8000 -ac 1 -i in.raw -af adelay=1:all=1 out.wav && ffprobe -v error -show_entries stream=duration_ts -of default=nw=1:nk=1 out.wav").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.stdout, "136\n");
}

#[test]
fn delay_preserves_pcm_precision_and_encodes_unsigned_silence() {
    for (format, input, silence) in [
        ("u8", vec![0, 128, 255], vec![128]),
        (
            "f64le",
            [0.123456789012345f64, -0.9999999999999]
                .into_iter()
                .flat_map(f64::to_le_bytes)
                .collect(),
            vec![0; 8],
        ),
        ("s16le", Vec::new(), Vec::new()),
    ] {
        let (mut shell, fs) = fixture(&[]);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.raw",
            &input,
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!(
                "ffmpeg -v error -f {format} -ar 8000 -ac 1 -i in.raw -af adelay=1S -f {format} -"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{format}: {result:?}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
            [silence, input].concat()
        );
    }
}

#[test]
fn invalid_or_over_budget_delays_preserve_the_destination() {
    for filter in [
        "adelay=-1",
        "adelay=NaN",
        "adelay=inf",
        "adelay=oops",
        "adelay=1:all=oops",
        "adelay=1:unknown=1",
        "adelay=1e30",
        "adelay=100000",
    ] {
        let (mut shell, fs) = fixture(&[1000, -2000]);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.raw",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        shell.set_limits(ShellLimits {
            max_memory_bytes: 8192,
            ..Default::default()
        });
        let result = shell.exec(&format!("ffmpeg -v error -y -f s16le -ar 8000 -ac 1 -i in.raw -af '{filter}' -f s16le out.raw")).unwrap();
        assert_ne!(result.exit_code, 0, "{filter}: {result:?}");
        assert!(!result.used_typescript_bridge);
        assert!(result.stdout.is_empty());
        if filter == "adelay=100000" || filter == "adelay=1e30" {
            assert!(result.stderr.contains("memory budget"), "{result:?}");
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.raw", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
}
