use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellOptions, commands::archive::base64_decode,
};
use std::sync::Arc;

#[test]
fn jpeg_enum_print_conversion_matches_native_exiftool() {
    // JPEGs independently seeded by native ExifTool with -<Tag>#=<number>.
    // Labels are recorded native output; no reference tools run in this test.
    let Value::Array(fixtures) = json::parse(
        include_bytes!("../fixtures/exiftool-jpeg-enums.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("expected enum fixtures");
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
        let label = text("label");
        let number = fixture.get("number").unwrap();
        let Value::Number(n) = number else {
            panic!("expected enum number");
        };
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
            (format!("-s3 -{tag}"), format!("{label}\n")),
            (format!("-b -{tag}"), n.to_string()),
            (format!("-n -s3 -{tag}"), format!("{n}\n")),
            (format!("-s3 -{tag}#"), format!("{n}\n")),
        ] {
            let result = shell.exec(&format!("exiftool {flags} /photo.jpg")).unwrap();
            assert!(!result.used_typescript_bridge);
            if (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str(),
            ) != (0, expected.as_str(), "")
            {
                failures.push(format!(
                    "{tag}={n} {flags}: {result:?}, expected {expected:?}"
                ));
            }
        }
        for (flags, expected) in [
            (
                format!("-{tag}"),
                Value::String(label.encode_utf16().collect()),
            ),
            (format!("-n -{tag}"), number.clone()),
            (format!("-{tag}#"), number.clone()),
        ] {
            let result = shell
                .exec(&format!("exiftool -j {flags} /photo.jpg"))
                .unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert!(!result.used_typescript_bridge);
            let Value::Array(records) =
                json::parse(result.stdout.as_bytes(), Default::default()).unwrap()
            else {
                panic!("expected JSON records");
            };
            assert_eq!(records.len(), 1);
            if records[0].get(&tag) != Some(&expected) {
                failures.push(format!(
                    "{tag}={n} -j {flags}: {records:?}, expected {expected:?}"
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

#[test]
fn jpeg_numeric_selectors_only_disable_conversion_for_the_selected_tag() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/photo.jpg",
        include_bytes!("../fixtures/wpt-image-orientation/exif-orientation-1-ul.jpg"),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("exiftool -overwrite_original -Orientation#=6 -ResolutionUnit#=2 /photo.jpg")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    for (flags, expected) in [
        ("-Orientation# -ResolutionUnit", "6\ninches\n"),
        ("-Orientation -ResolutionUnit#", "Rotate 90 CW\n2\n"),
        ("-n -Orientation -ResolutionUnit", "6\n2\n"),
        ("-b -Orientation -ResolutionUnit", "62"),
    ] {
        let result = shell
            .exec(&format!("exiftool -s3 {flags} /photo.jpg"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{flags}"
        );
        assert!(!result.used_typescript_bridge);
    }
    for (flags, orientation, unit) in [
        ("", "\"Rotate 90 CW\"", "\"inches\""),
        ("-n", "6", "2"),
        ("-Orientation# -ResolutionUnit", "6", "\"inches\""),
        ("-Orientation -ResolutionUnit#", "\"Rotate 90 CW\"", "2"),
        (
            "-FileSize# -Orientation -ResolutionUnit",
            "\"Rotate 90 CW\"",
            "\"inches\"",
        ),
    ] {
        let result = shell
            .exec(&format!("exiftool -j {flags} /photo.jpg"))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert!(!result.used_typescript_bridge);
        let Value::Array(records) =
            json::parse(result.stdout.as_bytes(), Default::default()).unwrap()
        else {
            panic!("expected JSON records");
        };
        assert_eq!(records.len(), 1);
        for (tag, expected) in [("Orientation", orientation), ("ResolutionUnit", unit)] {
            assert_eq!(
                records[0].get(tag),
                Some(&json::parse(expected.as_bytes(), Default::default()).unwrap()),
                "{flags} {tag}"
            );
        }
    }
}
