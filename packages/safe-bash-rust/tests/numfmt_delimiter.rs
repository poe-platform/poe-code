use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn numfmt_validates_delimiters_before_conversion() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU coreutils 9.7 tests/misc/numfmt.pl: delim-err-1 and delim-4.
    // src/numfmt.c accepts an empty delimiter (NUL) or one byte, even in UTF-8.
    let diagnostic = "numfmt: the delimiter must be a single character\n";
    for (command, status, stdout, stderr) in [
        ("numfmt -d,, --to=si 1", 1, "", diagnostic),
        ("numfmt -d ',,' --to=si 1", 1, "", diagnostic),
        ("numfmt --delimiter=,, --to=si 1", 1, "", diagnostic),
        ("numfmt --delimiter ',,' --to=si 1", 1, "", diagnostic),
        ("numfmt -d,, -d, --to=si 1", 1, "", diagnostic),
        ("numfmt -d,, --help", 1, "", diagnostic),
        ("numfmt -dé --to=si 1", 1, "", diagnostic),
        ("LC_ALL=C.UTF-8 numfmt -dé --to=si 1", 1, "", diagnostic),
        (
            "numfmt --delimiter=: --from=auto 40M:60M",
            0,
            "40000000:60M\n",
            "",
        ),
        ("numfmt -d, --to=si 1000,label", 0, "1.0k,label\n", ""),
        ("numfmt -d '' --to=si 1000", 0, "1.0k\n", ""),
        (
            "numfmt -d $'\\xff' --field=2 --to=si $'label\\xff1000'",
            0,
            "label\u{e0ff}1.0k\n",
            "",
        ),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (status, stdout, stderr),
            "{command}"
        );
        assert!(!result.used_typescript_bridge, "{command}");
    }
}
