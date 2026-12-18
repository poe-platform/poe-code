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
