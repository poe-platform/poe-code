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
