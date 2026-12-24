use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn gpg_digest_streams_without_a_keyring() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/data.txt",
        "alpha beta\n".repeat(10000).as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("gpg --no-options --print-md SHA256 /data.txt")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        result.stdout,
        "/data.txt: 0958E779 E2E7759E 1CA0C487 69C2172D EC8837EE 4BE3B3B7 4D110E54\n           75CE6791\n"
    );
    let stdin = shell.exec("gpg --print-md SHA256 < /data.txt").unwrap();
    assert_eq!(stdin.exit_code, 0, "{}", stdin.stderr);
    assert_eq!(
        stdin.stdout,
        "0958E779 E2E7759E 1CA0C487 69C2172D EC8837EE 4BE3B3B7 4D110E54 75CE6791\n"
    );
}
