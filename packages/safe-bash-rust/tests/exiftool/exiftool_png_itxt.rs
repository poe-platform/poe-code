use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellOptions, commands::archive::base64_decode,
};
use std::sync::Arc;

// Original ExifTool 13.59: -j -n -ImageWidth -Title -Orientation reports
// ImageWidth: 16, Title: "Zażółć", and no Orientation for this native-authored PNG.
const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHGlUWHRUaXRsZQABAAAAeJyLSjy65/Dmo01H2gEg/QZFvuHwLAAAAAZiS0dEAP8A/wD/oL2nkwAAACVJREFUOI1jYBhowAhj/Gdg+E9AISM2cSZKXTBqwGAwYBQMBgAAMlMCEHg6wx4AAAAASUVORK5CYII=";

fn with_text(data: &[u8]) -> Vec<u8> {
    let original = base64_decode(PNG).unwrap();
    let mut bytes = original[..33].to_vec();
    bytes.extend_from_slice(&(data.len() as u32).to_be_bytes());
    bytes.extend_from_slice(b"iTXt");
    bytes.extend_from_slice(data);
    bytes.extend_from_slice(&safe_bash_checksum_engine::crc32(&bytes[37..], 0).to_be_bytes());
    bytes.extend_from_slice(&original[73..]);
    bytes
}

#[test]
fn png_compressed_itxt_matches_recorded_unicode_title() {
    for bytes in [
        base64_decode(PNG).unwrap(),
        with_text("Title\0\0\0\0\0Zażółć".as_bytes()),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/in.png",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec("exiftool -j -n -ImageWidth -Title -Orientation /in.png")
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert!(!result.used_typescript_bridge);
        let actual: serde_json::Value = serde_json::from_str(&result.stdout).unwrap();
        assert_eq!(
            actual,
            serde_json::json!([{"SourceFile": "/in.png", "ImageWidth": 16, "Title": "Zażółć"}])
        );
        let result = shell.exec("exiftool -b -Title /in.png").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(
            safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
            "Zażółć".as_bytes()
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/in.png", &Default::default())).unwrap(),
            bytes
        );
    }
}

#[test]
fn png_compressed_itxt_survives_unrelated_edits() {
    let bytes = base64_decode(PNG).unwrap();
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.png",
        &bytes,
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("exiftool -Comment=added -o /out.png /in.png")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let edited =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap();
    assert_eq!(&edited[..73], &bytes[..73]);
    let result = shell.exec("exiftool -s3 -Title -Comment /out.png").unwrap();
    assert_eq!(result.stdout, "Zażółć\nadded\n");
    let result = shell
        .exec("exiftool -overwrite_original '-Title-=Zażółć' /out.png")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let result = shell.exec("exiftool -s3 -Title -Comment /out.png").unwrap();
    assert_eq!(result.stdout, "added\n");
}

#[test]
fn png_invalid_compressed_itxt_never_publishes_edits() {
    let original = base64_decode(PNG).unwrap();
    let payload = &original[41..69];
    let mut bad_flag = payload.to_vec();
    bad_flag[6] = 2;
    let mut bad_method = payload.to_vec();
    bad_method[7] = 1;
    let mut bad_header = payload.to_vec();
    bad_header[10] = 0;
    let mut bad_checksum = payload.to_vec();
    *bad_checksum.last_mut().unwrap() ^= 1;
    let mut trailing = payload.to_vec();
    trailing.push(0);
    for data in [
        bad_flag,
        bad_method,
        bad_header,
        bad_checksum,
        trailing,
        payload[..26].to_vec(),
    ] {
        let bytes = with_text(&data);
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.png",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        for command in [
            "exiftool -j -Title /in.png",
            "exiftool -Comment=changed -o /out.png /in.png",
        ] {
            let result = shell.exec(command).unwrap();
            assert_ne!(result.exit_code, 0, "{data:?}: {command}");
            assert!(result.stderr.contains("iTXt"), "{}", result.stderr);
        }
        assert!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).is_err()
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.png", &Default::default())).unwrap(),
            bytes
        );
    }
}

#[test]
fn png_compressed_itxt_expansion_is_bounded_before_publication() {
    // Recorded zlib stream for 4096 ASCII 'a' bytes.
    let mut payload = b"Title\0\x01\0\0\0".to_vec();
    payload.extend_from_slice(&[
        120, 156, 237, 193, 1, 13, 0, 0, 0, 194, 160, 172, 239, 95, 194, 30, 14, 40, 0, 0, 0, 224,
        221, 0, 239, 203, 16, 91,
    ]);
    let bytes = with_text(&payload);
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.png",
        &bytes,
        &Default::default(),
    ))
    .unwrap();
    for (limits, error) in [
        (
            safe_bash_rust::ShellLimits {
                max_input_bytes: 1024,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            safe_bash_rust::ShellLimits {
                max_memory_bytes: 65536,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
        (
            safe_bash_rust::ShellLimits {
                max_loop_iterations: 2,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
    ] {
        shell.set_limits(limits);
        for command in [
            "exiftool -Title /in.png",
            "exiftool -Comment=changed -o /out.png /in.png",
        ] {
            let failure = match shell.exec(command) {
                Err(error) => error,
                Ok(result) => {
                    assert_ne!(result.exit_code, 0);
                    result.stderr
                }
            };
            assert!(failure.contains(error), "{failure}");
        }
    }
    assert!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).is_err());
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.png", &Default::default())).unwrap(),
        bytes
    );
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_input_bytes: 4096,
        ..Default::default()
    });
    let result = shell.exec("exiftool -b -Title /in.png").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "a".repeat(4096));

    // The decoded-byte limit covers all chunks, even when duplicate tags would
    // otherwise overwrite one another in the result.
    let mut repeated = bytes[..33].to_vec();
    repeated.extend_from_slice(&bytes[33..45 + payload.len()]);
    repeated.extend_from_slice(&bytes[33..]);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/repeated.png",
        &repeated,
        &Default::default(),
    ))
    .unwrap();
    let error = shell.exec("exiftool -Title /repeated.png").unwrap_err();
    assert!(error.contains("maxInputBytes"), "{error}");
}
