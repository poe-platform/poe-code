use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const JPEG: &[u8] = include_bytes!("../fixtures/wpt-image-orientation/exif-orientation-1-ul.jpg");
const XMP: &[u8] = b"http://ns.adobe.com/xap/1.0/\0";

fn segments(bytes: &[u8]) -> (Vec<(u8, &[u8])>, &[u8]) {
    let mut parts = Vec::new();
    let mut at = 2;
    while bytes[at + 1] != 0xda {
        let end = at + 2 + u16::from_be_bytes(bytes[at + 2..at + 4].try_into().unwrap()) as usize;
        parts.push((bytes[at + 1], &bytes[at + 4..end]));
        at = end;
    }
    (parts, &bytes[at..])
}

#[test]
fn jpeg_xmp_title_recorded_write_and_neighboring_artist_control() {
    let fixture: serde_json::Value =
        serde_json::from_slice(include_bytes!("../fixtures/exiftool-jpeg-xmp.json")).unwrap();
    let jpeg = safe_bash_rust::commands::archive::base64_decode(fixture["jpeg"].as_str().unwrap())
        .unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let assignment = case["args"]
            .as_array()
            .unwrap()
            .iter()
            .map(|arg| format!("'{}'", arg.as_str().unwrap()))
            .collect::<Vec<_>>()
            .join(" ");
        let selected = case["tags"]
            .as_array()
            .unwrap()
            .iter()
            .map(|tag| format!("-{}", tag.as_str().unwrap()))
            .collect::<Vec<_>>()
            .join(" ");
        let expected = case["text"].as_str().unwrap();
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/photo.jpg",
            &jpeg,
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
            .exec(&format!(
                "exiftool -overwrite_original {assignment} /photo.jpg"
            ))
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{assignment}"
        );
        assert_eq!(result.stdout, case["stdout"].as_str().unwrap());
        let result = shell
            .exec(&format!("exiftool -s3 {selected} /photo.jpg"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, "")
        );
        let edited =
            run_fuse_future(read_fuse_file(&*fs, b"/photo.jpg", &Default::default())).unwrap();
        let (parts, scan) = segments(&edited);
        let (original, original_scan) = segments(&jpeg);
        assert_eq!(scan, original_scan);
        for part in original.iter().filter(|(marker, _)| *marker != 0xe1) {
            assert!(parts.contains(part), "unrelated JPEG segment lost");
        }
        let packets: Vec<_> = parts
            .iter()
            .filter_map(|(marker, payload)| {
                (*marker == 0xe1)
                    .then(|| payload.strip_prefix(XMP))
                    .flatten()
            })
            .collect();
        if assignment.contains("Title") {
            assert_eq!(packets.len(), 1);
            let packet = std::str::from_utf8(packets[0]).unwrap();
            assert!(packet.contains("http://purl.org/dc/elements/1.1/"));
            assert!(packet.contains("xml:lang=\"x-default\""));
            assert!(!packet.contains("<title>"));
        } else {
            assert!(packets.is_empty());
        }
        assert!(!edited.windows(9).any(|part| part == b"__EXIF__:"));
    }
}

fn with_xmp(packet: &str) -> Vec<u8> {
    let mut bytes = vec![255, 216, 255, 225];
    bytes.extend_from_slice(&((XMP.len() + packet.len() + 2) as u16).to_be_bytes());
    bytes.extend_from_slice(XMP);
    bytes.extend_from_slice(packet.as_bytes());
    bytes.extend_from_slice(&JPEG[2..]);
    bytes
}

