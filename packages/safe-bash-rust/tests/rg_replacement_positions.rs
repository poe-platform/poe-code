use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn only_matching_replacements_use_expanded_offsets_with_original_line_bases() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded published rg and native ripgrep outputs; no host commands run here.
    for (args, input, expected) in [
        (
            "-Unob --column a -r XX",
            "aa\naa\n",
            "1:1:0:XX\n1:3:2:XX\n2:1:3:XX\n2:3:5:XX\n",
        ),
        (
            "-nob --column a -r XX",
            "aa\naa\n",
            "1:1:0:XX\n1:3:2:XX\n2:1:3:XX\n2:3:5:XX\n",
        ),
        (
            "-nob --column 'a+' -r X",
            "aaa aa a\n",
            "1:1:0:X\n1:3:2:X\n1:5:4:X\n",
        ),
        (
            "-nob --column 'a+' -r ''",
            "aaa aa a\n",
            "1:1:0:\n1:2:1:\n1:3:2:\n",
        ),
        (
            "-nob --column '(a+)' -r '$1$1'",
            "aa a\n",
            "1:1:0:aaaa\n1:6:5:aa\n",
        ),
        (
            "-nob --column é -r 🦊",
            "é é\né é",
            "1:1:0:🦊\n1:6:5:🦊\n2:1:6:🦊\n2:6:11:🦊\n",
        ),
        (
            "--crlf -nob --column a -r LONG",
            "a a\r\na a\r\n",
            "1:1:0:LONG\r\n1:6:5:LONG\r\n2:1:5:LONG\r\n2:6:10:LONG\r\n",
        ),
        (
            "-nob --column a",
            "aa\naa\n",
            "1:1:0:a\n1:2:1:a\n2:1:3:a\n2:2:4:a\n",
        ),
        (
            "--vimgrep a -r XX",
            "aa\n",
            "<stdin>:1:1:XXXX\n<stdin>:1:2:XXXX\n",
        ),
    ] {
        let command = format!("rg {args}");
        let result = shell
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
