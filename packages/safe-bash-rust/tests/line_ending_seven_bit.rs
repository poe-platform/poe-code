use safe_bash_rust::commands::coreutils::try_run_coreutil;
use safe_bash_rust::vfs::{bytes_to_stream_string, stream_string_to_bytes};
use safe_bash_rust::{BackendMode, ExecutionBudget, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn seven_bit_preserves_bom_selected_utf8() {
    // The first two outputs are recorded from dos2unix/unix2dos 7.5.1,
    // LC_ALL=C.UTF-8. No reference executable runs in this test.
    let mut failures = Vec::new();
    for (command, args, input, expected) in [
        (
            "dos2unix",
            "-7",
            &b"\xef\xbb\xbf\xc3\xa9\r\n"[..],
            &b"\xc3\xa9\n"[..],
        ),
        (
            "unix2dos",
            "-7 -r",
            &b"\xef\xbb\xbf\xc3\xa9\n"[..],
            &b"\xc3\xa9\r\n"[..],
        ),
        (
            "dos2unix",
            "-7 -b",
            &b"\xef\xbb\xbf\xc3\xa9\r\n"[..],
            &b"\xef\xbb\xbf\xc3\xa9\n"[..],
        ),
        (
            "unix2dos",
            "-7",
            &b"\xef\xbb\xbf\xc3\xa9\n"[..],
            &b"\xef\xbb\xbf\xc3\xa9\r\n"[..],
        ),
        ("dos2unix", "-7", &b"\xc3\xa9\r\n"[..], &b"  \n"[..]),
        ("unix2dos", "-7", &b"\xc3\xa9\n"[..], &b"  \r\n"[..]),
        (
            "dos2unix",
            "-7 -m",
            &b"\xc3\xa9\r\n"[..],
            &b"\xef\xbb\xbf  \n"[..],
        ),
        (
            "dos2unix",
            "-7 -ascii",
            &b"\xc3\xa9\r\n"[..],
            &b"\xc3\xa9\n"[..],
        ),
        (
            "dos2unix",
            "-c 7bit",
            &b"\xef\xbb\xbf\xc3\xa9\r\n"[..],
            &b"\xc3\xa9\n"[..],
        ),
        (
            "unix2dos",
            "--convmode 7bit --remove-bom",
            &b"\xef\xbb\xbf\xc3\xa9\n"[..],
            &b"\xc3\xa9\r\n"[..],
        ),
    ] {
        let result = try_run_coreutil(
            command,
            &args
                .split_whitespace()
                .map(String::from)
                .collect::<Vec<_>>(),
            &bytes_to_stream_string(input),
            "/",
            &Default::default(),
            &MemoryVfs::new().fuse(),
            &ExecutionBudget::default(),
        )
        .unwrap();
        if result.exit_code != 0
            || stream_string_to_bytes(&result.stdout) != expected
            || !result.stderr.is_empty()
        {
            failures.push(format!(
                "{command} {args}: {result:?}; expected {expected:?}"
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn seven_bit_detects_bom_per_virtual_file() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec(
            "printf '\\357\\273\\277\\303\\251\\r\\n' > /unicode; \
         printf '\\303\\251\\r\\n' > /plain; \
         dos2unix -q -7 -O /unicode /plain && \
         dos2unix -q -7 -n /unicode /converted && \
         unix2dos -q -7 -r /converted && cat /converted",
        )
        .unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        stream_string_to_bytes(&result.stdout),
        b"\xc3\xa9\n  \n  \r\n"
    );
    assert_eq!(result.stderr, "");
}
