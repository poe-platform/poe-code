use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions, commands::archive::base64_decode,
};
use std::sync::Arc;

fn recorded_png() -> Vec<u8> {
    // ExifTool 13.59, commit 2200871d9cef988051d2a99d67df3bda6cbb30a8:
    // -j -n -ImageWidth -Title -Orientation => ImageWidth: 16, Orientation: 6.
    // The original tool returned the same values for both TIFF byte orders.
    base64_decode("iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAGmVYSWZJSSoACAAAAAEAEgEDAAEAAAAGAAAAAAAAALdIESkAAAAGYktHRAD/AP8A/6C9p5MAAAAlSURBVDiNY2AYaMAIY/xnYPhPQCEjNnEmSl0wasBgMGAUDAYAADJTAhB4OsMeAAAAAElFTkSuQmCC").unwrap()
}

fn chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut bytes = (data.len() as u32).to_be_bytes().to_vec();
    bytes.extend(kind);
    bytes.extend(data);
    bytes.extend(safe_bash_checksum_engine::crc32(&bytes[4..], 0).to_be_bytes());
    bytes
}

#[test]
fn png_exif_reads_recorded_orientation_and_unrelated_tags_in_both_byte_orders() {
    let little = recorded_png();
    let mut big = little.clone();
    big.splice(
        33..71,
        chunk(
            b"eXIf",
            b"MM\0\x2a\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0",
        ),
    );
    let mut plain = little.clone();
    plain.drain(33..71);
    for (png, orientation) in [(little, Some(6)), (big, Some(6)), (plain, None)] {
        for with_title in [false, true] {
            let mut png = png.clone();
            if with_title {
                png.splice(33..33, chunk(b"tEXt", b"Title\0hello"));
            }
            let fs = Arc::new(MemoryVfs::new().fuse());
            run_fuse_future(write_fuse_file(&*fs, b"/in.png", &png, &Default::default())).unwrap();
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
            let mut expected = serde_json::json!({"SourceFile": "/in.png", "ImageWidth": 16});
            if let Some(value) = orientation {
                expected["Orientation"] = value.into();
            }
            if with_title {
                expected["Title"] = "hello".into();
            }
            assert_eq!(
                serde_json::from_str::<serde_json::Value>(&result.stdout).unwrap(),
                serde_json::json!([expected])
            );
            let result = shell.exec("exiftool -s3 -ImageWidth /in.png").unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "16\n", "")
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&*fs, b"/in.png", &Default::default())).unwrap(),
                png
            );
        }
    }
}

#[test]
fn png_exif_reads_reject_out_of_bounds_directories_and_values() {
    let original = recorded_png();
    for (offset, replacement) in [
        (4, [255, 255, 255, 255]),  // IFD offset outside the chunk.
        (8, [255, 255, 0x12, 1]),   // IFD count exceeds the chunk.
        (14, [255, 255, 255, 255]), // Orientation value count exceeds the chunk.
    ] {
        let mut tiff = original[41..67].to_vec();
        tiff[offset..offset + 4].copy_from_slice(&replacement);
        let mut png = original.clone();
        png.splice(33..71, chunk(b"eXIf", &tiff));
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(&*fs, b"/in.png", &png, &Default::default())).unwrap();
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell.exec("exiftool -s3 -Orientation /in.png").unwrap();
        assert_eq!(result.exit_code, 1);
        assert!(result.stdout.is_empty());
        assert!(result.stderr.contains("EXIF"), "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/in.png", &Default::default())).unwrap(),
            png
        );
    }
}

#[test]
fn png_exif_reads_obey_input_work_and_memory_limits() {
    let png = recorded_png();
    for (limits, error) in [
        (
            ShellLimits {
                max_input_bytes: png.len() - 1,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_loop_iterations: 1,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
        (
            ShellLimits {
                max_memory_bytes: 512,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(&*fs, b"/in.png", &png, &Default::default())).unwrap();
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.set_limits(limits);
        let diagnostic = match shell.exec("exiftool -s3 -Orientation /in.png") {
            Ok(result) => {
                assert_ne!(result.exit_code, 0);
                assert!(!result.used_typescript_bridge);
                result.stderr
            }
            Err(error) => error,
        };
        assert!(diagnostic.contains(error), "{diagnostic}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/in.png", &Default::default())).unwrap(),
            png
        );
    }
}
