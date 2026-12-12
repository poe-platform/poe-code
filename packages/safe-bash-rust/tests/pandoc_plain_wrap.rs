use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn plain_wrap_matches_recorded_pandoc_3_11_output() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (input, wrapped) in [
        ("one two three four five\n", "one two\nthree\nfour\nfive\n"),
        ("one four five\n", "one four\nfive\n"),
        ("extraordinary word\n", "extraordinary\nword\n"),
        ("one two  \nthree four\n", "one two\nthree\nfour\n"),
    ] {
        for columns in ["--columns=8", "--columns 8"] {
            for wrap in ["auto", "none"] {
                let result = shell
                    .exec_with_options(
                        &format!("pandoc -f gfm -t plain {columns} --wrap={wrap}"),
                        ExecOptions {
                            stdin: Some(input.into()),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                let unwrapped = input.replace("  \n", "\n");
                assert_eq!(
                    result.stdout,
                    if wrap == "auto" { wrapped } else { &unwrapped }
                );
            }
        }
    }
}
