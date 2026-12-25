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
fn tree_options_reorder_children_and_preserve_orphans() {
    // Recorded util-linux tree structure, using the portable ASCII branch contract.
    let input = "2 1 child\n1 0 root\n3 1 sibling\n4 9 orphan\n";
    for (options, expected) in [
        (
            "--tree-id 1 --tree-parent 2 --tree 3",
            "1  0  root\n2  1  |-child\n3  1  `-sibling\n4  9  orphan\n",
        ),
        (
            "-i 1 -p 2 -r 3 -H 1,2",
            "root\n|-child\n`-sibling\norphan\n",
        ),
        (
            "-N ID,PARENT,NAME --tree-id ID --tree-parent PARENT --tree NAME",
            "ID  PARENT  NAME\n1   0       root\n2   1       |-child\n3   1       `-sibling\n4   9       orphan\n",
        ),
        (
            "-N ID,PARENT,NAME -iID -pPARENT -rNAME -HID,PARENT -ONAME",
            "NAME\nroot\n|-child\n`-sibling\norphan\n",
        ),
        (
            "--tree-id=1 --tree-parent=2 --tree=3 -H3",
            "1  0\n2  1\n3  1\n4  9\n",
        ),
    ] {
        let mut shell = shell();
        for file_input in [false, true] {
            let command = if file_input {
                format!("printf %s '{input}' > input; column {options} input")
            } else {
                format!("printf %s '{input}' | column {options}")
            };
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {result:?}");
            assert_eq!(result.stdout, expected, "{command}");
            assert_eq!(result.stderr, "", "{command}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn tree_handles_nested_branches_cycles_duplicates_and_missing_cells() {
    for (input, expected) in [
        (
            "1 0 A\n2 1 AA\n3 1 AB\n4 2 AAA\n5 2 AAB\n",
            "A\n|-AA\n| |-AAA\n| `-AAB\n`-AB\n",
        ),
        ("1 1 A\n2 1 AA\n", "A\n`-AA\n"),
        ("1 2 A\n2 1 B\n", "A\n`-B\n"),
        ("1 2 A\n2 3 B\n3 1 C\n", "B\n`-A\n  `-C\n"),
        ("1 0 A\n1 0 B\n2 1\n", "A\n`-\nB\n"),
    ] {
        let result = shell()
            .exec(&format!("printf %s '{input}' | column -i1 -p2 -r3 -H1,2"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input}: {result:?}");
        assert_eq!(result.stdout, expected, "{input}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn tree_rejects_missing_arguments_and_invalid_selectors() {
    for options in [
        "-r3",
        "-r3 -i1",
        "-r3 -p2",
        "-r",
        "-i",
        "-p",
        "--tree",
        "--tree-id",
        "--tree-parent",
        "-r3 -i1 -p2 -r0",
        "-r3 -i1 -p2 -r4",
        "-r3 -i1 -p2 -rmissing",
        "-r3 -i1 -p2 -r1,2",
        "-r3 -i1 -p2 -r1-2",
        "-r3 -i1 -p2 -r ''",
        "-r3 -i1 -p2 -x",
        "-r3 -i4 -p2",
        "-r3 -i1 -p4",
    ] {
        let result = shell()
            .exec(&format!("printf '1 0 A\\n' | column {options}"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{options}: {result:?}");
        assert_eq!(result.stdout, "", "{options}");
        assert!(result.stderr.contains("column: EINVAL:"), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn tree_accepts_chunked_input_and_obeys_execution_limits() {
    let input = b"2 1 child\n1 0 root\n";
    let mut shell = shell();
    let result = shell
        .exec_with_stream("column -i1 -p2 -r3", input.iter().map(|&b| Ok(vec![b])))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "1  0  root\n2  1  `-child\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    for (command, limits, expected) in [
        (
            "head -c1; column -i1 -p2 -r3",
            ShellLimits {
                max_input_bytes: input.len() - 1,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            "column -i1 -p2 -r3",
            ShellLimits {
                max_output_bytes: 10,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            "column -i1 -p2 -r3",
            ShellLimits {
                max_loop_iterations: 1,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
    ] {
        shell.set_limits(limits);
        let error = shell
            .exec_with_stream(command, input.iter().map(|&b| Ok(vec![b])))
            .unwrap_err();
        assert!(error.contains(expected), "{error}");
    }
}

#[test]
fn deep_hidden_trees_need_no_recursive_traversal_or_prefix_storage() {
    let input: String = (1..=4000)
        .map(|id| format!("{id} {} x\n", id - 1))
        .collect();
    let result = shell()
        .exec_with_stream(
            "column -i1 -p2 -r3 -H3",
            std::iter::once(Ok(input.into_bytes())),
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout.lines().count(), 4000);
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn tree_metadata_and_deep_prefixes_are_bounded() {
    let input: String = (1..=200).map(|id| format!("{id} {} x\n", id - 1)).collect();
    let mut shell = shell();
    shell.set_limits(ShellLimits {
        max_memory_bytes: 40_000,
        ..Default::default()
    });
    let control = shell
        .exec_with_stream("column -t", std::iter::once(Ok(input.as_bytes().to_vec())))
        .unwrap();
    assert_eq!(control.exit_code, 0, "{control:?}");
    let error = shell
        .exec_with_stream(
            "column -i1 -p2 -r3 -H3",
            std::iter::once(Ok(input.as_bytes().to_vec())),
        )
        .unwrap_err();
    assert!(error.contains("Memory budget exceeded"), "{error}");

    shell.set_limits(ShellLimits {
        max_output_bytes: 1024,
        ..Default::default()
    });
    let error = shell
        .exec_with_stream(
            "column -i1 -p2 -r3",
            std::iter::once(Ok(input.into_bytes())),
        )
        .unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}

#[test]
fn empty_input_and_relationship_options_without_tree_preserve_table_behavior() {
    for (command, expected) in [
        ("column -i1 -p2 -r3", ""),
        (
            "printf '2 1 child\\n1 0 root\\n' | column -t -i1 -p2",
            "2  1  child\n1  0  root\n",
        ),
    ] {
        let result = shell().exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}
