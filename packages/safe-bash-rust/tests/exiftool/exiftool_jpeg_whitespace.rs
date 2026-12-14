use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellOptions, commands::archive::base64_decode,
};
use std::sync::Arc;

#[test]
fn jpeg_ascii_whitespace_matches_native_exiftool() {
    // Independently native-seeded JPEGs and recorded native outputs. Include
    // ImageDescription, which preserves trailing whitespace, and leading/internal spaces.
    let Value::Array(fixtures) = json::parse(
        include_bytes!("../fixtures/exiftool-jpeg-whitespace.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("expected whitespace fixtures");
    };
    let mut failures = Vec::new();
    for fixture in fixtures {
        let text = |key| {
            let Some(Value::String(value)) = fixture.get(key) else {
                panic!("{key}");
            };
            String::from_utf16(value).unwrap()
        };
        let tag = text("tag");
        let value = text("value");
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
        for (flags, expected) in [
            ("-b", "binary"),
            ("-s3", "text"),
            ("-n -s3", "text"),
            ("-j", "json"),
        ] {
            let result = shell
                .exec(&format!("exiftool {flags} -{tag} /photo.jpg"))
                .unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert!(!result.used_typescript_bridge);
            let actual = if flags == "-j" {
                let Value::Array(records) =
                    json::parse(result.stdout.as_bytes(), Default::default()).unwrap()
                else {
                    panic!("expected JSON records");
                };
                assert_eq!(records.len(), 1);
                records[0].get(&tag).unwrap().clone()
            } else {
                Value::String(result.stdout.encode_utf16().collect())
            };
            if Some(&actual) != fixture.get(expected) {
                failures.push(format!(
                    "{tag}={value:?} {flags}: {actual:?}, expected {:?}",
                    fixture.get(expected)
                ));
            }
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/photo.jpg", &Default::default())).unwrap(),
            bytes
        );
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
