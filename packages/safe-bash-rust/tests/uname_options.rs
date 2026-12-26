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
        ("--missing", "unrecognized option '--missing'"),
        ("-sz", "invalid option -- 'z'"),
        ("extra", "extra operand 'extra'"),
        ("-- --mach", "extra operand '--mach'"),
        ("--missing=x", "unrecognized option '--missing=x'"),
        ("--missing=", "unrecognized option '--missing='"),
        ("--=x", "unrecognized option '--=x'"),
        (
            "--ker",
            "option '--ker' is ambiguous; possibilities: '--kernel-name' '--kernel-release' '--kernel-version'",
        ),
        (
            "--h",
            "option '--h' is ambiguous; possibilities: '--hardware-platform' '--help'",
        ),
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
fn operand_option_order_preserves_gnu_and_posix_scanning() {
    // Compact GNU coreutils 9.7 expectations, evaluated entirely in memory.
    for environment in [
        "unset POSIXLY_CORRECT;",
        "POSIXLY_CORRECT=''",
        "POSIXLY_CORRECT=1",
    ] {
        for (arguments, gnu_message, operand) in [
            (
                "extra --missing",
                "unrecognized option '--missing'",
                "extra",
            ),
            ("extra second -sz", "invalid option -- 'z'", "extra"),
            (
                "extra --mach=x",
                "option '--machine' doesn't allow an argument",
                "extra",
            ),
            (
                "extra --ker",
                "option '--ker' is ambiguous; possibilities: '--kernel-name' '--kernel-release' '--kernel-version'",
                "extra",
            ),
            (
                "extra -s --machine second",
                "extra operand 'extra'",
                "extra",
            ),
            ("extra -- --missing", "extra operand 'extra'", "extra"),
            ("-- --missing", "extra operand '--missing'", "--missing"),
            ("- --missing", "unrecognized option '--missing'", "-"),
            ("'' --missing", "unrecognized option '--missing'", ""),
        ] {
            let command = format!("{environment} uname {arguments}");
            let result = shell().exec(&command).unwrap();
            let message = if environment.starts_with("unset") {
                gnu_message.to_owned()
            } else {
                format!("extra operand '{operand}'")
            };
            assert_eq!(result.exit_code, 1, "{command}: {result:?}");
            assert_eq!(result.stdout, "", "{command}");
            assert_eq!(
                result.stderr,
                format!("uname: {message}\nTry 'uname --help' for more information.\n"),
                "{command}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn operand_before_option_includes_one_help_trailer() {
    let trailer = "Try 'uname --help' for more information.\n";
    for prefix in ["", "POSIXLY_CORRECT='' "] {
        let command = format!("{prefix}uname extra --missing");
        let result = shell().exec(&command).unwrap();
        assert_eq!(result.exit_code, 1, "{command}: {result:?}");
        assert_eq!(result.stdout, "", "{command}");
        assert!(!result.used_typescript_bridge);
        assert!(result.stderr.ends_with(trailer), "{command}: {result:?}");
        assert_eq!(result.stderr.matches(trailer).count(), 1, "{command}");
        // Check the trailer independently of option/operand precedence.
        if !prefix.is_empty() {
            assert_eq!(
                result.stderr,
                format!("uname: extra operand 'extra'\n{trailer}")
            );
        }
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
        ("--sysname", "Kernel\n"),
        ("--release", "release\n"),
        (
            "-a",
            "Kernel node release version machine processor hardware os\n",
        ),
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
fn all_omits_exactly_unknown_processor_and_hardware_even_when_explicit() {
    // Compact GNU coreutils 9.7 expectations with a supplied virtual identity.
    let profile = "UNAME_S=Kernel UNAME_N=node UNAME_R=release UNAME_V='version text' UNAME_M=machine UNAME_O=os";
    for (processor, hardware, expected) in [
        (
            "unknown",
            "unknown",
            "Kernel node release version text machine os\n",
        ),
        (
            "processor",
            "unknown",
            "Kernel node release version text machine processor os\n",
        ),
        (
            "unknown",
            "hardware",
            "Kernel node release version text machine hardware os\n",
        ),
        (
            "processor",
            "hardware",
            "Kernel node release version text machine processor hardware os\n",
        ),
        (
            "Unknown",
            "unknown ",
            "Kernel node release version text machine Unknown unknown  os\n",
        ),
        ("", "", "Kernel node release version text machine   os\n"),
    ] {
        for options in [
            "-a",
            "-ap",
            "-ai",
            "-api",
            "-aip",
            "-pai",
            "-pia",
            "-iap",
            "-ipa",
            "-p -a -i",
            "-i -a -p",
            "-pi -a",
            "-a -pi",
            "--all --processor --hardware-platform",
            "--hardware-platform --processor --all",
            "--processor --all --hardware-platform",
        ] {
            let command =
                format!("{profile} UNAME_P='{processor}' UNAME_I='{hardware}' uname {options}");
            let result = shell().exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {result:?}");
            assert_eq!(result.stdout, expected, "{command}");
            assert_eq!(result.stderr, "", "{command}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn explicit_fields_without_all_preserve_unknown_and_canonical_order() {
    let profile = "UNAME_S=Kernel UNAME_P=unknown UNAME_I=unknown UNAME_O=os";
    for (options, expected) in [
        ("-p", "unknown\n"),
        ("-i", "unknown\n"),
        ("-pi", "unknown unknown\n"),
        ("-ip", "unknown unknown\n"),
        ("--hardware-platform --processor", "unknown unknown\n"),
        ("-oips", "Kernel unknown unknown os\n"),
    ] {
        let result = shell().exec(&format!("{profile} uname {options}")).unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {result:?}");
        assert_eq!(result.stdout, expected, "{options}");
        assert_eq!(result.stderr, "", "{options}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn all_with_explicit_fields_obeys_output_budget_after_omission() {
    let command = "UNAME_S=K UNAME_N=N UNAME_R=R UNAME_V=V UNAME_M=M UNAME_P=unknown UNAME_I=unknown UNAME_O=O uname -api";
    let expected = "K N R V M O\n";
    for max_output_bytes in [expected.len(), expected.len() - 1] {
        let mut shell = shell();
        shell.set_limits(ShellLimits {
            max_output_bytes,
            ..Default::default()
        });
        let result = shell.exec(command);
        if max_output_bytes == expected.len() {
            let result = result.unwrap();
            assert_eq!(result.exit_code, 0);
            assert_eq!(result.stdout, expected);
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        } else {
            assert!(result.unwrap_err().contains("maxOutputBytes"));
        }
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
