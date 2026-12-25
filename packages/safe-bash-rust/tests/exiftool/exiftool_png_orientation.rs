use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellOptions, commands::archive::base64_decode,
};
use std::sync::Arc;

const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAABmJLR0QA/wD/AP+gvaeTAAAAJUlEQVQ4jWNgGGjACGP8Z2D4T0AhIzZxJkpdMGrAYDBgFAwGAAAyUwIQeDrDHgAAAABJRU5ErkJggg==";

fn chunks(bytes: &[u8]) -> Vec<&[u8]> {
    assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");
    let mut rest = &bytes[8..];
    let mut chunks = Vec::new();
    while !rest.is_empty() {
        let length = u32::from_be_bytes(rest[..4].try_into().unwrap()) as usize;
        let (chunk, next) = rest.split_at(length + 12);
        assert_eq!(
            safe_bash_checksum_engine::crc32(&chunk[4..length + 8], 0),
            u32::from_be_bytes(chunk[length + 8..].try_into().unwrap())
        );
        chunks.push(chunk);
        rest = next;
    }
    chunks
}

#[test]
fn png_orientation_writes_real_exif_and_preserves_raster() {
    let original = base64_decode(PNG).unwrap();
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/in.png",
        &original,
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
        .exec("exiftool -overwrite_original -n -Orientation=6 /in.png")
        .unwrap();
    // Recorded from ExifTool 13.59, commit 2200871d9cef988051d2a99d67df3bda6cbb30a8.
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "    1 image files updated\n", "")
    );
    assert!(!result.used_typescript_bridge);
    let edited = run_fuse_future(read_fuse_file(&*fs, b"/in.png", &Default::default())).unwrap();
    let parts = chunks(&edited);
    assert_eq!(
        parts
            .iter()
            .copied()
            .filter(|c| &c[4..8] != b"eXIf")
            .collect::<Vec<_>>(),
        chunks(&original)
    );
    let exif = parts
        .iter()
        .filter(|c| &c[4..8] == b"eXIf")
        .collect::<Vec<_>>();
    assert_eq!(exif.len(), 1);
    // Independently decode the standard TIFF SHORT field, not the command's reader.
    let tiff = &exif[0][8..exif[0].len() - 4];
    assert_eq!(&tiff[..4], b"II\x2a\0");
    let at = u32::from_le_bytes(tiff[4..8].try_into().unwrap()) as usize;
    assert_eq!(u16::from_le_bytes(tiff[at..at + 2].try_into().unwrap()), 1);
    assert_eq!(
        &tiff[at + 2..at + 14],
        &[0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0]
    );
    for (flags, expected) in [("-n -s3", "6\n"), ("-s3", "Rotate 90 CW\n"), ("-b", "6")] {
        let result = shell
            .exec(&format!("exiftool {flags} -Orientation /in.png"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, "")
        );
    }
}

#[test]
fn png_orientation_edits_native_exif_in_both_byte_orders_without_metadata_loss() {
    let fixtures: serde_json::Value =
        serde_json::from_str(include_str!("../fixtures/exiftool-png-orientation.json")).unwrap();
    for fixture in fixtures["cases"].as_array().unwrap() {
        let original = base64_decode(fixture["png"].as_str().unwrap()).unwrap();
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/in.png",
            &original,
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
        let original_chunks = chunks(&original);
        let old_exif = original_chunks
            .iter()
            .find(|c| &c[4..8] == b"eXIf")
            .unwrap();
        let old_tiff = &old_exif[8..old_exif.len() - 4];
        let mut length = None;
        for write in [
            "-n -Orientation=6",
            "'-Orientation=Rotate 90 CW'",
            "-Orientation#=6",
        ] {
            let result = shell
                .exec(&format!("exiftool -overwrite_original {write} /in.png"))
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, fixture["write_stdout"].as_str().unwrap(), "")
            );
            assert!(!result.used_typescript_bridge);
            let edited =
                run_fuse_future(read_fuse_file(&*fs, b"/in.png", &Default::default())).unwrap();
            if let Some(length) = length {
                assert_eq!(edited.len(), length);
            }
            length = Some(edited.len());
            let parts = chunks(&edited);
            assert_eq!(
                parts
                    .iter()
                    .copied()
                    .filter(|c| &c[4..8] != b"eXIf")
                    .collect::<Vec<_>>(),
                original_chunks
                    .iter()
                    .copied()
                    .filter(|c| &c[4..8] != b"eXIf")
                    .collect::<Vec<_>>()
            );
            let exif = parts.iter().find(|c| &c[4..8] == b"eXIf").unwrap();
            let tiff = &exif[8..exif.len() - 4];
            assert_eq!(&tiff[..4], &old_tiff[..4]);
            // GPS IFD, its pointers/data, unknown tags and original payload offsets survive.
            assert_eq!(&tiff[8..old_tiff.len()], &old_tiff[8..]);
            for read in fixture["reads"].as_array().unwrap() {
                let result = shell
                    .exec(&format!(
                        "exiftool {} /in.png",
                        read["flags"].as_str().unwrap()
                    ))
                    .unwrap();
                assert_eq!(
                    (
                        result.exit_code,
                        result.stdout.as_str(),
                        result.stderr.as_str()
                    ),
                    (0, read["stdout"].as_str().unwrap(), "")
                );
            }
            let result = shell.exec("exiftool -j -n -Orientation /in.png").unwrap();
            let records: serde_json::Value = serde_json::from_str(&result.stdout).unwrap();
            assert_eq!(records[0]["Orientation"], 6);
        }
        for (flags, expected) in [
            ("-n -Orientation-=1", "6\n"),
            ("-n -Orientation-=6", ""),
            ("-Orientation=", ""),
        ] {
            let result = shell
                .exec(&format!("exiftool -overwrite_original {flags} /in.png"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(
                shell
                    .exec("exiftool -s3 -n -Orientation /in.png")
                    .unwrap()
                    .stdout,
                expected
            );
            assert_eq!(
                shell
                    .exec("exiftool -s3 -Artist -Title /in.png")
                    .unwrap()
                    .stdout,
                "Retained Artist\nRetained Title\n"
            );
        }
    }
}

