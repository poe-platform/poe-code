use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, Shell, ShellLimits};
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
fn gpg_verifies_recorded_cleartext_without_a_datafile() {
    // Recorded GnuPG 2.4.4 signature: dash escaping, trailing spaces and tabs.
    // No native reference executable or disk keyring is used by these tests.
    let fixture: Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-gpg/tests/signed-messages.json"
    ))
    .unwrap();
    let message = String::from_utf8(decode(&fixture["cases"][3]["message"])).unwrap();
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
    let expected = "[GNUPG:] GOODSIG AA8E8ABA2CC245FA Signed Message Reference <signature@example.test>\n\
        [GNUPG:] VALIDSIG 8573DF3645EEAFFB1866E0BEAA8E8ABA2CC245FA 2026-12-16 1797415394 0 4 0 22 10 01 8573DF3645EEAFFB1866E0BEAA8E8ABA2CC245FA\n";
    for text in [
        message.clone(),
        message.replace('\n', "\r\n"),
        message.replace("dash  \nlast\t", "dash\t \nlast  "),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/signature",
            text.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let good = shell
            .exec("gpg --batch --status-fd=1 --verify /signature")
            .unwrap();
        assert_eq!(good.exit_code, 0, "{}", good.stderr);
        assert!(!good.used_typescript_bridge);
        assert_eq!(good.stdout, expected);
    }
    let stdin = shell
        .exec("gpg --batch --status-fd=2 --verify < /signature")
        .unwrap();
    assert_eq!(stdin.exit_code, 0, "{}", stdin.stderr);
    assert!(stdin.stdout.is_empty());
    assert!(stdin.stderr.starts_with(expected));
    let extra = shell
        .exec("gpg --batch --status-fd=1 --verify /signature /public")
        .unwrap();
    assert_eq!(extra.exit_code, 2);
    assert!(!extra.stdout.contains("GOODSIG"));
    for (text, code) in [
        (message.replace("hello", "jello"), 1),
        (message.replace("- - dash", "- dash"), 1),
        (message.replace("- - dash", "-dash"), 2),
        (message.replace("-----END PGP SIGNATURE-----", ""), 2),
        (message.replace("Hash: SHA512", "Invalid: SHA512"), 2),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/signature",
            text.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let bad = shell
            .exec("gpg --batch --status-fd=1 --verify /signature")
            .unwrap();
        assert_eq!(bad.exit_code, code, "{}", bad.stderr);
        assert!(!bad.stdout.contains("GOODSIG"));
        assert!(!bad.stdout.contains("VALIDSIG"));
    }
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/signature",
        message.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(shell.exec("chmod 000 /signature").unwrap().exit_code, 0);
    let denied = shell
        .exec("gpg --batch --status-fd=1 --verify /signature")
        .unwrap();
    assert_eq!(denied.exit_code, 2);
    assert!(denied.stderr.contains("EACCES"));
    assert!(!denied.stdout.contains("GOODSIG"));
    assert_eq!(shell.exec("chmod 600 /signature").unwrap().exit_code, 0);
    let budget = ExecutionBudget::new(ShellLimits::default(), None);
    budget.cancel_token.cancel();
    let cancelled = try_run_archive_command(
        "gpg",
        &["--verify".into(), "/signature".into()],
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &budget,
    )
    .unwrap();
    assert_eq!(cancelled.exit_code, 2);
    assert!(cancelled.stderr.contains("cancelled"));
    shell.set_limits(ShellLimits {
        max_input_bytes: 16,
        ..Default::default()
    });
    assert!(
        shell
            .exec("gpg --verify /signature")
            .unwrap_err()
            .contains("maxInputBytes")
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 16,
        ..Default::default()
    });
    assert!(
        shell
            .exec("gpg --status-fd=1 --verify /signature")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
}

#[test]
fn gpg_cleartext_rejects_an_otherwise_valid_binary_signature() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for command in [
        "gpg --quick-generate-key Alice",
        "printf hello > /payload",
        "gpg --armor --output /signature --detach-sign /payload",
        "gpg --batch --verify /signature /payload",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
    }
    let signature = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/signature",
        &Default::default(),
    ))
    .unwrap();
    let mut message = b"-----BEGIN PGP SIGNED MESSAGE-----\nHash: SHA256\n\nhello\n".to_vec();
    message.extend(signature);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/message",
        &message,
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("gpg --batch --status-fd=1 --verify /message")
        .unwrap();
    assert_eq!(result.exit_code, 2);
    assert!(result.stdout.is_empty());
    assert!(result.stderr.contains("invalid cleartext signature"));
}
