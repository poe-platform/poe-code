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
                assert_eq!(result.stdout, "");
                assert!(!result.stderr.is_empty());
            }
        }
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
