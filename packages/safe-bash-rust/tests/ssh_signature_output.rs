use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn sshsig_success_output_matches_recorded_openssh() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-ssh/tests/fixtures/sshsig.json"
    ))
    .unwrap();
    let signature = fixture["vectors"][0]["armor"].as_str().unwrap();
    let allowed = format!("alice {}\n", fixture["publicKey"].as_str().unwrap());
    let fs = Arc::new(MemoryVfs::new().fuse());
    for (path, content) in [("/signature", signature), ("/allowed", allowed.as_str())] {
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            path.as_bytes(),
            content.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (mode, options) in [
        ("check-novalidate", ""),
        ("check-novalidate", "-I unvalidated"),
        ("verify", "-I alice -f /allowed"),
    ] {
        let command = format!("ssh-keygen -Y {mode} -n file -s /signature {options}");
        for (input, valid) in [
            (fixture["payload"].as_str().unwrap(), true),
            ("tampered", false),
        ] {
            let result = shell
                .exec_with_options(
                    &command,
                    ExecOptions {
                        stdin: Some(input.into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                result.exit_code,
                if valid { 0 } else { 1 },
                "{mode}: {}",
                result.stderr
            );
            if valid {
                assert_eq!(
                    result.stdout,
                    fixture["successOutput"][mode].as_str().unwrap()
                );
                assert_eq!(result.stderr, "");
            } else {
                assert_eq!(
                    result.stdout,
                    if mode == "verify" {
                        fixture["verifyFailure"]["stdout"].as_str().unwrap()
                    } else {
                        ""
                    }
                );
                assert!(!result.stderr.is_empty());
            }
        }
    }
    for (namespace, identity, diagnostic) in [
        (
            "other",
            "alice",
            "signature namespace does not match requested namespace",
        ),
        ("file", "eve", "signer is not authorized by allowed signers"),
    ] {
        let result = shell
            .exec_with_options(
                &format!(
                    "ssh-keygen -Y verify -n {namespace} -I {identity} -f /allowed -s /signature"
                ),
                ExecOptions {
                    stdin: Some(fixture["payload"].as_str().unwrap().into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge);
        // OpenSSH returns 255 (recorded in the fixture); retain the command's failure status.
        assert_eq!(result.exit_code, 1);
        assert_eq!(
            result.stdout,
            fixture["verifyFailure"]["stdout"].as_str().unwrap()
        );
        assert_eq!(result.stderr, format!("ssh-keygen: {diagnostic}\n"));
    }
    for (path, content) in [("/signature", signature), ("/allowed", allowed.as_str())] {
        assert_eq!(
            run_fuse_future(read_fuse_file(
                fs.as_ref(),
                path.as_bytes(),
                &Default::default(),
            ))
            .unwrap(),
            content.as_bytes()
        );
    }
}
