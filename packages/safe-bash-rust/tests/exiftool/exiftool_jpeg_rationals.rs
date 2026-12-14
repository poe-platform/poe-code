use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellOptions, commands::archive::base64_decode,
};
use std::sync::Arc;

#[test]
fn jpeg_rational_resolution_matches_native_exiftool() {
    // Recorded with ExifTool 13.44 after clearing metadata, then setting
    // -ExifByteOrder=II|MM -XResolution=<input> -YResolution=<input>.
    // All text and JSON modes below were independently checked on each JPEG.
    // No reference tools or host filesystem writes run in this test.
    let Value::Array(fixtures) = json::parse(
        include_bytes!("../fixtures/exiftool-jpeg-rationals.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("expected rational fixtures");
    };
    let mut failures = Vec::new();
    for fixture in fixtures {
        let text = |key| {
            let Some(Value::String(value)) = fixture.get(key) else {
                panic!("expected {key} string");
            };
            String::from_utf16(value).unwrap()
        };
        let case = format!("{} {}", text("byteOrder"), text("input"));
        let expected = text("text");
        let number = fixture.get("number").unwrap();
        assert!(matches!(number, Value::Number(_)));
        let bytes = base64_decode(&text("jpeg")).unwrap();
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/photo.jpg",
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
        for tag in ["XResolution", "YResolution"] {
            for (flags, expected) in [
                (format!("-s3 -{tag}"), format!("{expected}\n")),
                (format!("-n -s3 -{tag}"), format!("{expected}\n")),
                (format!("-s3 -{tag}#"), format!("{expected}\n")),
                (format!("-b -{tag}"), expected.clone()),
            ] {
                let result = shell.exec(&format!("exiftool {flags} /photo.jpg")).unwrap();
                assert!(!result.used_typescript_bridge);
                assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
                if result.stdout != expected {
                    failures.push(format!(
                        "{case} {flags}: {:?}, expected {expected:?}",
                        result.stdout
                    ));
                }
            }
            for flags in [format!("-{tag}"), format!("-n -{tag}"), format!("-{tag}#")] {
                let result = shell
                    .exec(&format!("exiftool -j {flags} /photo.jpg"))
                    .unwrap();
                assert!(!result.used_typescript_bridge);
                assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
                let Value::Array(records) =
                    json::parse(result.stdout.as_bytes(), Default::default()).unwrap()
                else {
                    panic!("expected JSON records");
                };
                assert_eq!(records.len(), 1);
                if records[0].get(tag) != Some(number) {
                    failures.push(format!(
                        "{case} -j {flags}: {:?}, expected {number:?}",
                        records[0].get(tag)
                    ));
                }
            }
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/photo.jpg", &Default::default())).unwrap(),
            bytes,
            "reads must preserve JPEG bytes: {case}"
        );
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
