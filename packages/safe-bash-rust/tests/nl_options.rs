use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn every_option_is_validated_before_a_later_override() {
    // The first four cases were recorded with GNU coreutils 9.7 and 9.10;
    // the remaining cases also match GNU coreutils 9.4, LC_ALL=C, TZ=UTC0.
    // No reference executable runs in CI.
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for args in [
        "-b bad -b a",
        "-n bad -n rn",
        "-v bad -v 1",
        "-w 0 -w 1",
        "-h bad -h n",
        "-f bad -f n",
        "-i bad -i 1",
        "-l bad -l 1",
        "-v 9223372036854775808 -v 1",
        "-i -9223372036854775809 -i 1",
        "-w 18446744073709551616 -w 1",
        "-l -1 -l 1",
        "-b 'p[' -b a",
        "-h 'p[' -h n",
        "-f 'p[' -f n",
        "-bbad -ba",
        "-pnbad -nrn",
        "--body-numbering=bad --body-numbering=a",
        "--number-format=bad --number-format=rn",
        "--starting-line-number=bad --starting-line-number=1",
        "--number-width=0 --number-width=1",
    ] {
        let result = shell
            .exec_with_options(
                &format!("LC_ALL=C TZ=UTC0 nl {args}"),
                ExecOptions {
                    stdin: Some("A\n\nB\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 1, "{args}: {result:?}");
        assert_eq!(result.stdout.as_bytes(), b"", "{args}");
        assert!(!result.stderr.is_empty(), "{args}");
        assert!(!result.used_typescript_bridge, "{args}");
    }
}

#[test]
fn valid_repetitions_keep_the_last_value() {
    // Recorded with GNU coreutils 9.4, LC_ALL=C, TZ=UTC0.
    let (mut shell, _) = Shell::with_memory_fs();
    for (args, expected) in [
        ("-b n -b a", "     1\tA\n     2\t\n     3\tB\n"),
        ("-b a -b t", "     1\tA\n       \n     2\tB\n"),
        ("-n ln -n rz", "000001\tA\n       \n000002\tB\n"),
        ("-v 9 -v 2", "     2\tA\n       \n     3\tB\n"),
        ("-i 9 -i 2", "     1\tA\n       \n     3\tB\n"),
        ("-w 9 -w 1", "1\tA\n  \n2\tB\n"),
        ("-b a -l 2 -l 1", "     1\tA\n     2\t\n     3\tB\n"),
        ("-s : -s /", "     1/A\n       \n     2/B\n"),
        ("-b 'pA' -b 'pB'", "       A\n       \n     1\tB\n"),
        ("-b 'pA' -b n", "       A\n       \n       B\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("LC_ALL=C TZ=UTC0 nl {args}"),
                ExecOptions {
                    stdin: Some("A\n\nB\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stdout.as_bytes(), expected.as_bytes(), "{args}");
        assert_eq!(result.stderr, "", "{args}");
        assert!(!result.used_typescript_bridge, "{args}");
    }
}

#[test]
fn an_override_cannot_hide_the_native_width_limit() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec("printf 'A\\n' | nl -w9007199254740992 -w1")
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "nl: invalid number '9007199254740992'\n");
    assert!(!result.used_typescript_bridge);
}
