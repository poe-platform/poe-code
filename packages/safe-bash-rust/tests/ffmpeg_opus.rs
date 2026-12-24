use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};

fn recording(bytes: &[u8]) -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/audio.opus",
        bytes,
        &Default::default(),
    ))
    .unwrap();
    let shell = Shell::new(
        std::sync::Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs)
}

fn samples_match(actual: &[u8], expected: &[u8]) {
    assert_eq!(actual.len(), expected.len());
    for (i, (actual, expected)) in actual
        .chunks_exact(4)
        .zip(expected.chunks_exact(4))
        .enumerate()
    {
        let actual = f32::from_le_bytes(actual.try_into().unwrap());
        let expected = f32::from_le_bytes(expected.try_into().unwrap());
        assert!(
            actual.is_finite() && (actual - expected).abs() < 0.00001,
            "sample {i}: {actual} != {expected}"
        );
    }
}

fn change_header(change: impl FnOnce(&mut [u8])) -> Vec<u8> {
    let mut bytes = include_bytes!("fixtures/opus.ogg").to_vec();
    let payload = 27 + usize::from(bytes[26]);
    let end = payload
        + bytes[27..payload]
            .iter()
            .map(|&n| usize::from(n))
            .sum::<usize>();
    change(&mut bytes[payload..end]);
    bytes[22..26].fill(0);
    let mut crc = 0u32;
    for &byte in &bytes[..end] {
        crc ^= u32::from(byte) << 24;
        for _ in 0..8 {
            crc = if crc & 0x80000000 != 0 {
                (crc << 1) ^ 0x04c11db7
            } else {
                crc << 1
            };
        }
    }
    bytes[22..26].copy_from_slice(&crc.to_le_bytes());
    bytes
}

#[test]
fn opus_applies_header_gain_and_writes_wave_pcm() {
    let bytes = change_header(|head| head[16..18].copy_from_slice(&(6i16 * 256).to_le_bytes()));
    let (mut shell, fs) = recording(&bytes);
    let result = shell.exec("ffmpeg -i audio.opus -c:a pcm_f32le output.wav && ffmpeg -i output.wav -f f32le output.f32").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let actual = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/output.f32",
        &Default::default(),
    ))
    .unwrap();
    let expected: Vec<u8> = include_bytes!("fixtures/opus.f32")
        .chunks_exact(4)
        .flat_map(|sample| {
            (f32::from_le_bytes(sample.try_into().unwrap()) * 10f32.powf(6. / 20.)).to_le_bytes()
        })
        .collect();
    samples_match(&actual, &expected);
}

#[test]
fn opus_decodes_native_pcm_without_a_bridge() {
    for (input, expected, channels) in [
        (
            include_bytes!("fixtures/opus.ogg").as_slice(),
            include_bytes!("fixtures/opus.f32").as_slice(),
            1,
        ),
        (
            include_bytes!("fixtures/opus-stereo.ogg").as_slice(),
            include_bytes!("fixtures/opus-stereo.f32").as_slice(),
            2,
        ),
    ] {
        let (mut shell, fs) = recording(input);
        for output in ["output.f32", "- > output.f32", "- | cat > output.f32"] {
            let result = shell
                .exec(&format!(
                    "ffmpeg -v error -y -i audio.opus -f f32le {output}"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert!(!result.used_typescript_bridge);
            let actual = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/output.f32",
                &Default::default(),
            ))
            .unwrap();
            assert_eq!(actual.len(), 2048 * channels * 4);
            samples_match(&actual, expected);
        }
    }
}

#[test]
fn opus_preskip_and_end_trim_preserve_sample_timing() {
    let (mut shell, fs) = recording(include_bytes!("fixtures/opus.ogg"));
    for (before, after, start, count) in [
        ("", "-ss 0.01 -t 0.01", 480, 480),
        ("-ss 0.01", "-t 0.01", 480, 480),
        ("", "-af atrim=start_sample=100:end_sample=300", 100, 200),
        ("", "-ss 0.04", 1920, 128),
    ] {
        let result = shell
            .exec(&format!(
                "ffmpeg -v error -y {before} -i audio.opus {after} -f f32le output.f32"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let actual = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/output.f32",
            &Default::default(),
        ))
        .unwrap();
        samples_match(
            &actual,
            &include_bytes!("fixtures/opus.f32")[start * 4..(start + count) * 4],
        );
    }
}

#[test]
fn opus_limits_and_cancellation_preserve_output_and_allow_reuse() {
    use safe_bash_rust::{CancellationToken, ExecOptions, ShellLimits};
    let (mut shell, fs) = recording(include_bytes!("fixtures/opus.ogg"));
    let command = "ffmpeg -v error -y -i audio.opus -f f32le output.f32";
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/output.f32",
        b"KEEP",
        &Default::default(),
    ))
    .unwrap();
    for limits in [
        ShellLimits {
            max_memory_bytes: 1024 * 1024,
            ..Default::default()
        },
        ShellLimits {
            max_input_bytes: 4096,
            ..Default::default()
        },
    ] {
        shell.set_limits(limits);
        let result = shell.exec(command).unwrap();
        assert_ne!(result.exit_code, 0);
        assert!(
            result.stderr.contains("budget") || result.stderr.contains("limit"),
            "{}",
            result.stderr
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/output.f32",
                &Default::default()
            ))
            .unwrap(),
            b"KEEP"
        );
    }
    shell.set_limits(ShellLimits::default());
    let token = CancellationToken::new();
    token.cancel();
    assert!(
        shell
            .exec_cancellable(command, ExecOptions::default(), token)
            .unwrap_err()
            .contains("cancelled")
    );
    let result = shell.exec_with_options(
        command,
        ExecOptions {
            timeout_ms: Some(0),
            ..Default::default()
        },
    );
    assert!(result.is_err() || result.unwrap().exit_code != 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/output.f32",
            &Default::default()
        ))
        .unwrap(),
        b"KEEP"
    );
    let result = shell.exec(command).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    samples_match(
        &run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/output.f32",
            &Default::default(),
        ))
        .unwrap(),
        include_bytes!("fixtures/opus.f32"),
    );
}

#[test]
fn opus_rejects_damaged_streams_before_replacing_output() {
    let original = include_bytes!("fixtures/opus.ogg");
    let mut bad_crc = original.to_vec();
    *bad_crc.last_mut().unwrap() ^= 1;
    for bytes in [
        original[..original.len() - 1].to_vec(),
        bad_crc,
        original.repeat(2),
        change_header(|head| head[9] = 3),
        change_header(|head| head[18] = 1),
        change_header(|head| head[8] = 16),
    ] {
        let (mut shell, fs) = recording(&bytes);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/output.f32",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("ffmpeg -y -i audio.opus -f f32le output.f32")
            .unwrap();
        assert_ne!(result.exit_code, 0);
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/output.f32",
                &Default::default()
            ))
            .unwrap(),
            b"KEEP"
        );
    }
}
