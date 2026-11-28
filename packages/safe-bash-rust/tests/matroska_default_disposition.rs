use safe_bash_rust::{BackendMode, MemoryVfs, SafeBashFs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn audio_default_dispositions_follow_output_mapping() {
    for (options, expected) in [
        ("-map 0:a", [0, 1]),
        (
            "-map 0:a -disposition:a:0 default -disposition:a:1 0",
            [1, 0],
        ),
        (
            "-map 0:a:1 -map 0:a:0 -disposition:a:0 0 -disposition:a:1 default",
            [0, 1],
        ),
        ("-map 0:a -disposition 0 -disposition:0 default", [1, 0]),
        ("-map 0:a -disposition:a 0", [0, 0]),
        (
            "-map 0:a -disposition:a:0 +default -disposition:a:1 -default",
            [1, 0],
        ),
    ] {
        let fs = Arc::new(MemoryVfs::new());
        fs.write_file(
            "/two.mka",
            include_bytes!("fixtures/two-audio-defaults.mka"),
        )
        .unwrap();
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!(
                "ffmpeg -v error -i /two.mka {options} -c copy /result.mka"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let bytes = fs.read_file("/result.mka").unwrap();
        // Inspect persisted EBML FlagDefault elements rather than probe metadata.
        let flags: Vec<_> = bytes
            .windows(3)
            .filter(|b| b[..2] == [0x88, 0x81])
            .map(|b| b[2])
            .collect();
        assert_eq!(flags, expected, "{options}");
    }
}
