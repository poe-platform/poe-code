use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions, commands::archive::base64_decode,
};
use std::sync::Arc;

fn recorded_png() -> Vec<u8> {
    // Original ExifTool 13.59 (2200871d9cef988051d2a99d67df3bda6cbb30a8):
    // -j -n -ImageWidth -Title -Orientation => ImageWidth: 16, Title: "hello".
    base64_decode("iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAFHpUWHRUaXRsZQAAeJzLSM3JyQcABiwCFQd0PbkAAAAGYktHRAD/AP8A/6C9p5MAAAAlSURBVDiNY2AYaMAIY/xnYPhPQCEjNnEmSl0wasBgMGAUDAYAADJTAhB4OsMeAAAAAElFTkSuQmCC").unwrap()
}

fn with_text(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut png = recorded_png();
    let mut chunk = (data.len() as u32).to_be_bytes().to_vec();
    chunk.extend(kind);
    chunk.extend(data);
    chunk.extend(terminal_png_rust::png::crc32(&chunk[4..]).to_be_bytes());
    png.splice(33..65, chunk);
    png
}

#[test]
fn png_compressed_text_matches_recorded_native_output() {
    for png in [recorded_png(), with_text(b"tEXt", b"Title\0hello")] {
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
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&result.stdout).unwrap(),
            serde_json::json!([{"SourceFile": "/in.png", "ImageWidth": 16, "Title": "hello"}])
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/in.png", &Default::default())).unwrap(),
            png
        );
    }
}

#[test]
fn png_compressed_text_decodes_latin1_and_preserves_unrelated_chunks_when_edited() {
    // RFC 1950 stream for Latin-1 bytes, including C1 and upper Latin-1 characters.
    let mut text = b"Title\0\0".to_vec();
    text.extend([
        120, 156, 75, 78, 76, 123, 169, 208, 240, 31, 0, 13, 3, 3, 179,
    ]);
    let png = with_text(b"zTXt", &text);
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(&*fs, b"/in.png", &png, &Default::default())).unwrap();
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("exiftool -s3 -Title /in.png").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "café \u{80}ÿ\n", "")
    );
    let result = shell
        .exec("exiftool -Author=someone -o /out.png /in.png")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let edited = run_fuse_future(read_fuse_file(&*fs, b"/out.png", &Default::default())).unwrap();
    // Inspect chunks independently; the original compressed title is unchanged.
    let mut chunks = &edited[8..];
    let mut title = None;
    let mut author = None;
    while !chunks.is_empty() {
        let size = u32::from_be_bytes(chunks[..4].try_into().unwrap()) as usize;
        match &chunks[4..8] {
            b"zTXt" => title = Some(&chunks[8..8 + size]),
            b"tEXt" => author = Some(&chunks[8..8 + size]),
            _ => {}
        }
        chunks = &chunks[size + 12..];
    }
    assert_eq!(title, Some(text.as_slice()));
    assert_eq!(author, Some(b"Author\0someone".as_slice()));
    assert_eq!(
        run_fuse_future(read_fuse_file(&*fs, b"/in.png", &Default::default())).unwrap(),
        png
    );
}

#[test]
fn png_invalid_compressed_text_never_publishes_an_edit() {
    let valid = b"Title\0\0\x78\x9c\xcb\x48\xcd\xc9\xc9\x07\0\x06\x2c\x02\x15";
    let mut malformed = vec![b"Title\0".to_vec(), b"Title\0\x01".to_vec()];
    for position in [7, 8, 9, valid.len() - 1] {
        let mut data = valid.to_vec();
        data[position] ^= 255;
        malformed.push(data);
    }
    malformed.push(valid[..valid.len() - 1].to_vec());
    let mut trailing = valid.to_vec();
    trailing.insert(valid.len() - 4, 0);
    malformed.push(trailing);
    for data in malformed {
        let png = with_text(b"zTXt", &data);
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(&*fs, b"/in.png", &png, &Default::default())).unwrap();
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for command in [
            "exiftool -Title /in.png",
            "exiftool -Author=someone -o /out.png /in.png",
        ] {
            let result = shell.exec(command).unwrap();
            assert_ne!(result.exit_code, 0, "{data:?}");
            assert!(!result.stderr.is_empty());
        }
        assert!(run_fuse_future(read_fuse_file(&*fs, b"/out.png", &Default::default())).is_err());
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/in.png", &Default::default())).unwrap(),
            png
        );
    }
}

#[test]
fn png_compressed_text_obeys_byte_memory_and_work_limits() {
    let mut text = b"Title\0\0".to_vec();
    // 4096 'A' bytes, compressed independently with zlib.
    text.extend([
        120, 156, 237, 193, 1, 13, 0, 0, 0, 194, 160, 108, 239, 95, 202, 30, 14, 40, 0, 0, 0, 160,
        115, 3, 255, 173, 16, 61,
    ]);
    let png = with_text(b"zTXt", &text);
    let mut repeated = png.clone();
    repeated.splice(33..33, png[33..33 + text.len() + 12].iter().copied());
    for (input, limits, message) in [
        (
            &png,
            ShellLimits {
                max_input_bytes: 1024,
                ..Default::default()
            },
            "inflated data exceeds input limit",
        ),
        (
            &repeated,
            ShellLimits {
                max_input_bytes: 6000,
                ..Default::default()
            },
            "inflated data exceeds input limit",
        ),
        (
            &png,
            ShellLimits {
                max_memory_bytes: 128 * 1024,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
        (
            &png,
            ShellLimits {
                max_loop_iterations: 2,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/in.png",
            input,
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
        for command in [
            "exiftool -Title /in.png",
            "exiftool -Author=someone -o /out.png /in.png",
        ] {
            let diagnostic = match shell.exec(command) {
                Ok(result) => {
                    assert_ne!(result.exit_code, 0);
                    result.stderr
                }
                Err(error) => error,
            };
            assert!(diagnostic.contains(message), "{diagnostic}");
        }
        assert!(run_fuse_future(read_fuse_file(&*fs, b"/out.png", &Default::default())).is_err());
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/in.png", &Default::default())).unwrap(),
            *input
        );
    }

    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(&*fs, b"/in.png", &png, &Default::default())).unwrap();
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_memory_bytes: 280_000,
        ..Default::default()
    });
    let single = shell.exec("exiftool -s3 -Title /in.png").unwrap();
    assert_eq!(single.exit_code, 0, "{}", single.stderr);
    assert_eq!(single.stdout, format!("{}\n", "A".repeat(4096)));
    let multiple = shell.exec("exiftool -s3 -Title /in.png /in.png").unwrap();
    assert_ne!(multiple.exit_code, 0);
    assert!(
        multiple
            .stderr
            .contains("inflated data exceeds input limit"),
        "{}",
        multiple.stderr
    );
}
