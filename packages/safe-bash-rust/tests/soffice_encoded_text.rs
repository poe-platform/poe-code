use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const INPUT: &str = r"{\rtf1\ansi Hello from LibreOffice.\par Second paragraph.}";
const COMMAND: &str = "LC_ALL=C LC_CTYPE= LANG= soffice --headless --convert-to 'txt:Text (encoded):UTF8,CRLF' sample.rtf";

fn setup(input: &str) -> (MemoryVfs, Shell) {
    let fs = MemoryVfs::new();
    for (path, bytes) in [
        (b"/sample.rtf".as_slice(), input.as_bytes()),
        (b"/sample.txt", b"old"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (fs, shell)
}

fn output(fs: &MemoryVfs) -> Vec<u8> {
    run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/sample.txt",
        &Default::default(),
    ))
    .unwrap()
}

#[test]
fn encoded_text_matches_recorded_libreoffice_bytes() {
    // Exact bytes from LibreOffice 24.2.7 and LibreOfficeDev 27.2 WASM.
    // No reference executable is needed to run these regressions.
    for (input, expected) in [
        (
            INPUT,
            "\u{feff}Hello from LibreOffice.\r\nSecond paragraph.\r\n",
        ),
        (
            r"{\rtf1\ansi\ansicpg1252 caf\'e9 \u937? \u8212? \u8220?quote\u8221?.}",
            "\u{feff}café Ω — “quote”.\r\n",
        ),
    ] {
        let (fs, mut shell) = setup(input);
        let result = shell.exec(COMMAND).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(output(&fs), expected.as_bytes());
    }
}

#[test]
fn encoded_text_rejects_unsupported_options_before_replacing_output() {
    for options in ["UTF16,CRLF", "UTF8,invalid", "UTF8,CRLF,extra", ""] {
        let (fs, mut shell) = setup(INPUT);
        let result = shell
            .exec(&format!(
                "soffice --convert-to 'txt:Text (encoded):{options}' sample.rtf"
            ))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{options}");
        assert!(
            result.stderr.contains("unsupported Text (encoded) options"),
            "{}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(output(&fs), b"old");
    }
}

#[test]
fn encoded_text_counts_bom_and_crlf_before_replacing_output() {
    // LF without a BOM fits (42 bytes), but the requested encoding needs 47.
    for limit in [42, 45, 46] {
        let (fs, mut shell) = setup(INPUT);
        let mut limits = shell.limits().clone();
        limits.max_output_bytes = limit;
        shell.set_limits(limits);
        let error = shell.exec(COMMAND).unwrap_err();
        assert!(error.contains("maxOutputBytes"), "{error}");
        assert_eq!(output(&fs), b"old");
    }
}
