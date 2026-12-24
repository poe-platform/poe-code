use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};

#[test]
fn vorbis_decodes_native_pcm_without_a_bridge() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/audio.ogg",
        include_bytes!("fixtures/vorbis.ogg"),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        std::sync::Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for output in ["output.f32", "- > output.f32", "- | cat > output.f32"] {
        let result = shell
            .exec(&format!(
                "ffmpeg -v error -y -i audio.ogg -f f32le {output}"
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
        let expected = include_bytes!("fixtures/vorbis.f32");
        assert_eq!(actual.len(), 1920 * 4);
        assert_pcm(&actual, expected);
    }
}

#[test]
fn vorbis_stereo_pages_and_sample_timing_match_recorded_ffmpeg() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        std::sync::Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (input, expected, before, after, start, count) in [
        (
            &include_bytes!("fixtures/vorbis-stereo.ogg")[..],
            &include_bytes!("fixtures/vorbis-stereo.f32")[..],
            "",
            "",
            0,
            8192,
        ),
        (
            &include_bytes!("fixtures/vorbis.ogg")[..],
            &include_bytes!("fixtures/vorbis.f32")[..],
            "",
            "-ss 0.01 -t 0.01",
            352,
            480,
        ),
        (
            &include_bytes!("fixtures/vorbis.ogg")[..],
            &include_bytes!("fixtures/vorbis.f32")[..],
            "-ss 0.01",
            "-t 0.01",
            352,
            480,
        ),
        (
            &include_bytes!("fixtures/vorbis.ogg")[..],
            &include_bytes!("fixtures/vorbis.f32")[..],
            "",
            "-t 0.01",
            0,
            480,
        ),
        (
            &include_bytes!("fixtures/vorbis.ogg")[..],
            &include_bytes!("fixtures/vorbis.f32")[..],
            "",
            "-af atrim=start_sample=100:end_sample=300",
            100,
            200,
        ),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/audio.ogg",
            input,
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!(
                "ffmpeg -v error -y {before} -i audio.ogg {after} -f f32le output.f32"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{before} {after}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let actual = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/output.f32",
            &Default::default(),
        ))
        .unwrap();
        assert_pcm(&actual, &expected[start * 4..(start + count) * 4]);
    }
}

fn assert_pcm(actual: &[u8], expected: &[u8]) {
    assert_eq!(actual.len(), expected.len());
    for (i, (actual, expected)) in actual
        .chunks_exact(4)
        .zip(expected.chunks_exact(4))
        .enumerate()
    {
        let actual = f32::from_le_bytes(actual.try_into().unwrap());
        let expected = f32::from_le_bytes(expected.try_into().unwrap());
        assert!(
            actual.is_finite() && (actual - expected).abs() < 0.000002,
            "sample {i}: {actual} != {expected}"
        );
    }
}

#[test]
fn vorbis_limits_corruption_and_cancellation_preserve_output_and_release_memory() {
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command,
    };
    let fs = MemoryVfs::new();
    let input = include_bytes!("fixtures/vorbis.ogg");
    let mut corrupt = input.to_vec();
    *corrupt.last_mut().unwrap() ^= 1;
    for (bytes, max_input, memory, output, cancelled, codec, error) in [
        (
            &input[..],
            usize::MAX,
            32 * 1024 * 1024,
            usize::MAX,
            false,
            "",
            "",
        ),
        (
            &input[..],
            input.len() - 1,
            usize::MAX,
            usize::MAX,
            false,
            "",
            "read byte limit",
        ),
        (
            &input[..],
            usize::MAX,
            1024 * 1024,
            usize::MAX,
            false,
            "",
            "memory budget",
        ),
        (
            &input[..],
            usize::MAX,
            usize::MAX,
            7679,
            false,
            "",
            "maxOutputBytes",
        ),
        (
            &input[..],
            usize::MAX,
            usize::MAX,
            usize::MAX,
            true,
            "",
            "cancelled",
        ),
        (
            &input[..input.len() - 1],
            usize::MAX,
            usize::MAX,
            usize::MAX,
            false,
            "",
            "Truncated Ogg",
        ),
        (
            &corrupt[..],
            usize::MAX,
            usize::MAX,
            usize::MAX,
            false,
            "",
            "CRC32",
        ),
        (
            &input[..],
            usize::MAX,
            usize::MAX,
            usize::MAX,
            false,
            "-c:a copy",
            "stream copy",
        ),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/audio.ogg",
            bytes,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_input_bytes: max_input,
                max_memory_bytes: memory,
                max_output_bytes: output,
                ..Default::default()
            },
            None,
        );
        if cancelled {
            budget.cancel_token.cancel();
        }
        let args = format!("-v error -y -i audio.ogg {codec} -f f32le out")
            .split_whitespace()
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let result = try_run_archive_command(
            "ffmpeg",
            &args,
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        assert_eq!(
            result.exit_code == 0,
            error.is_empty(),
            "{error}: {result:?}"
        );
        assert!(result.stderr.contains(error), "{error}: {result:?}");
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        let actual =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap();
        if error.is_empty() {
            assert_pcm(&actual, include_bytes!("fixtures/vorbis.f32"));
        } else {
            assert_eq!(actual, b"KEEP");
        }
    }
}

#[test]
fn vorbis_rejects_expanding_codebooks_before_decoder_allocation() {
    let mut reader = ogg::reading::PacketReader::new(std::io::Cursor::new(include_bytes!(
        "fixtures/vorbis.ogg"
    )));
    let mut writer = ogg::writing::PacketWriter::new(Vec::new());
    while let Some(mut packet) = reader.read_packet().unwrap() {
        let end = if packet.last_in_stream() {
            ogg::writing::PacketWriteEndInfo::EndStream
        } else if packet.last_in_page() {
            ogg::writing::PacketWriteEndInfo::EndPage
        } else {
            ogg::writing::PacketWriteEndInfo::NormalPacket
        };
        let serial = packet.stream_serial();
        let granule = packet.absgp_page();
        if packet.data.starts_with(b"\x05vorbis") {
            packet.data[13..16].fill(255); // 16,777,215 entries in the first codebook.
        }
        writer
            .write_packet(packet.data.into_boxed_slice(), serial, end, granule)
            .unwrap();
    }
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/audio.ogg",
        &writer.into_inner(),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        std::sync::Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("ffmpeg -v error -i audio.ogg -f f32le -")
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(!result.used_typescript_bridge);
    assert!(result.stdout.is_empty());
    assert!(
        result.stderr.contains("codebooks exceed memory budget"),
        "{}",
        result.stderr
    );
}

#[test]
fn vorbis_stdin_and_float_wave_output_use_the_pcm_path() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/audio.ogg",
        include_bytes!("fixtures/vorbis.ogg"),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        std::sync::Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for command in [
        "ffmpeg -v error -i - -c:a pcm_f32le output.wav < audio.ogg",
        "ffmpeg -v error -i output.wav -f f32le output.f32",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
    }
    let actual = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/output.f32",
        &Default::default(),
    ))
    .unwrap();
    assert_pcm(&actual, include_bytes!("fixtures/vorbis.f32"));
}
