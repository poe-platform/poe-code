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
fn gpg_verifies_recorded_attached_messages() {
    // GnuPG 2.4.4 recordings, including raw, ZIP and ZLIB text messages.
    // Tests use only synthetic fixtures and an in-memory filesystem.
    let fixture: Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-gpg/tests/signed-messages.json"
    ))
    .unwrap();
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/public",
        &decode(&fixture["public"]),
        &Default::default(),
    ))
    .unwrap();
    let imported = shell.exec("gpg --batch --import /public").unwrap();
    assert_eq!(imported.exit_code, 0, "{}", imported.stderr);
    for case in fixture["cases"].as_array().unwrap().iter().take(3) {
        let name = case["name"].as_str().unwrap();
        let message = decode(&case["message"]);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/message",
            &message,
            &Default::default(),
        ))
        .unwrap();
        let good = shell
            .exec("gpg --batch --status-fd=1 --verify /message")
            .unwrap();
        assert_eq!(good.exit_code, 0, "{name}: {}", good.stderr);
        assert!(!good.used_typescript_bridge);
        let class = if name == "text" { "01" } else { "00" };
        assert_eq!(
            good.stdout,
            format!(
                "[GNUPG:] GOODSIG AA8E8ABA2CC245FA Signed Message Reference <signature@example.test>\n\
             [GNUPG:] VALIDSIG 8573DF3645EEAFFB1866E0BEAA8E8ABA2CC245FA 2026-12-16 1797415394 0 4 0 22 10 {class} 8573DF3645EEAFFB1866E0BEAA8E8ABA2CC245FA\n"
            )
        );
        let stdin = shell.exec("gpg --batch --verify < /message").unwrap();
        assert_eq!(stdin.exit_code, 0, "{name}: {}", stdin.stderr);
        assert!(stdin.stdout.is_empty());
        let extra = shell
            .exec("gpg --batch --status-fd=1 --verify /message /public")
            .unwrap();
        assert_eq!(extra.exit_code, 2, "{name}: {}", extra.stderr);
        assert!(!extra.stdout.contains("GOODSIG"));
        let truncated = &message[..message.len() - 1];
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/message",
            truncated,
            &Default::default(),
        ))
        .unwrap();
        let bad = shell
            .exec("gpg --batch --status-fd=1 --verify /message")
            .unwrap();
        assert_ne!(bad.exit_code, 0, "{name}");
        assert!(!bad.stdout.contains("GOODSIG"));
    }
}

#[test]
fn gpg_attached_tampering_and_detached_neighbor() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-gpg/tests/signed-messages.json"
    ))
    .unwrap();
    let (mut shell, fs) = Shell::with_memory_fs();
    for (path, bytes) in [
        (b"/public".as_slice(), decode(&fixture["public"])),
        (b"/message", decode(&fixture["cases"][0]["message"])),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            &bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    assert_eq!(
        shell
            .exec("gpg --batch --import /public")
            .unwrap()
            .exit_code,
        0
    );
    let (signature, mut payload) = safe_bash_command_gpg::signed_message::read(
        &decode(&fixture["cases"][0]["message"]),
        1024,
        0,
    )
    .unwrap();
    for (path, bytes) in [
        (b"/signature".as_slice(), &signature),
        (b"/payload", &payload),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let detached = shell
        .exec("gpg --batch --verify /signature /payload")
        .unwrap();
    assert_eq!(detached.exit_code, 0, "{}", detached.stderr);
    assert_eq!(
        shell
            .exec("gpg --batch --verify /signature")
            .unwrap()
            .exit_code,
        2
    );
    payload[0] ^= 1;
    let altered =
        safe_bash_command_gpg::signed_message::attach(&signature, &payload, 1797415394).unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/message",
        &altered,
        &Default::default(),
    ))
    .unwrap();
    let bad = shell
        .exec("gpg --batch --status-fd=1 --verify /message")
        .unwrap();
    assert_eq!(bad.exit_code, 1, "{}", bad.stderr);
    assert!(!bad.stdout.contains("GOODSIG"));
    assert!(!bad.stdout.contains("VALIDSIG"));
    shell.set_limits(ShellLimits {
        max_input_bytes: 16,
        ..Default::default()
    });
    assert!(
        shell
            .exec("gpg --verify /message")
            .unwrap_err()
            .contains("maxInputBytes")
    );
}

#[test]
fn gpg_attached_decompression_and_filesystem_limits() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let payload = vec![b'a'; 8192];
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/payload",
        &payload,
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        shell
            .exec("gpg --quick-generate-key bounded")
            .unwrap()
            .exit_code,
        0
    );
    assert_eq!(
        shell.exec("gpg --detach-sign /payload").unwrap().exit_code,
        0
    );
    let signature = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/payload.sig",
        &Default::default(),
    ))
    .unwrap();
    let attached = safe_bash_command_gpg::signed_message::attach(&signature, &payload, 0).unwrap();
    for (algorithm, window_bits) in [(1, -15), (2, 15)] {
        let mut buffer = vec![0; zlib_rs::compress_bound(attached.len())];
        let (compressed, status) = zlib_rs::compress_slice(
            &mut buffer,
            &attached,
            zlib_rs::DeflateConfig {
                window_bits,
                ..Default::default()
            },
        );
        assert_eq!(status, zlib_rs::ReturnCode::Ok);
        let mut message = vec![0xc8, 0xff];
        message.extend_from_slice(&((compressed.len() + 1) as u32).to_be_bytes());
        message.push(algorithm);
        message.extend_from_slice(compressed);
        assert!(message.len() < 1024);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/message",
            &message,
            &Default::default(),
        ))
        .unwrap();
        shell.set_limits(ShellLimits::default());
        let good = shell.exec("gpg --batch --verify /message").unwrap();
        assert_eq!(good.exit_code, 0, "{}", good.stderr);
        shell.set_limits(ShellLimits {
            max_input_bytes: 1024,
            ..Default::default()
        });
        let limited = shell
            .exec("gpg --batch --status-fd=1 --verify /message")
            .unwrap();
        assert_eq!(limited.exit_code, 2, "{}", limited.stderr);
        assert!(limited.stdout.is_empty());
    }
    shell.set_limits(ShellLimits::default());
    run_fuse_future(setattr_fuse_path(
        &fs.fuse(),
        b"/message",
        &FuseAttributes {
            mode: Some(0),
            ..Default::default()
        },
        &Default::default(),
    ))
    .unwrap();
    let denied = shell
        .exec("gpg --batch --status-fd=1 --verify /message")
        .unwrap();
    assert_eq!(denied.exit_code, 2);
    assert!(denied.stderr.contains("EACCES"), "{}", denied.stderr);
    assert!(denied.stdout.is_empty());
}
