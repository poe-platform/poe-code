use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

// Recorded GNU coreutils 9.4 fixtures; maintained tests never invoke host tools.
const CHECKSUMS: &[(&str, &str)] = &[
    ("md5sum", "9f9f90dbe3e5ee1218c86b8839db1995"),
    ("sha1sum", "d046cd9b7ffb7661e449683313d41f6fc33e3130"),
    (
        "sha256sum",
        "b6a98d9ce9a2d9149288fa3df42d377c3e42737afdcdaf714e33c0a100b51060",
    ),
    (
        "sha512sum",
        "62d0791d22f871ef4b4e8f6fa1374091f6d540ba5e3e9bc23b0e6fd2e3d6534f9087b8c195634c7627fc26a33f17576b4e107da4ab421d486acc2636538bb58f",
    ),
];

fn fixture(digest: &str) -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/workspace".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec(&format!(
            "mkdir -p /workspace; printf 'alpha\\n' > f; printf '{digest}  f\\n' > checks"
        ))
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    (shell, fs)
}

#[test]
fn checksum_check_output_conflicts_match_recorded_gnu_diagnostics() {
    for &(command, digest) in CHECKSUMS {
        let (mut shell, fs) = fixture(digest);
        let before = fs.export_entries().unwrap();
        for (option, diagnostic) in [
            (
                "--zero",
                "the --zero option is not supported when verifying checksums",
            ),
            (
                "-z",
                "the --zero option is not supported when verifying checksums",
            ),
            (
                "--tag",
                "the --tag option is meaningless when verifying checksums",
            ),
            (
                "--binary",
                "the --binary and --text options are meaningless when verifying checksums",
            ),
            (
                "-b",
                "the --binary and --text options are meaningless when verifying checksums",
            ),
            (
                "--text",
                "the --binary and --text options are meaningless when verifying checksums",
            ),
            (
                "-t",
                "the --binary and --text options are meaningless when verifying checksums",
            ),
        ] {
            let invocation = format!("{command} -c {option} checks");
            let result = shell.exec(&invocation).unwrap();
            assert!(!result.used_typescript_bridge, "{invocation}");
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (
                    1,
                    "",
                    format!(
                        "{command}: {diagnostic}\nTry '{command} --help' for more information.\n"
                    )
                    .as_str()
                ),
                "{invocation}"
            );
            assert_eq!(fs.export_entries().unwrap(), before, "{invocation}");
        }
    }
}

#[test]
fn checksum_check_and_zero_output_still_work_separately() {
    for &(command, digest) in CHECKSUMS {
        let (mut shell, fs) = fixture(digest);
        let before = fs.export_entries().unwrap();
        for (args, stdout) in [
            ("-c checks", "f: OK\n".to_string()),
            ("--zero f", format!("{digest}  f\0")),
        ] {
            let invocation = format!("{command} {args}");
            let result = shell.exec(&invocation).unwrap();
            assert!(!result.used_typescript_bridge, "{invocation}");
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, stdout.as_str(), ""),
                "{invocation}"
            );
            assert_eq!(fs.export_entries().unwrap(), before, "{invocation}");
        }
    }
}
