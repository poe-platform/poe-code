use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec("printf EXTRA >extra; printf KEEP >output; chmod 644 extra output")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    shell
}

#[test]
fn sandbox_allows_recorded_gnu_49_harmless_programs() {
    // GNU sed 4.9 recorded stdout/status; no reference executable runs here.
    for (args, input, expected) in [
        ("'s/a/X/'", "aa\nb\n", "Xa\nb\n"),
        ("-e 's/a/X/' -e 's/b/Y/'", "aa\nb\n", "Xa\nY\n"),
        (r"'s/\(a\)/\1\1/'", "a\n", "aa\n"),
        (r"-E 's/(a)/\1\1/'", "a\n", "aa\n"),
        ("'s/a/X/'", "a\0b\n", "X\0b\n"),
        ("'s/a/rwe/;y/rwe/ewr/'", "a\n", "ewr\n"),
        (
            "'a r extra; w output; e echo unsafe'",
            "a\n",
            "a\nr extra; w output; e echo unsafe\n",
        ),
        ("'# r extra; w output; e echo unsafe'", "a\n", "a\n"),
        ("-n '/rwe/p'", "rwe\na\n", "rwe\n"),
    ] {
        for locale in ["C", "C.UTF-8"] {
            let mut shell = shell();
            let result = shell
                .exec_with_options(
                    &format!("sed --sandbox {args}"),
                    ExecOptions {
                        stdin: Some(input.into()),
                        env: [("LC_ALL".into(), locale.into())].into(),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{locale} {args}: {result:?}");
            assert_eq!(result.stdout, expected, "{locale} {args}");
            assert_eq!(result.stderr, "", "{locale} {args}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                shell
                    .exec("cat extra output; stat -c %a extra output")
                    .unwrap()
                    .stdout,
                "EXTRAKEEP644\n644\n"
            );
        }
    }
}

#[test]
fn sandbox_rejects_forbidden_operations_before_effects() {
    // GNU sed 4.9 rejects these at compilation: status 1, empty stdout,
    // and unchanged sentinel bytes/modes, even without input or a matching address.
    for program in [
        "r extra",
        "R extra",
        "w output",
        "W output",
        "e echo unsafe",
        "e",
        "s/a/X/w output",
        "s/a/echo unsafe/e",
        "s/a/X/ w output",
        "s/a/X/g w output",
        "s/a/echo unsafe/ e",
        "2w output",
        "2{w output\n}",
        "/never/{s/a/X/w output\n}",
        "q;w output",
        "p;r extra",
        "p;e echo unsafe",
        "w created",
    ] {
        for input in ["a\n", ""] {
            let mut shell = shell();
            let before = shell
                .exec("stat -c '%i %a %s' extra output; ls -1A")
                .unwrap();
            let result = shell
                .exec_with_options(
                    &format!("LC_ALL=C sed --sandbox '{program}'"),
                    ExecOptions {
                        stdin: Some(input.into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 1, "{program:?}: {result:?}");
            assert_eq!(result.stdout, "", "{program:?}");
            assert!(
                result
                    .stderr
                    .contains("e/r/w commands disabled in sandbox mode"),
                "{program:?}: {result:?}"
            );
            assert!(!result.used_typescript_bridge);
            assert_eq!(shell.exec("cat extra output").unwrap().stdout, "EXTRAKEEP");
            assert_eq!(
                shell
                    .exec("stat -c '%i %a %s' extra output; ls -1A")
                    .unwrap()
                    .stdout,
                before.stdout
            );
        }
    }
}

#[test]
fn sandbox_checks_script_files_and_all_expressions_before_in_place_edits() {
    for args in [
        "--sandbox -f program",
        "--sandbox -e 's/a/X/' -e 'w output'",
        "-e 'w output' --sandbox",
    ] {
        let mut shell = shell();
        assert_eq!(shell.exec("printf 'w output\\n' >program; printf 'a\\n' >input; printf previous >input.bak; chmod 640 input; chmod 600 input.bak").unwrap().exit_code, 0);
        let before = shell
            .exec("stat -c '%i %a %s' input input.bak output; ls -1A")
            .unwrap();
        let result = shell.exec(&format!("sed -i.bak {args} input")).unwrap();
        assert_eq!(result.exit_code, 1, "{args}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(
            result
                .stderr
                .contains("e/r/w commands disabled in sandbox mode"),
            "{result:?}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            shell.exec("cat input input.bak output").unwrap().stdout,
            "a\npreviousKEEP"
        );
        assert_eq!(
            shell
                .exec("stat -c '%i %a %s' input input.bak output; ls -1A")
                .unwrap()
                .stdout,
            before.stdout
        );
    }
}

#[test]
fn sandbox_allows_script_files_and_guarded_in_place_publication() {
    let mut shell = shell();
    let setup = shell
        .exec("printf 's/a/X/\\n' >program; printf 'a\\n' >input; chmod 640 input; ln input alias")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let result = shell.exec("sed --sandbox -i.bak -f program input").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        shell
            .exec("cat input input.bak alias; stat -c %a input input.bak")
            .unwrap()
            .stdout,
        "X\na\na\n640\n640\n"
    );
    let result = shell.exec("sed --sandbox '-i*' -f program input").unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        shell.exec("cat input input.bak alias").unwrap().stdout,
        "X\na\na\n"
    );
}
