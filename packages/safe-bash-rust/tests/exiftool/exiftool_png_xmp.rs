use safe_bash_rust::vfs::{fuse::FuseFileSystem, fuse_runtime::*};
use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellOptions, commands::archive::base64_decode,
};
use std::sync::Arc;

// Recorded from original ExifTool 13.59: ImageWidth 16, Title "Hello XMP",
// and no Orientation. The fixture is independent of the Rust metadata writer.
const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAABN2lUWHRYTUw6Y29tLmFkb2JlLnhtcAAAAAAAPHg6eG1wbWV0YSB4bWxuczp4PSJhZG9iZTpuczptZXRhLyI+PHJkZjpSREYgeG1sbnM6cmRmPSJodHRwOi8vd3d3LnczLm9yZy8xOTk5LzAyLzIyLXJkZi1zeW50YXgtbnMjIj48cmRmOkRlc2NyaXB0aW9uIHhtbG5zOmRjPSJodHRwOi8vcHVybC5vcmcvZGMvZWxlbWVudHMvMS4xLyI+PGRjOnRpdGxlPjxyZGY6QWx0PjxyZGY6bGkgeG1sOmxhbmc9IngtZGVmYXVsdCI+SGVsbG8gWE1QPC9yZGY6bGk+PC9yZGY6QWx0PjwvZGM6dGl0bGU+PC9yZGY6RGVzY3JpcHRpb24+PC9yZGY6UkRGPjwveDp4bXBtZXRhPq6O+p8AAAAGYktHRAD/AP8A/6C9p5MAAAAlSURBVDiNY2AYaMAIY/xnYPhPQCEjNnEmSl0wasBgMGAUDAYAADJTAhB4OsMeAAAAAElFTkSuQmCC";

fn with_text(data: &[u8]) -> Vec<u8> {
    let original = base64_decode(PNG).unwrap();
    let mut bytes = original[..33].to_vec();
    bytes.extend_from_slice(&(data.len() as u32).to_be_bytes());
    bytes.extend_from_slice(b"iTXt");
    bytes.extend_from_slice(data);
    bytes.extend_from_slice(&safe_bash_checksum_engine::crc32(&bytes[37..], 0).to_be_bytes());
    bytes.extend_from_slice(&original[356..]);
    bytes
}

fn shell(bytes: &[u8]) -> (Shell, Arc<dyn FuseFileSystem>) {
    let fs: Arc<dyn FuseFileSystem> = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/in.png",
        bytes,
        &Default::default(),
    ))
    .unwrap();
    let shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs)
}

#[test]
fn png_xmp_matches_recorded_title_and_plain_itxt_control() {
    for bytes in [
        base64_decode(PNG).unwrap(),
        with_text(b"Title\0\0\0\0\0Hello XMP"),
    ] {
        let (mut shell, fs) = shell(&bytes);
        let result = shell
            .exec("exiftool -j -n -ImageWidth -Title -Orientation /in.png")
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert!(!result.used_typescript_bridge);
        let actual: serde_json::Value = serde_json::from_str(&result.stdout).unwrap();
        assert_eq!(
            actual,
            serde_json::json!([{"SourceFile":"/in.png", "ImageWidth":16, "Title":"Hello XMP"}])
        );
        let result = shell.exec("exiftool -b -Title /in.png").unwrap();
        assert_eq!((result.exit_code, result.stdout.as_str()), (0, "Hello XMP"));
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/in.png", &Default::default())).unwrap(),
            bytes
        );
    }
}

#[test]
fn png_xmp_packet_survives_unrelated_metadata_edits() {
    let bytes = base64_decode(PNG).unwrap();
    let (mut shell, fs) = shell(&bytes);
    let result = shell
        .exec("exiftool -Comment=added -o /out.png /in.png")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let edited = run_fuse_future(read_fuse_file(&*fs, b"/out.png", &Default::default())).unwrap();
    assert_eq!(&edited[..356], &bytes[..356]);
    let result = shell
        .exec("exiftool -s3 -ImageWidth -Title -Comment /out.png")
        .unwrap();
    assert_eq!(result.stdout, "16\nHello XMP\nadded\n");
}

#[test]
fn png_xmp_resolves_namespaces_and_default_language() {
    let mut packet = b"XML:com.adobe.xmp\0\0\0\0\0".to_vec();
    packet.extend_from_slice(br#"<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><r:Description xmlns:d="http://purl.org/dc/elements/1.1/"><title xmlns="urn:unrelated">Wrong</title><d:title><r:Alt><r:li xml:lang="fr">Bonjour</r:li><r:li xml:lang="x-default">Hello &amp; <![CDATA[world]]></r:li></r:Alt></d:title></r:Description></r:RDF>"#);
    let bytes = with_text(&packet);
    let (mut shell, _) = shell(&bytes);
    let result = shell.exec("exiftool -s3 -Title /in.png").unwrap();
    assert_eq!(
        (result.exit_code, result.stdout.as_str()),
        (0, "Hello & world\n")
    );
}

#[test]
fn png_xmp_rejects_malformed_packets_and_unsupported_title_edits_atomically() {
    let malformed = with_text(b"XML:com.adobe.xmp\0\0\0\0\0<broken>");
    for (bytes, command) in [
        (malformed, "exiftool -Comment=changed -o /out.png /in.png"),
        (
            base64_decode(PNG).unwrap(),
            "exiftool -Title=changed -o /out.png /in.png",
        ),
        (
            base64_decode(PNG).unwrap(),
            "exiftool -Title= -o /out.png /in.png",
        ),
    ] {
        let (mut shell, fs) = shell(&bytes);
        let result = shell.exec(command).unwrap();
        assert_ne!(result.exit_code, 0);
        assert!(result.stderr.contains("XMP"), "{}", result.stderr);
        assert!(run_fuse_future(read_fuse_file(&*fs, b"/out.png", &Default::default())).is_err());
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/in.png", &Default::default())).unwrap(),
            bytes
        );
    }
}

#[test]
fn png_xmp_limits_reject_without_publishing() {
    let bytes = base64_decode(PNG).unwrap();
    for limits in [
        safe_bash_rust::ShellLimits {
            max_input_bytes: 128,
            ..Default::default()
        },
        safe_bash_rust::ShellLimits {
            max_memory_bytes: 8192,
            ..Default::default()
        },
        safe_bash_rust::ShellLimits {
            max_loop_iterations: 4,
            ..Default::default()
        },
        safe_bash_rust::ShellLimits {
            max_output_bytes: 10,
            ..Default::default()
        },
    ] {
        let (mut shell, fs) = shell(&bytes);
        shell.set_limits(limits);
        let error = match shell.exec("exiftool -Comment=changed -o /out.png /in.png") {
            Ok(result) => {
                assert_ne!(result.exit_code, 0, "{}", result.stdout);
                result.stderr
            }
            Err(error) => error,
        };
        assert!(
            error.contains("limit") || error.contains("budget"),
            "{error}"
        );
        assert!(run_fuse_future(read_fuse_file(&*fs, b"/out.png", &Default::default())).is_err());
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/in.png", &Default::default())).unwrap(),
            bytes
        );
    }
}
