use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn stream(data: &[u8], fields: &str) -> Vec<u8> {
    let mut body = format!("<< /Length {} {fields} >>\nstream\n", data.len()).into_bytes();
    body.extend_from_slice(data);
    body.extend_from_slice(b"\nendstream");
    body
}

fn document(paint: &[u8], compressed: bool, resources: bool) -> Vec<u8> {
    let content = if compressed {
        stream(
            &terminal_png_rust::png::deflate(paint),
            "/Filter /FlateDecode",
        )
    } else {
        stream(paint, "")
    };
    let mut bodies = vec![
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
        format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << {} >> >>",
            if resources { "/XObject << /Fm 5 0 R /Im 6 0 R >>" } else { "" }).into_bytes(),
        content,
    ];
    if resources {
        bodies.push(stream(
            &terminal_png_rust::png::deflate(b"0 1 0 rg 0 0 5 5 re f"),
            "/Type /XObject /Subtype /Form /BBox [0 0 5 5] /Filter /FlateDecode /Resources << >>",
        ));
        bodies.push(stream(
            &[0, 255, 128],
            "/Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray /Filter /RunLengthDecode",
        ));
    }
    let mut bytes = b"%PDF-1.4\n".to_vec();
    let mut offsets = Vec::new();
    for (i, body) in bodies.iter().enumerate() {
        offsets.push(bytes.len());
        bytes.extend_from_slice(format!("{} 0 obj\n", i + 1).as_bytes());
        bytes.extend_from_slice(body);
        bytes.extend_from_slice(b"\nendobj\n");
    }
    let xref = bytes.len();
    let size = bodies.len() + 1;
    bytes.extend_from_slice(format!("xref\n0 {size}\n0000000000 65535 f \n").as_bytes());
    for offset in offsets {
        bytes.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    bytes.extend_from_slice(
        format!("trailer << /Size {size} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n").as_bytes(),
    );
    bytes
}

#[test]
fn layers_honor_stream_policy_and_option_order_for_new_content() {
    // The TypeScript QPDF contract retains generated Flate content in preserve
    // mode. Both uncompress spellings decode it; the last stream option wins.
    for compressed in [false, true] {
        for layer in ["overlay", "underlay"] {
            let fs = Arc::new(MemoryVfs::new());
            for (path, paint) in [
                (b"/target".as_slice(), b"0 0 1 rg 0 0 10 10 re f".as_slice()),
                (
                    b"/source".as_slice(),
                    b"1 0 0 rg 20 20 10 10 re f".as_slice(),
                ),
            ] {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    path,
                    &document(paint, compressed, false),
                    &Default::default(),
                ))
                .unwrap();
            }
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            for (flags, filtered) in [
                ("--stream-data=uncompress", false),
                ("--compress-streams=n", false),
                ("--stream-data=compress --stream-data=uncompress", false),
                ("--stream-data=preserve --compress-streams=n", false),
                ("--stream-data=uncompress --normalize-content=n", false),
                (
                    "--stream-data=uncompress --flatten-rotation --rotate=90:1",
                    false,
                ),
                ("", true),
                ("--stream-data=preserve", true),
                ("--stream-data=uncompress --stream-data=preserve", true),
                ("--compress-streams=n --compress-streams=y", true),
            ] {
                for before in [false, true] {
                    let command = if before {
                        format!("qpdf {flags} target --{layer} source -- out")
                    } else {
                        format!("qpdf target --{layer} source -- out {flags}")
                    };
                    let result = shell.exec(&command).unwrap();
                    assert_eq!(
                        (result.exit_code, result.stderr.as_str()),
                        (0, ""),
                        "{command}"
                    );
                    let dictionary = shell.exec("qpdf out --show-object=4").unwrap();
                    assert_eq!(dictionary.exit_code, 0, "{}", dictionary.stderr);
                    assert_eq!(
                        dictionary.stdout.contains("/Filter /FlateDecode"),
                        filtered,
                        "{command}: {}",
                        dictionary.stdout
                    );
                    let content = shell
                        .exec("qpdf out --show-object=4 --filtered-stream-data")
                        .unwrap();
                    assert_eq!(content.exit_code, 0, "{}", content.stderr);
                    let target = content.stdout.find("0 0 1 rg 0 0 10 10 re f").unwrap();
                    let source = content.stdout.find("1 0 0 rg 20 20 10 10 re f").unwrap();
                    assert_eq!(target < source, layer == "overlay", "{command}");
                    if !filtered {
                        let raw = shell
                            .exec("qpdf out --show-object=4 --raw-stream-data")
                            .unwrap();
                        assert_eq!(raw.exit_code, 0, "{}", raw.stderr);
                        assert_eq!(raw.stdout, content.stdout, "{command}");
                    }
                }
            }
        }
    }
}

#[test]
fn uncompress_decodes_copied_forms_but_preserves_special_image_filters() {
    for layer in ["overlay", "underlay"] {
        let fs = Arc::new(MemoryVfs::new());
        for (path, bytes) in [
            (b"/target".as_slice(), document(b"q Q", true, false)),
            (
                b"/source".as_slice(),
                document(b"/Fm Do /Im Do", true, true),
            ),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                &bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for flag in [
            "--stream-data=uncompress",
            "--compress-streams=n",
            "--stream-data=preserve",
            "--stream-data=compress",
        ] {
            let result = shell
                .exec(&format!("qpdf target --{layer} source -- out {flag}"))
                .unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            let form = shell.exec("qpdf out --show-object=5").unwrap();
            assert_eq!(form.exit_code, 0, "{}", form.stderr);
            assert!(form.stdout.contains("/Subtype /Form"));
            assert_eq!(
                form.stdout.contains("/Filter /FlateDecode"),
                matches!(flag, "--stream-data=preserve" | "--stream-data=compress"),
                "{layer} {flag}: {}",
                form.stdout
            );
            let data = shell
                .exec("qpdf out --show-object=5 --filtered-stream-data")
                .unwrap();
            assert_eq!(
                (data.exit_code, data.stdout.as_str()),
                (0, "0 1 0 rg 0 0 5 5 re f")
            );
            let image = shell.exec("qpdf out --show-object=6").unwrap();
            assert_eq!(image.exit_code, 0, "{}", image.stderr);
            assert!(
                image.stdout.contains("/Filter /RunLengthDecode"),
                "{layer} {flag}: {}",
                image.stdout
            );
            let raw = shell
                .exec("qpdf out --show-object=6 --raw-stream-data")
                .unwrap();
            assert_eq!(raw.exit_code, 0, "{}", raw.stderr);
            assert_eq!(
                safe_bash_rust::vfs::stream_string_to_bytes(&raw.stdout),
                [0, 255, 128]
            );
        }
    }
}
