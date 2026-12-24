use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{
    Shell, ShellLimits,
    vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file},
};

#[test]
fn positional_duration_matches_recorded_shortest_mix_and_preserves_limits() {
    // FFmpeg 7.0.2, TypeScript, and Safe Bash 1.0.364 recorded identical f32le:
    // 1,003 samples of 0.375, SHA-256
    // ee10c035286d840d19a8f4a0e1050fa70198af6233e7ca76a0be3dd8904d55f3.
    let expected = 0.375f32.to_le_bytes().repeat(1003);
    for options in ["inputs=2:duration=shortest", "2:shortest"] {
        for (limits, error) in [
            (ShellLimits::default(), None),
            (
                ShellLimits {
                    max_input_bytes: 16,
                    ..Default::default()
                },
                Some("file exceeds read byte limit"),
            ),
            (
                ShellLimits {
                    max_memory_bytes: 8192,
                    ..Default::default()
                },
                Some("limit exceeded"),
            ),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            for (path, frames, sample) in [("/0.wav", 1003u32, 8192i16), ("/1.wav", 3100, 16384)] {
                let mut wav = b"RIFF".to_vec();
                wav.extend((36 + frames * 2).to_le_bytes());
                wav.extend(b"WAVEfmt ");
                wav.extend(16u32.to_le_bytes());
                wav.extend(1u16.to_le_bytes()); // PCM
                wav.extend(1u16.to_le_bytes()); // mono
                wav.extend(8000u32.to_le_bytes());
                wav.extend(16000u32.to_le_bytes());
                wav.extend(2u16.to_le_bytes());
                wav.extend(16u16.to_le_bytes());
                wav.extend(b"data");
                wav.extend((frames * 2).to_le_bytes());
                wav.extend(sample.to_le_bytes().repeat(frames as usize));
                run_fuse_future(write_fuse_file(
                    shell.fs().as_ref(),
                    path.as_bytes(),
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
            shell.set_limits(limits);
            let result = shell.exec(&format!(
                "ffmpeg -y -i /0.wav -i /1.wav -filter_complex '[0:a][1:a]amix={options}' -f f32le /out"
            )).unwrap();
            assert!(!result.used_typescript_bridge);
            let actual = run_fuse_future(read_fuse_file(
                shell.fs().as_ref(),
                b"/out",
                &Default::default(),
            ))
            .unwrap();
            if let Some(error) = error {
                assert_ne!(result.exit_code, 0, "{options}");
                assert!(
                    result.stderr.contains(error),
                    "{options}: {}",
                    result.stderr
                );
                assert_eq!(actual, b"keep", "{options}");
            } else {
                assert_eq!(result.exit_code, 0, "{options}: {}", result.stderr);
                assert_eq!(actual, expected, "{options}");
            }
        }
    }
}

#[test]
fn weighted_mix_matches_recorded_samples_and_preserves_destination_on_limits() {
    // FFmpeg 7.0.2, TypeScript, and Safe Bash 1.0.364 agreed byte for byte.
    // weights=1 2: SHA-256 f834a9d07978edabed700a03262967659d7f433cfb270657557bd5e4856cbea1
    // weights=1 1 or omitted: caec27f42e3b2408075425842ec9c19ce665c7cb09fb12c89e28c57b4c3e8766
    let weighted = [
        0x3ed55556u32,
        0x3eaac75c,
        0x3ead8eb8,
        0x3eb06d9c,
        0x3eb36539,
        0x3eb676d2,
        0x3eb6a28f,
    ];
    let equal = [
        0x3ec00000u32,
        0x3e801585,
        0x3e822b09,
        0x3e845234,
        0x3e868be9,
        0x3e88d91b,
        0x3e88f9e9,
    ];
    let mut shell = duration_fixture();
    for (options, spans) in [
        (":weights=1 2", weighted),
        (":weights=1 1", equal),
        ("", equal),
        (":weights=1", equal),
        (":weights=1 2 9", weighted),
        (
            ":weights=1 2:normalize=0",
            [
                0x3fa00000, 0x3f800000, 0x3f800000, 0x3f800000, 0x3f800000, 0x3f800000, 0x3f800000,
            ],
        ),
        (
            ":weights=1 2:dropout_transition=0",
            [
                weighted[0],
                0x3f000000,
                0x3f000000,
                0x3f000000,
                0x3f000000,
                0x3f000000,
                0x3f000000,
            ],
        ),
        (":weights=0 1", [0x3f000000; 7]),
    ] {
        let expected: Vec<u8> = [1003, 21, 512, 512, 512, 512, 28]
            .into_iter()
            .zip(spans)
            .flat_map(|(frames, bits)| bits.to_le_bytes().repeat(frames))
            .collect();
        for (limits, error) in [
            (ShellLimits::default(), None),
            (
                ShellLimits {
                    max_input_bytes: 16,
                    ..Default::default()
                },
                Some("file exceeds read byte limit"),
            ),
            (
                ShellLimits {
                    max_memory_bytes: 16 * 1024,
                    ..Default::default()
                },
                Some("limit exceeded"),
            ),
        ] {
            run_fuse_future(write_fuse_file(
                shell.fs().as_ref(),
                b"/out",
                b"keep",
                &Default::default(),
            ))
            .unwrap();
            shell.set_limits(limits);
            let result = shell.exec(&format!("ffmpeg -y -i /0.wav -i /1.wav -filter_complex '[0:a][1:a]amix=inputs=2{options}' -f f32le /out")).unwrap();
            assert!(!result.used_typescript_bridge);
            let actual = run_fuse_future(read_fuse_file(
                shell.fs().as_ref(),
                b"/out",
                &Default::default(),
            ))
            .unwrap();
            if let Some(error) = error {
                assert_ne!(result.exit_code, 0, "{options}");
                assert!(
                    result.stderr.contains(error),
                    "{options}: {}",
                    result.stderr
                );
                assert_eq!(actual, b"keep", "{options}");
            } else {
                assert_eq!(result.exit_code, 0, "{options}: {}", result.stderr);
                assert_eq!(actual.len(), expected.len(), "{options}");
                for (frame, (actual, expected)) in actual
                    .as_chunks::<4>().0.iter()
                    .zip(expected.as_chunks::<4>().0.iter())
                    .enumerate()
                {
                    assert_eq!(actual, expected, "{options} at frame {frame}");
                }
            }
        }
    }
}

#[test]
fn invalid_mix_weights_preserve_destination() {
    let (mut shell, _) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        shell.fs().as_ref(),
        b"/out",
        b"keep",
        &Default::default(),
    ))
    .unwrap();
    for weights in ["NaN 1", "1 inf", "1e100 2", "bad 2"] {
        let result = shell
            .exec(&format!(
                "ffmpeg -y -i missing -filter_complex 'amix=weights={weights}' -f f32le /out"
            ))
            .unwrap();
        assert_ne!(result.exit_code, 0);
        assert!(!result.used_typescript_bridge);
        assert!(
            result.stderr.contains("Invalid amix weight"),
            "{}",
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

#[test]
fn arithmetic_input_counts_validate_bounds_and_labels_before_output() {
    let (mut shell, _) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        shell.fs().as_ref(),
        b"/out",
        b"keep",
        &Default::default(),
    ))
    .unwrap();
    for (count, error) in [
        ("0", "Invalid audio graph input count"),
        ("1-2", "Invalid audio graph input count"),
        ("64+1", "Invalid audio graph input count"),
        ("1/0", "Invalid audio graph input count"),
        ("0/0", "Invalid audio graph input count"),
        ("1e309", "Invalid audio graph input count"),
        ("NaN", "Invalid audio graph input count"),
        ("2junk", "Invalid audio graph input count"),
        ("1+", "Invalid audio graph input count"),
        ("(1+1", "Invalid audio graph input count"),
        (
            &format!("{}2{}", "(".repeat(40), ")".repeat(40)),
            "Invalid audio graph input count",
        ),
        (&"1+".repeat(1024), "Invalid audio graph input count"),
        ("2-1", "Audio graph input count does not match its labels"),
        ("1+2", "Audio graph input count does not match its labels"),
        ("32*2", "Audio graph input count does not match its labels"),
    ] {
        let result = shell
            .exec(&format!(
                "ffmpeg -y -i missing -filter_complex '[0:a][1:a]amix=inputs={count}' -f f32le /out"
            ))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{count}");
        assert!(!result.used_typescript_bridge);
        assert!(result.stderr.contains(error), "{count}: {}", result.stderr);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                shell.fs().as_ref(),
                b"/out",
                &Default::default(),
            ))
            .unwrap(),
            b"keep",
            "{count}"
        );
    }
}

