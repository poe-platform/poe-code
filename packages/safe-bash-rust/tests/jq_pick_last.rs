use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn last_retains_its_negative_path_without_the_typescript_bridge() {
    // Recorded jq expectations; no reference process runs in this test.
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (input, filter, expected) in [
        (
            "[1,2]",
            "try pick(last) catch .",
            "\"Out of bounds negative array index\"\n",
        ),
        (
            "[]",
            "try pick(last) catch .",
            "\"Out of bounds negative array index\"\n",
        ),
        (
            "null",
            "try pick(last) catch .",
            "\"Out of bounds negative array index\"\n",
        ),
        (
            "{\"items\":[1,2]}",
            "try pick(.items | last) catch .",
            "\"Out of bounds negative array index\"\n",
        ),
        (
            "[[1,2],[3,4]]",
            "try pick(first | last) catch .",
            "\"Out of bounds negative array index\"\n",
        ),
        ("[1,2]", "path(last)", "[-1]\n"),
        (
            "{\"items\":[1,2]}",
            "path(.items | last)",
            "[\"items\",-1]\n",
        ),
        ("[1,2]", "pick(first)", "[1]\n"),
        ("[1,2]", "pick(first,last)", "[2]\n"),
        (
            "{\"items\":[1,2]}",
            "pick(.items | (first,last))",
            "{\"items\":[2]}\n",
        ),
        ("[1,2]", "last = 9", "[1,9]\n"),
        ("[1,2]", "last |= . + 1", "[1,3]\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("jq -c '{filter}'"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input} | {filter}: {result:?}");
        assert_eq!(result.stdout, expected, "{input} | {filter}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}