#[test]
fn jpeg_xmp_title_preserves_languages_namespaces_and_unrelated_metadata() {
    for (attribute, property) in [
        (
            "",
            "<d:title><r:Alt><r:li xml:lang=\"fr\">été</r:li><r:li xml:lang=\"x-default\">old</r:li></r:Alt></d:title>",
        ),
        (
            "",
            "<d:title><r:Alt><r:li xml:lang=\"fr\">été</r:li></r:Alt></d:title>",
        ),
        ("", "<d:title><![CDATA[old & title]]></d:title>"),
        (" d:title=\"old &amp; title\"", ""),
        ("", ""),
    ] {
        let packet = format!(
            "<?xpacket begin=\"\u{feff}\"?><x:xmpmeta xmlns:x=\"adobe:ns:meta/\" xmlns:d=\"http://purl.org/dc/elements/1.1/\"><r:RDF xmlns:r=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\"><r:Description r:about=\"\"{attribute} xmlns:dc=\"urn:unrelated\"><!--keep--><dc:title>unrelated</dc:title>{property}<d:description>keep &amp; retain</d:description></r:Description></r:RDF></x:xmpmeta><?xpacket end=\"w\"?>"
        );
        let original = with_xmp(&packet);
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/photo.jpg",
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
        for value in ["New & 東京", "again", "again"] {
            let result = shell
                .exec(&format!(
                    "exiftool -overwrite_original '-Title={value}' /photo.jpg"
                ))
                .unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{property}"
            );
            let edited =
                run_fuse_future(read_fuse_file(&*fs, b"/photo.jpg", &Default::default())).unwrap();
            let (parts, scan) = segments(&edited);
            let (before, before_scan) = segments(&original);
            assert_eq!(scan, before_scan);
            let unchanged = |parts: Vec<(u8, &[u8])>| {
                parts
                    .into_iter()
                    .filter(|(marker, payload)| !(*marker == 0xe1 && payload.starts_with(XMP)))
                    .map(|(marker, payload)| (marker, payload.to_vec()))
                    .collect::<Vec<_>>()
            };
            assert_eq!(unchanged(parts.clone()), unchanged(before));
            let packets = parts
                .iter()
                .filter_map(|(_, payload)| payload.strip_prefix(XMP))
                .collect::<Vec<_>>();
            assert_eq!(packets.len(), 1);
            let packet = std::str::from_utf8(packets[0]).unwrap();
            assert!(packet.contains("<dc:title>unrelated</dc:title>"));
            assert!(packet.contains("<d:description>keep &amp; retain</d:description>"));
            assert!(packet.contains("<!--keep-->"));
            assert!(packet.contains("<?xpacket end=\"w\"?>"));
            if property.contains("été") {
                assert!(packet.contains("xml:lang=\"fr\">été</r:li>"));
            }
            assert_eq!(
                shell.exec("exiftool -s3 -Title /photo.jpg").unwrap().stdout,
                format!("{value}\n")
            );
            // A second identical edit must not grow metadata or add another packet.
            shell
                .exec(&format!(
                    "exiftool -overwrite_original '-Title={value}' /photo.jpg"
                ))
                .unwrap();
            assert_eq!(
                run_fuse_future(read_fuse_file(&*fs, b"/photo.jpg", &Default::default())).unwrap(),
                edited
            );
        }
        let result = shell
            .exec("exiftool -overwrite_original -Title= /photo.jpg")
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(
            shell.exec("exiftool -s3 -Title /photo.jpg").unwrap().stdout,
            ""
        );
        let edited =
            run_fuse_future(read_fuse_file(&*fs, b"/photo.jpg", &Default::default())).unwrap();
        assert!(String::from_utf8_lossy(&edited).contains("<dc:title>unrelated</dc:title>"));
    }
}

#[test]
fn jpeg_xmp_title_invalid_and_oversized_edits_never_publish() {
    let duplicate = "<r:RDF xmlns:r=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\" xmlns:d=\"http://purl.org/dc/elements/1.1/\"><r:Description><d:title>a</d:title><d:title>b</d:title></r:Description></r:RDF>";
    for (original, value) in [
        (with_xmp("<broken>"), "new".into()),
        (with_xmp(duplicate), "new".into()),
        (JPEG.to_vec(), "&".repeat(14000)),
        (JPEG.to_vec(), "x".repeat(66000)),
        (JPEG.to_vec(), "bad\u{1}".into()),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/photo.jpg",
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
        let namespace = shell.exec("ls -A /").unwrap().stdout;
        let result = shell
            .exec(&format!(
                "exiftool '-Title={value}' -Artist=Changed /photo.jpg"
            ))
            .unwrap();
        assert_ne!(result.exit_code, 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/photo.jpg", &Default::default())).unwrap(),
            original
        );
        assert_eq!(shell.exec("ls -A /").unwrap().stdout, namespace);
    }
}

#[test]
fn jpeg_xmp_title_limits_and_cancellation_leave_source_unchanged() {
    use safe_bash_rust::{CancellationToken, ShellLimits};
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/photo.jpg",
        JPEG,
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
    let namespace = shell.exec("ls -A /").unwrap().stdout;
    for (limits, message) in [
        (
            ShellLimits {
                max_memory_bytes: 65536,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
        (
            ShellLimits {
                max_output_bytes: JPEG.len(),
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_loop_iterations: 1,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
    ] {
        shell.set_limits(limits);
        let result = shell.exec("exiftool -Title=changed /photo.jpg");
        let error = match result {
            Ok(result) => {
                assert_ne!(result.exit_code, 0);
                result.stderr
            }
            Err(error) => error,
        };
        assert!(error.contains(message), "{error}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/photo.jpg", &Default::default())).unwrap(),
            JPEG
        );
        shell.set_limits(Default::default());
        assert_eq!(shell.exec("ls -A /").unwrap().stdout, namespace);
    }
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(
        shell
            .exec_cancellable(
                "exiftool -Title=changed /photo.jpg",
                Default::default(),
                cancel
            )
            .unwrap_err()
            .contains("cancelled")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(&*fs, b"/photo.jpg", &Default::default())).unwrap(),
        JPEG
    );
}
