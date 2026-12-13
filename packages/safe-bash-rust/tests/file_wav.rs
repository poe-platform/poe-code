use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn file_recognizes_wave_content_from_an_extensionless_path_and_stdin() {
    // Mono PCM16, 8000 Hz, with 160 bytes of silent audio.
    let mut wav = b"RIFF\xc4\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data\xa0\0\0\0".to_vec();
    wav.resize(204, 0);
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let escaped: String = wav.iter().map(|byte| format!("\\{byte:03o}")).collect();
    let result = shell
        .exec(&format!("printf '{escaped}' >/upload; file -b --mime-type /upload; file -b --mime-type - </upload"))
        .unwrap();
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "audio/x-wav\naudio/x-wav\n");
    assert!(!result.used_typescript_bridge);
}
