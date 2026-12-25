use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellOptions, commands::archive::base64_decode,
};
use std::sync::Arc;

fn recorded_png() -> Vec<u8> {
    // Original ExifTool 13.59, commit 2200871d9cef988051d2a99d67df3bda6cbb30a8:
    // -j -n -ImageWidth -Title -Orientation => ImageWidth: 16, no Title.
    // -j -Title-fr => Title-fr: "Bonjour". The translated keyword is "Titre".
    base64_decode("iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAGGlUWHRUaXRsZQAAAGZyAFRpdHJlAEJvbmpvdXJ3Xey1AAAABmJLR0QA/wD/AP+gvaeTAAAAJUlEQVQ4jWNgGGjACGP8Z2D4T0AhIzZxJkpdMGrAYDBgFAwGAAAyUwIQeDrDHgAAAABJRU5ErkJggg==").unwrap()
}

fn with_language(language: &str) -> Vec<u8> {
    let mut png = recorded_png();
    let translated = if language.is_empty() { "" } else { "Titre" };
    let data = format!("Title\0\0\0{language}\0{translated}\0Bonjour");
    let mut chunk = (data.len() as u32).to_be_bytes().to_vec();
    chunk.extend(b"iTXt");
    chunk.extend(data.as_bytes());
    chunk.extend(terminal_png_rust::png::crc32(&chunk[4..]).to_be_bytes());
    png.splice(33..69, chunk);
    png
}

#[test]
fn png_language_selection_matches_recorded_native_output() {
    // Neighboring controls and case normalization cross-read with the same reference.
    for (png, selector, key) in [
        (recorded_png(), "-Title-fr", "Title-fr"),
        (with_language(""), "-Title", "Title"),
        (with_language("FR-ca"), "-title-FR-ca", "Title-fr-CA"),
        (
            with_language("x-default"),
            "-Title-x-default",
            "Title-x-default",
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
        for flags in ["-ImageWidth -Title -Orientation", selector, ""] {
            let result = shell
                .exec(&format!("exiftool -j -n {flags} /in.png"))
                .unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert!(!result.used_typescript_bridge);
            let records: serde_json::Value = serde_json::from_str(&result.stdout).unwrap();
            let record = &records[0];
            if flags == "-ImageWidth -Title -Orientation" {
                let mut expected = serde_json::json!({"SourceFile": "/in.png", "ImageWidth": 16});
                if key == "Title" {
                    expected["Title"] = "Bonjour".into();
                }
                assert_eq!(*record, expected);
            } else {
                assert_eq!(record[key], "Bonjour");
                if key != "Title" {
                    assert!(record.get("Title").is_none());
                }
            }
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/in.png", &Default::default())).unwrap(),
            png
        );
    }
}

#[test]
fn png_language_chunk_is_preserved_by_unqualified_edits() {
    let png = recorded_png();
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(&*fs, b"/in.png", &png, &Default::default())).unwrap();
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for assignment in ["-Author=Alice", "-Title=Hello", "-Title="] {
        let result = shell
            .exec(&format!(
                "exiftool {assignment} -overwrite_original /in.png"
            ))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert!(!result.used_typescript_bridge);
        let edited =
            run_fuse_future(read_fuse_file(&*fs, b"/in.png", &Default::default())).unwrap();
        // Inspect the bytes independently: preserve the entire original iTXt chunk,
        // including its language, translated keyword, value and CRC.
        assert!(edited.windows(36).any(|chunk| chunk == &png[33..69]));
        let result = shell.exec("exiftool -s3 -Title-fr /in.png").unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "Bonjour\n", "")
        );
    }
}

#[test]
fn png_language_edits_preserve_publication_and_execution_guards() {
    use safe_bash_rust::{CancellationToken, ShellLimits};

    let png = recorded_png();
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(&*fs, b"/in.png", &png, &Default::default())).unwrap();
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/out.png",
        b"existing",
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
        .exec("exiftool -Title=Hello -o /out.png /in.png")
        .unwrap();
    assert_ne!(result.exit_code, 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(&*fs, b"/out.png", &Default::default())).unwrap(),
        b"existing"
    );

    for selector in ["-Title-fr", ""] {
        let result = shell
            .exec(&format!(
                "exiftool -tagsFromFile /in.png {selector} -o /copy.png /in.png"
            ))
            .unwrap();
        assert_ne!(
            result.exit_code, 0,
            "unsupported language copies must not succeed"
        );
        assert!(result.stderr.contains("Title-fr"), "{}", result.stderr);
        assert!(run_fuse_future(read_fuse_file(&*fs, b"/copy.png", &Default::default())).is_err());
    }

    for limits in [
        ShellLimits {
            max_input_bytes: png.len() - 1,
            ..Default::default()
        },
        ShellLimits {
            max_output_bytes: png.len(),
            ..Default::default()
        },
        ShellLimits {
            max_memory_bytes: 1,
            ..Default::default()
        },
        ShellLimits {
            max_loop_iterations: 1,
            ..Default::default()
        },
    ] {
        shell.set_limits(limits);
        if let Ok(result) = shell.exec("exiftool -Title=Hello -overwrite_original /in.png") {
            assert_ne!(result.exit_code, 0);
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/in.png", &Default::default())).unwrap(),
            png
        );
    }
    shell.set_limits(Default::default());
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(
        shell
            .exec_cancellable(
                "exiftool -Title=Hello -overwrite_original /in.png",
                Default::default(),
                cancel
            )
            .unwrap_err()
            .contains("cancelled")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(&*fs, b"/in.png", &Default::default())).unwrap(),
        png
    );
}
