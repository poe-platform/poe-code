use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn text_mode_literals_match_replacement_characters_at_original_byte_offsets() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let data = b"\xffa\xc3\xa9\n\xe2\x82\n";
    run_fuse_future(write_fuse_file(fs.as_ref(), b"/f", data, &Default::default())).unwrap();
    let mut shell = Shell::new(fs, ShellOptions { mode: BackendMode::NativeOnly, ..Default::default() });
    // Recorded published rg results. Text-mode decoding matches each invalid
    // byte as U+FFFD while output retains the original input bytes.
    for (args, expected) in [
        ("-a -ob '�'", &b"0:\xff\n5:\xe2\n6:\x82\n"[..]),
        ("-a -r '<$1>' '(�)'", &b"<\xff>a\xc3\xa9\n<\xe2><\x82>\n"[..]),
        ("-a '�'", &data[..]),
        ("-a -o -M1 '�'", &b"\xff\n\xe2\n\x82\n"[..]),
        ("-a -ob 'é'", &b"2:\xc3\xa9\n"[..]),
        ("-ob .", &b"1:a\n2:\xc3\xa9\n"[..]),
    ] {
        for command in [format!("rg {args} /f"), format!("cat /f | rg {args}")] {
            let result = shell.exec(&command).unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""), "{command}: {result:?}");
            assert_eq!(stream_string_to_bytes(&result.stdout), expected, "{command}");
            assert!(!result.used_typescript_bridge);
        }
    }
}