#[test]
fn png_orientation_failure_does_not_publish_or_create_backup() {
    use safe_bash_rust::ShellLimits;
    let original = base64_decode(PNG).unwrap();
    for (flags, limits, error) in [
        (
            "-n -Orientation=9",
            ShellLimits::default(),
            "Invalid EXIF orientation",
        ),
        (
            "-n -Orientation=6",
            ShellLimits {
                max_output_bytes: original.len() + 20,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            "-n -Orientation=6",
            ShellLimits {
                max_loop_iterations: 2,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
        (
            "-n -Orientation=6",
            ShellLimits {
                max_memory_bytes: 1024,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/in.png",
            &original,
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
        shell.set_limits(limits);
        let result = shell.exec(&format!("exiftool {flags} /in.png"));
        let message = match result {
            Ok(result) => {
                assert_ne!(result.exit_code, 0);
                result.stderr
            }
            Err(message) => message,
        };
        assert!(message.contains(error), "{message}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/in.png", &Default::default())).unwrap(),
            original
        );
        assert!(
            run_fuse_future(read_fuse_file(
                &*fs,
                b"/in.png_original",
                &Default::default()
            ))
            .is_err()
        );
    }
}

#[test]
fn png_orientation_rejects_malformed_exif_without_changing_the_file() {
    let original = base64_decode(PNG).unwrap();
    let fixtures: serde_json::Value =
        serde_json::from_str(include_str!("../fixtures/exiftool-png-orientation.json")).unwrap();
    let seeded = base64_decode(fixtures["cases"][0]["png"].as_str().unwrap()).unwrap();
    let parts = chunks(&seeded);
    let exif = parts.iter().find(|c| &c[4..8] == b"eXIf").unwrap();
    let mut duplicate = seeded.clone();
    duplicate.splice(33..33, exif.iter().copied());
    let mut bad_crc = seeded.clone();
    bad_crc[33 + 8] ^= 1;
    let data = b"invalid TIFF";
    let mut invalid_exif = (data.len() as u32).to_be_bytes().to_vec();
    invalid_exif.extend_from_slice(b"eXIf");
    invalid_exif.extend_from_slice(data);
    invalid_exif
        .extend_from_slice(&safe_bash_checksum_engine::crc32(&invalid_exif[4..], 0).to_be_bytes());
    let mut malformed = original.clone();
    malformed.splice(33..33, invalid_exif);
    for (bytes, error) in [
        (duplicate, "Multiple PNG eXIf"),
        (bad_crc, "PNG CRC mismatch"),
        (malformed, "Invalid EXIF byte order"),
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
            .exec("exiftool -overwrite_original -n -Orientation=6 /in.png")
            .unwrap();
        assert_eq!(result.exit_code, 1);
        assert!(result.stderr.contains(error), "{}", result.stderr);
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/in.png", &Default::default())).unwrap(),
            bytes
        );
    }
}

#[path = "../support/fresh_fuse.rs"]
mod fresh_fuse;

#[test]
fn png_orientation_obeys_conditional_publication_and_cancellation() {
    use safe_bash_rust::CancellationToken;
    use safe_bash_rust::vfs::fuse::FuseFileSystem;
    for change in ["guard", "publication", "cancelled"] {
        let original = base64_decode(PNG).unwrap();
        let inner = MemoryVfs::new().fuse();
        run_fuse_future(write_fuse_file(
            &inner,
            b"/in.png",
            &original,
            &Default::default(),
        ))
        .unwrap();
        let input = inner
            .lookup(inner.root(), b"in.png", &Default::default())
            .unwrap();
        let fs = Arc::new(fresh_fuse::FreshFs::new(inner, input.ino));
        let mut changed = original.clone();
        changed[0] ^= 1;
        match change {
            "guard" => *fs.mutate_on_guard.lock().unwrap() = Some(changed.clone()),
            "publication" => *fs.mutate_on_publish.lock().unwrap() = Some(changed.clone()),
            _ => {}
        }
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let token = CancellationToken::new();
        if change == "cancelled" {
            token.cancel();
        }
        let result = shell.exec_cancellable(
            "exiftool -overwrite_original -n -Orientation=6 /in.png",
            Default::default(),
            token,
        );
        let error = match result {
            Ok(result) => {
                assert_ne!(result.exit_code, 0);
                result.stderr
            }
            Err(error) => error,
        };
        assert!(
            error.contains(if change == "cancelled" {
                "cancelled"
            } else {
                "EAGAIN:"
            }),
            "{error}"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.inner, b"/in.png", &Default::default())).unwrap(),
            if change == "cancelled" {
                original
            } else {
                changed
            }
        );
        fs.inner.forget(fs.input, 1).unwrap();
    }
}