#[test]
fn arithmetic_input_count_matches_recorded_mix_and_preserves_limits() {
    // FFmpeg 7.0.2, TypeScript, and Safe Bash 1.0.364 produced these f32le
    // spans for both inputs=2 and inputs=1+1 (3,100 frames, SHA-256
    // caec27f42e3b2408075425842ec9c19ce665c7cb09fb12c89e28c57b4c3e8766).
    let expected: Vec<u8> = [
        (1003, 0x3ec00000u32),
        (21, 0x3e801585),
        (512, 0x3e822b09),
        (512, 0x3e845234),
        (512, 0x3e868be9),
        (512, 0x3e88d91b),
        (28, 0x3e88f9e9),
    ]
    .into_iter()
    .flat_map(|(frames, bits)| bits.to_le_bytes().repeat(frames))
    .collect();
    let (mut shell, _) = Shell::with_memory_fs();
    for (path, frames, sample) in [("/0.wav", 1003u32, 8192i16), ("/1.wav", 3100, 16384)] {
        let mut wav = b"RIFF".to_vec();
        wav.extend((36 + frames * 2).to_le_bytes());
        wav.extend(b"WAVEfmt ");
        wav.extend(16u32.to_le_bytes());
        wav.extend(1u16.to_le_bytes()); // PCM
        wav.extend(1u16.to_le_bytes()); // mono
        wav.extend(8000u32.to_le_bytes());
        wav.extend(16000u32.to_le_bytes());
        wav.extend(2u16.to_le_bytes());
        wav.extend(16u16.to_le_bytes());
        wav.extend(b"data");
        wav.extend((frames * 2).to_le_bytes());
        wav.extend(sample.to_le_bytes().repeat(frames as usize));
        run_fuse_future(write_fuse_file(
            shell.fs().as_ref(),
            path.as_bytes(),
            &wav,
            &Default::default(),
        ))
        .unwrap();
    }
    for count in [
        "2", "1+1", "(6-2)/2", "1.5+0.5", "1+2*0.5", "1e+0+1", "5/2", " -(-2) ",
    ] {
        for (limits, error) in [
            (ShellLimits::default(), None),
            (
                ShellLimits {
                    max_input_bytes: 16,
                    ..Default::default()
                },
                Some("file exceeds read byte limit"),
            ),
            (
                ShellLimits {
                    max_memory_bytes: 8192,
                    ..Default::default()
                },
                Some("limit exceeded"),
            ),
        ] {
            run_fuse_future(write_fuse_file(
                shell.fs().as_ref(),
                b"/out",
                b"keep",
                &Default::default(),
            ))
            .unwrap();
            shell.set_limits(limits);
            let result = shell.exec(&format!(
                "ffmpeg -y -i /0.wav -i /1.wav -filter_complex '[0:a][1:a]amix=inputs={count}' -f f32le /out"
            )).unwrap();
            assert!(!result.used_typescript_bridge);
            let actual = run_fuse_future(read_fuse_file(
                shell.fs().as_ref(),
                b"/out",
                &Default::default(),
            ))
            .unwrap();
            if let Some(error) = error {
                assert_ne!(result.exit_code, 0, "{count}");
                assert!(result.stderr.contains(error), "{count}: {}", result.stderr);
                assert_eq!(actual, b"keep", "{count}");
            } else {
                assert_eq!(result.exit_code, 0, "{count}: {}", result.stderr);
                assert_eq!(actual, expected, "{count}");
            }
        }
    }
}

