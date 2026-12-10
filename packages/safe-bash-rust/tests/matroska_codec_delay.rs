use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn aac_stream_copy_preserves_priming_on_every_mapped_track() {
    let input = include_bytes!("fixtures/aac-codec-delay.mka");
    // CodecDelay = 128,000,000 ns: 1,024 priming samples at 8 kHz.
    let delay = [0x56, 0xaa, 0x84, 0x07, 0xa1, 0x20, 0x00];
    assert_eq!(
        input.windows(delay.len()).filter(|b| *b == delay).count(),
        2
    );
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.mka",
        input,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (source, output, mapping, count) in [
        ("input.mka", "copy.mka", "0:a", 2),
        ("copy.mka", "second.mka", "0:a", 2),
        ("input.mka", "selected.mka", "0:a:1", 1),
    ] {
        let result = shell
            .exec(&format!(
                "ffmpeg -v error -i {source} -map {mapping} -c copy {output}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(!result.used_typescript_bridge);
        let bytes = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            (&format!("/{output}")).as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(
            bytes.windows(delay.len()).filter(|b| *b == delay).count(),
            count,
            "{output} must retain each mapped track's AAC priming"
        );
    }
}
