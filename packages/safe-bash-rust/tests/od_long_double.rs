use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

#[test]
fn od_rejects_long_double_before_reading_input() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU input: x86-64 extended 1.0 followed by a partial zero word.
    let extended = vec![0, 0, 0, 0, 0, 0, 0, 128, 255, 63, 0, 0, 0, 0, 0, 0, 0];
    for (options, spec) in [
        ("-t fL", "fL"),
        ("-An -tfL", "fL"),
        ("--format=fL", "fL"),
        ("--type fL", "fL"),
        ("-t x1fL", "x1fL"),
        ("-t fLz", "fLz"),
        ("-t fD -t fL", "fL"),
        ("-S 3 -tfL", "fL"),
        ("-N0 -tfL", "fL"),
        ("-tfL /missing", "fL"),
        ("-tf16", "f16"),
        ("-tf3", "f3"),
        ("-tf0", "f0"),
        ("-tfC", "fC"),
        ("-tfS", "fS"),
        ("-tx3", "x3"),
    ] {
        for bytes in [extended.clone(), vec![b'A'; 33]] {
            let reads = Arc::new(AtomicUsize::new(0));
            let read_count = reads.clone();
            let input = std::iter::once(Ok(bytes)).inspect(move |_| {
                read_count.fetch_add(1, Ordering::SeqCst);
            });
            let result = shell
                .exec_with_stream(&format!("od {options}"), input)
                .unwrap();
            assert_eq!(result.exit_code, 2, "{options}: {result:?}");
            assert_eq!(result.stdout, "", "{options}");
            assert_eq!(
                result.stderr,
                format!(
                    "od: unsupported type '{spec}': use a, c, f4/f8 or d/o/u/x with size 1, 2, 4, or 8\n"
                ),
                "{options}"
            );
            assert_eq!(reads.load(Ordering::SeqCst), 0, "{options}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn od_preserves_float_double_and_long_integer_formats() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (spec, bytes, expected) in [
        ("fF", 1.0_f32.to_le_bytes().to_vec(), format!("{:>16}\n", 1)),
        ("f4", 1.0_f32.to_le_bytes().to_vec(), format!("{:>16}\n", 1)),
        ("fD", 1.0_f64.to_le_bytes().to_vec(), format!("{:>25}\n", 1)),
        ("f8", 1.0_f64.to_le_bytes().to_vec(), format!("{:>25}\n", 1)),
        ("dL", 1_i64.to_le_bytes().to_vec(), format!("{:>21}\n", 1)),
        ("uL", 1_u64.to_le_bytes().to_vec(), format!("{:>21}\n", 1)),
        (
            "xL",
            1_u64.to_le_bytes().to_vec(),
            " 0000000000000001\n".into(),
        ),
        (
            "oL",
            1_u64.to_le_bytes().to_vec(),
            " 0000000000000000000001\n".into(),
        ),
    ] {
        let chunks: Vec<_> = bytes.chunks(3).map(|chunk| Ok(chunk.to_vec())).collect();
        let result = shell
            .exec_with_stream(&format!("od -An -t{spec}"), chunks.into_iter())
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stdout, result.stderr),
            (0, expected, String::new()),
            "{spec}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn od_double_keeps_streaming_bounds() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (input_limit, output_limit, error) in [
        (8, 26, None),
        (7, 26, Some("maxInputBytes")),
        (8, 25, Some("maxOutputBytes")),
    ] {
        shell.set_limits(ShellLimits {
            max_input_bytes: input_limit,
            max_output_bytes: output_limit,
            ..Default::default()
        });
        let input = std::iter::once(Ok(1.0_f64.to_le_bytes().to_vec()))
            .chain(std::iter::once_with(|| panic!("od read past -N8")));
        let result = shell.exec_with_stream("od -An -tfD -N8", input);
        if let Some(error) = error {
            assert!(
                matches!(&result, Err(message) if message.contains(error)),
                "{error}: {result:?}"
            );
        } else {
            let result = result.unwrap();
            assert_eq!(
                (result.exit_code, result.stdout, result.stderr),
                (0, format!("{:>25}\n", 1), String::new())
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}
