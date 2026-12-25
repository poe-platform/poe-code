use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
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
    let setup = shell.exec("mkdir -p r/sub/deep/empty; printf 1 > r/sub/one.ts; printf 22 > r/sub/two.js; printf 333 > r/sub/deep/end.ts; ln -s sub r/linkdir").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    shell
}

fn assert_tree(shell: &mut Shell, args: &str, expected: &str) {
    let result = shell
        .exec(&format!("LC_ALL=C TZ=UTC0 tree {args}"))
        .unwrap();
    assert_eq!(
        (result.exit_code, result.stderr.as_str()),
        (0, ""),
        "{args}"
    );
    assert_eq!(result.stdout, expected, "{args}");
    assert!(!result.used_typescript_bridge);
}

// Recorded tree 2.2.1 reproduction; neighboring JSON output also checked with 2.1.1.
const LISTING: &str =
    "r/linkdir\n|-- deep\n|   |-- empty\n|   `-- end.ts\n|-- one.ts\n`-- two.js\n";

#[test]
fn directory_link_operands_are_traversed_with_and_without_follow() {
    let mut shell = shell();
    for args in ["r/linkdir", "-l r/linkdir"] {
        assert_tree(
            &mut shell,
            args,
            &format!("{LISTING}\n3 directories, 3 files\n"),
        );
    }
    assert_tree(
        &mut shell,
        "-l r/linkdir r/linkdir",
        &format!("{LISTING}{LISTING}\n6 directories, 6 files\n"),
    );
    assert_tree(
        &mut shell,
        "-L1 r/linkdir",
        "r/linkdir\n|-- deep\n|-- one.ts\n`-- two.js\n\n2 directories, 2 files\n",
    );
    assert_tree(
        &mut shell,
        "--prune r/linkdir",
        "r/linkdir\n|-- deep\n|   `-- end.ts\n|-- one.ts\n`-- two.js\n\n2 directories, 3 files\n",
    );
    assert_tree(
        &mut shell,
        "-Ji r/linkdir",
        "[{\"type\":\"link\",\"name\":\"r/linkdir\",\"contents\":[{\"type\":\"directory\",\"name\":\"deep\",\"contents\":[{\"type\":\"directory\",\"name\":\"empty\"},{\"type\":\"file\",\"name\":\"end.ts\"}]},{\"type\":\"file\",\"name\":\"one.ts\"},{\"type\":\"file\",\"name\":\"two.js\"}]},{\"type\":\"report\",\"directories\":3,\"files\":3}]\n",
    );
}

#[test]
fn root_link_traversal_preserves_nested_links_and_cycle_detection() {
    let mut shell = shell();
    assert_eq!(shell.exec("ln -s . r/sub/back").unwrap().exit_code, 0);
    for (args, cycle) in [
        ("r/linkdir", ""),
        ("-l r/linkdir", "  [recursive, not followed]"),
    ] {
        let listing = LISTING.replace("|-- deep", &format!("|-- back -> .{cycle}\n|-- deep"));
        assert_tree(
            &mut shell,
            args,
            &format!("{listing}\n4 directories, 3 files\n"),
        );
    }
}
