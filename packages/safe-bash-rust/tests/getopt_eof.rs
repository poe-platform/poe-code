use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn getopt_matches_recorded_signed_char_eof_behavior() {
    // util-linux 2.39.3, Linux signed-char/C-locale profile. Reference executable
    // SHA-256: a6302a002049f070ea7539d4c29c1f7eba6dd470dc8f89f02652543641d615f6.
    // Recorded bytes only: maintained tests do not execute the native reference.
    let cases: &[(&str, i32, &[u8], &[u8])] = &[
        (r"getopt -o $'\xff' -- $'-\xff'", 0, b" --\n", b""),
        (
            r"getopt -o $'a\xff' -- first $'-a\xff' tail",
            0,
            b" -a -- 'tail'\n",
            b"",
        ),
        (
            r"getopt -o $'a\xffb' -- first $'-a\xffb' tail",
            0,
            b" -a -- '-a\xffb' 'tail'\n",
            b"",
        ),
        (r"getopt -o $'\xfe' -- $'-\xfe'", 0, b" -\xfe --\n", b""),
        (
            r"getopt -o $'a\xfeb' -- first $'-a\xfeb' tail",
            0,
            b" -a -\xfe -b -- 'first' 'tail'\n",
            b"",
        ),
        (
            "getopt -o ab -- first -ab tail",
            0,
            b" -a -b -- 'first' 'tail'\n",
            b"",
        ),
        (
            r"getopt -o $'\xfe:' -- first $'-\xfe' value tail",
            0,
            b" -\xfe 'value' -- 'first' 'tail'\n",
            b"",
        ),
        (
            "getopt -o a:b:: -- first -a value -boptional tail",
            0,
            b" -a 'value' -b 'optional' -- 'first' 'tail'\n",
            b"",
        ),
        (
            "getopt -o '' -l alpha:,beta -- first --alpha=value --beta tail",
            0,
            b" --alpha 'value' --beta -- 'first' 'tail'\n",
            b"",
        ),
        (
            r"getopt -o $'-a\xffb' -- first $'-a\xffb' tail",
            0,
            b" 'first' -a -- '-a\xffb' 'tail'\n",
            b"",
        ),
        (
            r"getopt -o a -- $'-\xff'",
            1,
            b" --\n",
            b"getopt: invalid option -- '\xff'\n",
        ),
        (
            r"getopt -o $'\xff:' -- first $'-\xff' value tail",
            0,
            b" -- 'tail'\n",
            b"",
        ),
        (
            r"getopt -o $'\xff:' -- $'-\xff'",
            1,
            b" --\n",
            b"getopt: option requires an argument -- '\xff'\n",
        ),
        (
            r"getopt -o $'\xff::' -- first $'-\xffvalue' tail",
            0,
            b" -- 'tail'\n",
            b"",
        ),
    ];
    for &(command, status, stdout, stderr) in cases {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell.exec(command).unwrap();
        assert!(!result.used_typescript_bridge, "{command}");
        assert_eq!(result.exit_code, status, "{command}");
        assert_eq!(stream_string_to_bytes(&result.stdout), stdout, "{command}");
        assert_eq!(stream_string_to_bytes(&result.stderr), stderr, "{command}");
    }
}
