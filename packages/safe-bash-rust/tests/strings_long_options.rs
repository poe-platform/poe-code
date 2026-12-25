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
fn unique_long_prefixes_match_recorded_gnu_strings_output() {
    // GNU 2.44 reference output; no host strings executable is used.
    let input = b"AB\0ABC\0ABCDE\0";
    for (options, expected) in [
        ("--by=3", "ABC\nABCDE\n"),
        ("--by 3", "ABC\nABCDE\n"),
        ("--bytes=3", "ABC\nABCDE\n"),
        ("--bytes 3", "ABC\nABCDE\n"),
        ("-n3", "ABC\nABCDE\n"),
        ("--rad=x", "      7 ABCDE\n"),
        ("--rad x", "      7 ABCDE\n"),
        ("--radix=x", "      7 ABCDE\n"),
        ("--radix x", "      7 ABCDE\n"),
        ("-tx", "      7 ABCDE\n"),
        ("--b=3 --r=x", "      3 ABC\n      7 ABCDE\n"),
        ("--a --enc=s --uni=default --tar=elf64-x86-64", "ABCDE\n"),
        ("--pr --out='|'", "{standard input}: ABCDE|"),
        ("--inc --dat --all", "ABCDE\n"),
    ] {
        for chunk_size in [1, 3, input.len()] {
            let result = shell()
                .exec_with_stream(
                    &format!("LC_ALL=C TZ=UTC strings {options}"),
                    input
                        .chunks(chunk_size)
                        .map(|chunk| Ok(chunk.to_vec()))
                        .collect::<Vec<_>>()
                        .into_iter(),
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{options}: {result:?}");
            assert_eq!(
                result.stdout, expected,
                "{options}, chunk size {chunk_size}"
            );
            assert_eq!(result.stderr, "", "{options}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn long_prefixes_reject_unknown_names_missing_values_and_invalid_values() {
    for options in [
        "--bytez=3",
        "--radishes=x",
        "--unknown",
        "--=3",
        "--by",
        "--rad",
        "--enc",
        "--out",
        "--uni",
        "--tar",
        "--by=",
        "--by=0",
        "--by=bad",
        "--rad=",
        "--rad=z",
        "--enc=z",
        "--uni=bad",
        "--tar=bad",
        "--a=yes",
        "--pr=yes",
    ] {
        let result = shell().exec(&format!("strings {options}")).unwrap();
        assert_eq!(result.exit_code, 1, "{options}: {result:?}");
        assert_eq!(result.stdout, "", "{options}");
        assert!(!result.stderr.is_empty(), "{options}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn option_terminator_keeps_long_prefixes_as_file_names() {
    let result = shell()
        .exec("printf ABCDE > ./--by=3; strings -- --by=3")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "ABCDE\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn abbreviated_options_preserve_stream_limits() {
    let input = b"AB\0ABC\0ABCDE\0";
    for (max_input_bytes, max_output_bytes, error) in [
        (input.len(), 10, None),
        (input.len() - 1, 10, Some("maxInputBytes")),
        (input.len(), 9, Some("maxOutputBytes")),
    ] {
        let mut shell = shell();
        shell.set_limits(ShellLimits {
            max_input_bytes,
            max_output_bytes,
            ..Default::default()
        });
        let result = shell.exec_with_stream(
            "strings --by=3",
            input
                .iter()
                .map(|&byte| Ok(vec![byte]))
                .collect::<Vec<_>>()
                .into_iter(),
        );
        if let Some(error) = error {
            let actual = result.unwrap_err();
            assert!(actual.contains(error), "{actual}");
        } else {
            let result = result.unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "ABC\nABCDE\n");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}
