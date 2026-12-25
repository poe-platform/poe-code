use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn resolved_long_options_reject_empty_and_nonempty_attached_values() {
    // Recorded GNU coreutils 9.7 diagnostics; no host command is invoked.
    for (name, prefix) in [
        ("all", "a"),
        ("kernel-name", "kernel-n"),
        ("nodename", "n"),
        ("kernel-release", "kernel-r"),
        ("kernel-version", "kernel-v"),
        ("machine", "mach"),
        ("processor", "p"),
        ("hardware-platform", "ha"),
        ("operating-system", "o"),
        ("sysname", "s"),
        ("release", "r"),
        ("help", "he"),
        ("version", "v"),
    ] {
        for option in [name, prefix] {
            for value in ["", "x", "x=y"] {
                let command = format!("uname --{option}={value}");
                let result = shell().exec(&command).unwrap();
                assert_eq!(result.exit_code, 1, "{command}: {result:?}");
                assert_eq!(result.stdout, "", "{command}");
                assert_eq!(
                    result.stderr,
                    format!(
                        "uname: option '--{name}' doesn't allow an argument\nTry 'uname --help' for more information.\n"
                    ),
                    "{command}"
                );
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}

#[test]
fn unknown_ambiguous_and_literal_arguments_keep_their_diagnostics() {
    for (options, message) in [
        ("--missing=x", "unrecognized option '--missing=x'"),
        ("--missing=", "unrecognized option '--missing='"),
        ("--=x", "unrecognized option '--=x'"),
        (
            "--ker=x",
            "option '--ker=x' is ambiguous; possibilities: '--kernel-name' '--kernel-release' '--kernel-version'",
        ),
        (
            "--ker=",
            "option '--ker=' is ambiguous; possibilities: '--kernel-name' '--kernel-release' '--kernel-version'",
        ),
        (
            "--h=x",
            "option '--h=x' is ambiguous; possibilities: '--hardware-platform' '--help'",
        ),
        ("-- --machine=x", "extra operand '--machine=x'"),
        (
            "--machine=x --help",
            "option '--machine' doesn't allow an argument",
        ),
        (
            "--missing=x --machine=x",
            "unrecognized option '--missing=x'",
        ),
        ("-z --machine=x", "invalid option -- 'z'"),
    ] {
        let result = shell().exec(&format!("uname {options}")).unwrap();
        assert_eq!(result.exit_code, 1, "{options}: {result:?}");
        assert_eq!(result.stdout, "", "{options}");
        assert_eq!(
            result.stderr,
            format!("uname: {message}\nTry 'uname --help' for more information.\n"),
            "{options}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn unique_prefixes_preserve_virtual_identity_and_information_options() {
    let profile = "UNAME_S=Kernel UNAME_N=node UNAME_R=release UNAME_V=version UNAME_M=machine UNAME_P=processor UNAME_I=hardware UNAME_O=os";
    for (options, expected) in [
        ("", "Kernel\n"),
        ("--kernel-n", "Kernel\n"),
        ("--n", "node\n"),
        ("--kernel-r", "release\n"),
        ("--kernel-v", "version\n"),
        ("--mach", "machine\n"),
        ("--p", "processor\n"),
        ("--ha", "hardware\n"),
        ("--o", "os\n"),
        ("--s", "Kernel\n"),
        ("--r", "release\n"),
        (
            "-snrvmpio",
            "Kernel node release version machine processor hardware os\n",
        ),
        (
            "--a",
            "Kernel node release version machine processor hardware os\n",
        ),
    ] {
        let result = shell().exec(&format!("{profile} uname {options}")).unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {result:?}");
        assert_eq!(result.stdout, expected, "{options}");
        assert_eq!(result.stderr, "", "{options}");
        assert!(!result.used_typescript_bridge);
    }
    for (prefix, full) in [("--he", "--help"), ("--v", "--version")] {
        let expected = shell().exec(&format!("uname {full}")).unwrap();
        let result = shell()
            .exec(&format!("uname {prefix} --machine=x"))
            .unwrap();
        assert_eq!(result.exit_code, 0);
        assert_eq!(result.stdout, expected.stdout);
        assert_eq!(result.stderr, "");
    }
}

#[test]
fn option_diagnostic_obeys_output_budget() {
    let expected = "uname: option '--machine' doesn't allow an argument\nTry 'uname --help' for more information.\n";
    for max_output_bytes in [expected.len(), expected.len() - 1] {
        let mut shell = shell();
        shell.set_limits(ShellLimits {
            max_output_bytes,
            ..Default::default()
        });
        let result = shell.exec("uname --mach=");
        if max_output_bytes == expected.len() {
            let result = result.unwrap();
            assert_eq!(result.exit_code, 1);
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, expected);
        } else {
            assert!(result.unwrap_err().contains("maxOutputBytes"));
        }
    }
}
