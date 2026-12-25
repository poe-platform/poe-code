use safe_bash_rust::vfs::fuse::FuseAttributes;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{Shell, ShellLimits};
use serde_json::Value;

fn decode(value: &Value) -> Vec<u8> {
    value
        .as_str()
        .unwrap()
        .as_bytes()
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect()
}

#[test]
fn gpg_detached_text_normalizes_line_endings_but_binary_stays_exact() {
    // GnuPG 2.4.4 recordings: the text signature verifies LF and CRLF;
    // the binary signature covers the original LF bytes only. No host gpg
    // process or keyring is used; all input files live in the memory VFS.
    let fixture: Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-gpg/tests/signed-messages.json"
    ))
    .unwrap();
    let cases = fixture["cases"].as_array().unwrap();
    let text = decode(
        &cases
            .iter()
            .find(|case| case["name"] == "detached-text")
            .unwrap()["message"],
    );
    let attached = decode(
        &cases
            .iter()
            .find(|case| case["name"] == "attached")
            .unwrap()["message"],
    );
    let (binary, _) = safe_bash_command_gpg::signed_message::read(&attached, 1024, 0).unwrap();
    let (mut shell, fs) = Shell::with_memory_fs();
    for (path, bytes) in [
        (b"/public".as_slice(), decode(&fixture["public"])),
        (b"/text.sig", text),
        (b"/binary.sig", binary),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            &bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let imported = shell.exec("gpg --batch --import /public").unwrap();
    assert_eq!(imported.exit_code, 0, "{}", imported.stderr);
    assert!(!imported.used_typescript_bridge);

    let payload = String::from_utf8(decode(&fixture["payload"])).unwrap();
    for (label, bytes, text_valid, binary_valid) in [
        ("CRLF", payload.replace('\n', "\r\n"), true, false),
        ("LF", payload.clone(), true, true),
        ("mixed", payload.replacen('\n', "\r\n", 1), true, false),
        ("altered", payload.replace("hello", "other"), false, false),
        ("spaces", payload.replace("dash  ", "dash"), false, false),
        (
            "final newline",
            payload.trim_end_matches('\n').to_owned(),
            false,
            false,
        ),
        ("bare CR", payload.replace('\n', "\r"), false, false),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/payload",
            bytes.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        for (kind, valid, class) in [("text", text_valid, "01"), ("binary", binary_valid, "00")] {
            let result = shell
                .exec(&format!(
                    "gpg --batch --status-fd=1 --verify /{kind}.sig /payload"
                ))
                .unwrap();
            assert_eq!(
                result.exit_code,
                i32::from(!valid),
                "{kind} {label}: {}",
                result.stderr
            );
            assert!(!result.used_typescript_bridge);
            let expected = if valid {
                format!(
                    "[GNUPG:] GOODSIG AA8E8ABA2CC245FA Signed Message Reference <signature@example.test>\n[GNUPG:] VALIDSIG 8573DF3645EEAFFB1866E0BEAA8E8ABA2CC245FA 2026-12-16 1797415394 0 4 0 22 10 {class} 8573DF3645EEAFFB1866E0BEAA8E8ABA2CC245FA\n"
                )
            } else {
                "[GNUPG:] BADSIG AA8E8ABA2CC245FA Signed Message Reference <signature@example.test>\n".to_owned()
            };
            assert_eq!(result.stdout, expected, "{kind} {label}");
        }
    }

    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/payload",
        payload.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let piped = shell
        .exec("cat /payload | gpg --batch --verify /text.sig -")
        .unwrap();
    assert_eq!(piped.exit_code, 0, "{}", piped.stderr);
    for limits in [
        ShellLimits {
            max_input_bytes: 8,
            ..Default::default()
        },
        ShellLimits {
            max_output_bytes: 8,
            ..Default::default()
        },
    ] {
        let expected = if limits.max_input_bytes == 8 {
            "maxInputBytes"
        } else {
            "maxOutputBytes"
        };
        shell.set_limits(limits);
        let error = shell
            .exec("gpg --batch --status-fd=1 --verify /text.sig /payload")
            .unwrap_err();
        assert!(error.contains(expected), "{error}");
    }
    shell.set_limits(ShellLimits::default());
    run_fuse_future(setattr_fuse_path(
        &fs.fuse(),
        b"/payload",
        &FuseAttributes {
            mode: Some(0),
            ..Default::default()
        },
        &Default::default(),
    ))
    .unwrap();
    let denied = shell
        .exec("gpg --batch --status-fd=1 --verify /text.sig /payload")
        .unwrap();
    assert_eq!(denied.exit_code, 2);
    assert!(denied.stderr.contains("EACCES"), "{}", denied.stderr);
    assert!(denied.stdout.is_empty());
}
