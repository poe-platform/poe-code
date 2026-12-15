use safe_bash_rust::vfs::{fuse_runtime::*, stream_string_to_bytes};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const CONTENT: &[u8] = b"\0\0\0\0BT /F1 17 Tf 12 80 Td (CODEC CONTENT) Tj ET\n0 0.6 0 rg 12 12 45 30 re f\n1 0 0 rg 160 12 12 65 re f\n\0";

fn check_rewrite(input: &[u8], filter: &str, encoded_len: usize, specialized: bool) {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        input,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let raw = shell
        .exec("qpdf in.pdf --show-object=6 --raw-stream-data")
        .unwrap();
    assert_eq!(raw.exit_code, 0, "{}", raw.stderr);
    let encoded = stream_string_to_bytes(&raw.stdout);
    assert_eq!(encoded.len(), encoded_len);

    // These tiny inputs and decoded bytes were checked with QPDF 12.4.3.
    for (mode, level, decode) in [
        ("preserve", "specialized", false),
        ("uncompress", "none", false),
        ("uncompress", "generalized", !specialized),
        ("uncompress", "specialized", true),
        ("uncompress", "all", true),
        ("uncompress", "", !specialized),
    ] {
        let flag = if level.is_empty() {
            String::new()
        } else {
            format!("--decode-level={level}")
        };
        let command = format!("qpdf in.pdf --stream-data={mode} {flag} out.pdf");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert!(result.stderr.is_empty(), "{command}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let checked = shell.exec("qpdf out.pdf --check").unwrap();
        assert_eq!(checked.exit_code, 0, "{command}: {}", checked.stderr);
        let dict = shell.exec("qpdf out.pdf --show-object=6").unwrap();
        assert_eq!(dict.exit_code, 0, "{}", dict.stderr);
        if decode {
            assert!(
                !dict.stdout.contains("/Filter"),
                "{command}: {}",
                dict.stdout
            );
            assert!(
                !dict.stdout.contains("/DecodeParms"),
                "{command}: {}",
                dict.stdout
            );
        } else {
            assert!(dict.stdout.contains(filter), "{command}: {}", dict.stdout);
            if specialized {
                assert!(
                    dict.stdout.contains("/DecodeParms [ null null ]"),
                    "{command}: {}",
                    dict.stdout
                );
            }
        }
        let raw = shell
            .exec("qpdf out.pdf --show-object=6 --raw-stream-data")
            .unwrap();
        assert_eq!(raw.exit_code, 0, "{}", raw.stderr);
        assert_eq!(
            stream_string_to_bytes(&raw.stdout),
            if decode { CONTENT } else { &encoded },
            "{command}"
        );
        let decoded = shell
            .exec("qpdf out.pdf --show-object=6 --filtered-stream-data")
            .unwrap();
        assert_eq!(decoded.exit_code, 0, "{}", decoded.stderr);
        assert_eq!(
            stream_string_to_bytes(&decoded.stdout),
            CONTENT,
            "{command}"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
    }
}

#[test]
fn asciihex_odd_nibble_respects_decode_level() {
    check_rewrite(
        include_bytes!("fixtures/qpdf-decode-level/asciihex-odd.pdf"),
        "/Filter /ASCIIHexDecode",
        214,
        false,
    );
}

#[test]
fn ascii85_null_parameters_respects_decode_level() {
    check_rewrite(
        include_bytes!("fixtures/qpdf-decode-level/ascii85-null.pdf"),
        "/Filter /ASCII85Decode",
        132,
        false,
    );
}

#[test]
fn ascii85_runlength_requires_specialized_decoding() {
    check_rewrite(
        include_bytes!("fixtures/qpdf-decode-level/ascii85-runlength-null.pdf"),
        "/Filter [ /ASCII85Decode /RunLengthDecode ]",
        136,
        true,
    );
}

#[test]
fn runlength_asciihex_requires_specialized_decoding() {
    check_rewrite(
        include_bytes!("fixtures/qpdf-decode-level/runlength-asciihex-null.pdf"),
        "/Filter [ /RunLengthDecode /ASCIIHexDecode ]",
        211,
        true,
    );
}