fn duration_fixture() -> Shell {
    let (shell, _) = Shell::with_memory_fs();
    for (name, frames, sample) in [("0", 1003, 8192i16), ("1", 3100, 16384)] {
        let data = sample.to_le_bytes().repeat(frames);
        let mut wav = b"RIFF".to_vec();
        wav.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
        wav.extend_from_slice(
            b"WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data",
        );
        wav.extend_from_slice(&(data.len() as u32).to_le_bytes());
        wav.extend_from_slice(&data);
        run_fuse_future(write_fuse_file(
            shell.fs().as_ref(),
            format!("/{name}.wav").as_bytes(),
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
fn numeric_durations_match_named_selectors_and_recorded_samples() {
    let mut shell = duration_fixture();
    // FFmpeg 7.0.2 recorded 1,003 f32le samples of 0.375 for duration=1/2
    // with the short input first, also matching the TypeScript implementation.
    let recorded = [0x00, 0x00, 0xc0, 0x3e].repeat(1003);
    for (first, second) in [(0, 1), (1, 0)] {
        for (numeric, named) in [("1", "shortest"), ("2", "first"), ("0", "longest")] {
            let frames = if named == "shortest" || named == "first" && first == 0 {
                1003
            } else {
                3100
            };
            let mut outputs = Vec::new();
            for duration in [named, numeric] {
                let result = shell.exec(&format!(
                    "ffmpeg -y -i /{first}.wav -i /{second}.wav -filter_complex '[0:a][1:a]amix=inputs=2:duration={duration}' -f f32le /out"
                )).unwrap();
                assert_eq!(
                    result.exit_code, 0,
                    "{first}/{second} {duration}: {}",
                    result.stderr
                );
                assert!(!result.used_typescript_bridge);
                let actual = run_fuse_future(read_fuse_file(
                    shell.fs().as_ref(),
                    b"/out",
                    &Default::default(),
                ))
                .unwrap();
                assert_eq!(actual.len(), frames * 4, "{first}/{second} {duration}");
                assert_eq!(&actual[..recorded.len()], recorded);
                outputs.push(actual);
            }
            assert_eq!(outputs[0], outputs[1], "{first}/{second} {numeric}/{named}");
        }
    }
}

#[test]
fn invalid_durations_preserve_destination() {
    let mut shell = duration_fixture();
    for duration in ["-1", "3", "1.5", "NaN", "bad"] {
        let result = shell.exec(&format!(
            "ffmpeg -y -i /0.wav -i /1.wav -filter_complex '[0:a][1:a]amix=inputs=2:duration={duration}' -f f32le /out"
        )).unwrap();
        assert_ne!(result.exit_code, 0);
        assert!(
            result.stderr.contains("Unsupported audio graph option"),
            "{}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge);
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

#[test]
fn numeric_durations_respect_limits_before_replacing_destination() {
    for duration in ["0", "1", "2"] {
        for limits in [
            ShellLimits {
                max_input_bytes: 16,
                ..Default::default()
            },
            ShellLimits {
                max_memory_bytes: 16 * 1024,
                ..Default::default()
            },
        ] {
            let mut shell = duration_fixture();
            shell.set_limits(limits);
            let result = shell.exec(&format!(
                "ffmpeg -y -i /0.wav -i /1.wav -filter_complex '[0:a][1:a]amix=inputs=2:duration={duration}' -f f32le /out"
            )).unwrap();
            assert_ne!(result.exit_code, 0);
            assert!(result.stderr.contains("limit"), "{}", result.stderr);
            assert!(!result.used_typescript_bridge);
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
}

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
            "limit exceeded",
        ),
        (
            "off",
            ShellLimits {
                max_memory_bytes: 8192,
                ..Default::default()
            },
            "limit exceeded",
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

#[test]
fn fractional_dropout_matches_recorded_ffmpeg() {
    // FFmpeg 7.0.2: 3,100 f32le samples, recorded as (count, IEEE-754 bits).
    let spans = [
        (1003, 0x3ec00000u32),
        (21, 0x3e80acf0),
        (512, 0x3e93ad98),
        (512, 0x3ead4402),
        (512, 0x3ed19412),
        (540, 0x3f000000),
    ];
    let expected: Vec<u8> = spans
        .iter()
        .flat_map(|&(count, bits)| (0..count).flat_map(move |_| bits.to_le_bytes()))
        .collect();
    for value in ["0.25", "1/4"] {
        let mut shell = normalization_shell();
        let result = shell.exec(&format!(
            "ffmpeg -y -i /0.wav -i /1.wav -filter_complex '[0:a][1:a]amix=inputs=2:dropout_transition={value}' -f f32le /out"
        )).unwrap();
        assert_eq!(
            result.exit_code, 0,
            "dropout_transition={value}: {}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge);
        let actual = run_fuse_future(read_fuse_file(
            shell.fs().as_ref(),
            b"/out",
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(actual, expected, "dropout_transition={value}");
    }
}

#[test]
fn fractional_dropout_errors_preserve_existing_output() {
    use safe_bash_rust::ShellLimits;
    let invalid = "Invalid amix dropout transition";
    for (value, limits, error) in [
        ("1/0", ShellLimits::default(), invalid),
        ("0/0", ShellLimits::default(), invalid),
        ("-1/4", ShellLimits::default(), invalid),
        ("1/-4", ShellLimits::default(), invalid),
        ("NaN/4", ShellLimits::default(), invalid),
        ("inf/4", ShellLimits::default(), invalid),
        ("1/inf", ShellLimits::default(), invalid),
        ("1/NaN", ShellLimits::default(), invalid),
        ("1/", ShellLimits::default(), invalid),
        ("/4", ShellLimits::default(), invalid),
        ("1/4/2", ShellLimits::default(), invalid),
        ("2147483648/0.5", ShellLimits::default(), invalid),
        (
            "1/4",
            ShellLimits {
                max_input_bytes: 16,
                ..Default::default()
            },
            "read byte limit",
        ),
        (
            "1/4",
            ShellLimits {
                max_memory_bytes: 8192,
                ..Default::default()
            },
            "limit exceeded",
        ),
    ] {
        let mut shell = normalization_shell();
        shell.set_limits(limits);
        let result = shell.exec(&format!(
            "ffmpeg -y -i /0.wav -i /1.wav -filter_complex '[0:a][1:a]amix=inputs=2:dropout_transition={value}' -f f32le /out"
        )).unwrap();
        assert_ne!(result.exit_code, 0, "dropout_transition={value}");
        assert!(!result.used_typescript_bridge);
        assert!(
            result.stderr.contains(error),
            "dropout_transition={value}: {}",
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
