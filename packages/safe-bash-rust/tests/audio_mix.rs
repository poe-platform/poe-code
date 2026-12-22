use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{
    Shell,
    vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file},
};

#[test]
fn normalized_mix_matches_reference_for_unequal_and_equal_inputs() {
    let Value::Array(cases) = json::parse(
        include_bytes!("fixtures/audio-compat/mix.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("cases")
    };
    for case in cases {
        let Value::Array(inputs) = case.get("inputs").unwrap() else {
            panic!("inputs")
        };
        let Value::String(filter) = case.get("filter").unwrap() else {
            panic!("filter")
        };
        let filter = String::from_utf16(filter).unwrap();
        let (mut shell, _) = Shell::with_memory_fs();
        for (i, name) in inputs.iter().enumerate() {
            let Value::String(name) = name else {
                panic!("name")
            };
            let data = if String::from_utf16(name).unwrap() == "short" {
                include_bytes!("fixtures/audio-compat/short.wav").as_slice()
            } else {
                include_bytes!("fixtures/audio-compat/long.wav").as_slice()
            };
            run_fuse_future(write_fuse_file(
                shell.fs().as_ref(),
                format!("/{i}.wav").as_bytes(),
                data,
                &Default::default(),
            ))
            .unwrap();
        }
        let result = shell
            .exec(&format!(
                "ffmpeg -i /0.wav -i /1.wav -filter_complex '{filter}' -f f32le /output"
            ))
            .unwrap();
        assert_eq!(
            result.exit_code, 0,
            "{inputs:?} {filter}: {}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge);
        let actual = run_fuse_future(read_fuse_file(
            shell.fs().as_ref(),
            b"/output",
            &Default::default(),
        ))
        .unwrap();
        let Value::Array(spans) = case.get("spans").unwrap() else {
            panic!("spans")
        };
        // Once input zero ends, FFmpeg's queued input frames change the size of
        // its first tail block. Compare the envelope independently of that queue.
        let first_ended = inputs[0] != inputs[1]
            && matches!(&inputs[0], Value::String(s) if String::from_utf16(s).unwrap() == "short")
            && filter == "amix=inputs=2";
        let mut at = 0;
        let mut previous = 0.25f32;
        for span in spans {
            let Value::Array(span) = span else {
                panic!("span")
            };
            let (Value::Number(count), Value::Number(value)) = (&span[0], &span[1]) else {
                panic!("numbers")
            };
            for _ in 0..*count as usize {
                let sample = f32::from_le_bytes(actual[at..at + 4].try_into().unwrap());
                if first_ended && at / 4 >= 1200 {
                    assert!(sample >= previous && sample <= 0.5);
                    if at / 4 >= 3200 {
                        assert_eq!(sample, 0.5);
                    }
                    previous = sample;
                } else {
                    assert!(
                        (sample - *value as f32).abs() < 0.000001,
                        "{inputs:?} {filter} at {}: {sample} != {value}",
                        at / 4
                    );
                }
                at += 4;
            }
        }
        assert_eq!(at, actual.len());
    }
}

#[test]
fn invalid_dropout_transitions_are_rejected() {
    let (mut shell, _) = Shell::with_memory_fs();
    for value in ["-1", "NaN", "inf", "bad"] {
        let result=shell.exec(&format!("ffmpeg -i missing -filter_complex 'amix=dropout_transition={value}' -f f32le /output")).unwrap();
        assert_ne!(result.exit_code, 0);
        assert!(
            result.stderr.contains("Invalid amix dropout transition"),
            "{}",
            result.stderr
        );
    }
}

fn normalization_shell() -> Shell {
    let (shell, _) = Shell::with_memory_fs();
    for (name, count, sample) in [(b"/0.wav", 1003u32, 8192i16), (b"/1.wav", 3100, 16384)] {
        let mut wav = b"RIFF".to_vec();
        wav.extend((36 + count * 2).to_le_bytes());
        wav.extend(b"WAVEfmt ");
        wav.extend(16u32.to_le_bytes());
        wav.extend(1u16.to_le_bytes());
        wav.extend(1u16.to_le_bytes());
        wav.extend(8000u32.to_le_bytes());
        wav.extend(16000u32.to_le_bytes());
        wav.extend(2u16.to_le_bytes());
        wav.extend(16u16.to_le_bytes());
        wav.extend(b"data");
        wav.extend((count * 2).to_le_bytes());
        for _ in 0..count {
            wav.extend(sample.to_le_bytes());
        }
        run_fuse_future(write_fuse_file(
            shell.fs().as_ref(),
            name,
            &wav,
            &Default::default(),
        ))
        .unwrap();
    }
    run_fuse_future(write_fuse_file(
        shell.fs().as_ref(),
        b"/out",
        b"keep",
        &Default::default(),
    ))
    .unwrap();
    shell
}

#[test]
fn normalization_boolean_aliases_match_recorded_ffmpeg() {
    // FFmpeg 7.0.2 f32le output, recorded as (sample count, IEEE-754 bits).
    // Includes the dropout transition after the shorter input ends.
    let normalized = [
        (1003, 0x3ec00000u32),
        (21, 0x3e801585),
        (512, 0x3e822b09),
        (512, 0x3e845234),
        (512, 0x3e868be9),
        (512, 0x3e88d91b),
        (28, 0x3e88f9e9),
    ];
    let unnormalized = [(1003, 0x3f400000u32), (2097, 0x3f000000)];
    for (values, spans) in [
        (["1", "true", "on"], normalized.as_slice()),
        (["0", "false", "off"], unnormalized.as_slice()),
    ] {
        let expected: Vec<u8> = spans
            .iter()
            .flat_map(|&(count, bits)| (0..count).flat_map(move |_| bits.to_le_bytes()))
            .collect();
        for value in values {
            let mut shell = normalization_shell();
            let result = shell.exec(&format!(
                "ffmpeg -y -i /0.wav -i /1.wav -filter_complex '[0:a][1:a]amix=inputs=2:normalize={value}' -f f32le /out"
            )).unwrap();
            assert_eq!(result.exit_code, 0, "normalize={value}: {}", result.stderr);
            assert!(!result.used_typescript_bridge);
            let actual = run_fuse_future(read_fuse_file(
                shell.fs().as_ref(),
                b"/out",
                &Default::default(),
            ))
            .unwrap();
            assert_eq!(actual, expected, "normalize={value}");
        }
    }
}

#[test]
fn normalization_errors_preserve_existing_output() {
    use safe_bash_rust::ShellLimits;
    for (value, limits, error) in [
        ("bad", ShellLimits::default(), "Invalid amix normalization"),
        ("2", ShellLimits::default(), "Invalid amix normalization"),
        ("", ShellLimits::default(), "Invalid amix normalization"),
        (
            "on",
            ShellLimits {
                max_input_bytes: 16,
                ..Default::default()
            },
            "read byte limit",
        ),
        (
            "off",
            ShellLimits {
                max_input_bytes: 16,
                ..Default::default()
            },
            "read byte limit",
        ),
        (
            "on",
            ShellLimits {
                max_memory_bytes: 8192,
                ..Default::default()
            },
            "input byte limit",
        ),
        (
            "off",
            ShellLimits {
                max_memory_bytes: 8192,
                ..Default::default()
            },
            "input byte limit",
        ),
    ] {
        let mut shell = normalization_shell();
        shell.set_limits(limits);
        let result = shell.exec(&format!(
            "ffmpeg -y -i /0.wav -i /1.wav -filter_complex '[0:a][1:a]amix=inputs=2:normalize={value}' -f f32le /out"
        )).unwrap();
        assert_ne!(result.exit_code, 0, "normalize={value}");
        assert!(!result.used_typescript_bridge);
        assert!(
            result.stderr.contains(error),
            "normalize={value}: {}",
            result.stderr
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                shell.fs().as_ref(),
                b"/out",
                &Default::default()
            ))
            .unwrap(),
            b"keep"
        );
    }
}
