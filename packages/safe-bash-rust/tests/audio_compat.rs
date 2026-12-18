use safe_bash_rust::{
    Shell,
    vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file},
};

fn decode(name: &str, input: &[u8], expected: &[u8]) {
    let (mut shell, _) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        shell.fs().as_ref(),
        name.as_bytes(),
        input,
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec(&format!("ffmpeg -i {name} -f f32le /output"))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{name}: {}", result.stderr);
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.stdout, "");
    let actual = run_fuse_future(read_fuse_file(
        shell.fs().as_ref(),
        b"/output",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(actual.len(), expected.len(), "{name}: PCM length");
    let error = actual
        .as_chunks::<4>()
        .0
        .iter()
        .zip(expected.as_chunks::<4>().0.iter())
        .map(|(a, b)| {
            let a = f32::from_le_bytes(*a);
            let b = f32::from_le_bytes(*b);
            assert!(a.is_finite());
            (a - b).abs()
        })
        .fold(0f32, f32::max);
    assert!(error < 0.00003, "{name}: PCM error {error}");
    assert_eq!(
        run_fuse_future(read_fuse_file(
            shell.fs().as_ref(),
            name.as_bytes(),
            &Default::default()
        ))
        .unwrap(),
        input
    );
}

#[test]
fn flac_input_matches_reference() {
    decode(
        "/tone.flac",
        include_bytes!("fixtures/audio-compat/tone.flac"),
        include_bytes!("fixtures/audio-compat/tone.f32"),
    );
}

#[test]
fn aac_profiles_and_multichannel_match_reference() {
    let mut failures = Vec::new();
    for (name, input, pcm) in [
        (
            "/lc.aac",
            include_bytes!("fixtures/audio-compat/lc.aac").as_slice(),
            include_bytes!("fixtures/audio-compat/lc.f32").as_slice(),
        ),
        (
            "/main.aac",
            include_bytes!("fixtures/audio-compat/main.aac").as_slice(),
            include_bytes!("fixtures/audio-compat/main.f32").as_slice(),
        ),
        (
            "/surround.aac",
            include_bytes!("fixtures/audio-compat/surround.aac").as_slice(),
            include_bytes!("fixtures/audio-compat/surround.f32").as_slice(),
        ),
        (
            "/he.aac",
            include_bytes!("fixtures/audio-compat/he.aac").as_slice(),
            include_bytes!("fixtures/audio-compat/he.f32").as_slice(),
        ),
    ] {
        if std::panic::catch_unwind(|| decode(name, input, pcm)).is_err() {
            failures.push(name);
        }
    }
    assert!(failures.is_empty(), "{failures:?}");
}

#[test]
fn audio_failures_preserve_output_and_source() {
    use safe_bash_rust::ShellLimits;
    for (name, input) in [
        (
            "/input.flac",
            include_bytes!("fixtures/audio-compat/tone.flac").as_slice(),
        ),
        (
            "/input.aac",
            include_bytes!("fixtures/audio-compat/he.aac").as_slice(),
        ),
    ] {
        for damaged in [false, true] {
            let (mut shell, _) = Shell::with_memory_fs();
            let bytes = if damaged {
                &input[..input.len() - 3]
            } else {
                input
            };
            run_fuse_future(write_fuse_file(
                shell.fs().as_ref(),
                name.as_bytes(),
                bytes,
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                shell.fs().as_ref(),
                b"/output",
                b"keep",
                &Default::default(),
            ))
            .unwrap();
            if !damaged {
                shell.set_limits(ShellLimits {
                    max_memory_bytes: 64 * 1024,
                    ..Default::default()
                });
            }
            let result = shell
                .exec(&format!("ffmpeg -y -i {name} -f f32le /output"))
                .unwrap();
            assert_ne!(result.exit_code, 0, "{name}, damaged={damaged}");
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    shell.fs().as_ref(),
                    b"/output",
                    &Default::default()
                ))
                .unwrap(),
                b"keep"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    shell.fs().as_ref(),
                    name.as_bytes(),
                    &Default::default()
                ))
                .unwrap(),
                bytes
            );
        }
    }
}

#[test]
fn he_aac_container_retains_all_decoded_samples() {
    decode(
        "/he.m4a",
        include_bytes!("fixtures/audio-compat/he.m4a"),
        include_bytes!("fixtures/audio-compat/he-mp4.f32"),
    );
}
