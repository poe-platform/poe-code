use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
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
    let setup = shell
        .exec(
            "mkdir -p r/empty r/sub; printf a > r/a.txt; printf bbbb > r/b.js; \
             printf zz > r/z.txt; printf cc > r/sub/c.txt",
        )
        .unwrap();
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
    assert!(!result.used_typescript_bridge, "{args}");
}

// The reproduction records tree 2.2.1 output; same-filesystem neighboring
// controls were also captured with tree 2.1.1. CI uses only the Rust runtime.
#[test]
fn one_filesystem_matches_recorded_tree_2_2_1_output() {
    let mut shell = shell();
    for args in ["r", "-x r", "-xx r"] {
        assert_tree(
            &mut shell,
            args,
            "r\n|-- a.txt\n|-- b.js\n|-- empty\n|-- sub\n|   `-- c.txt\n`-- z.txt\n\n3 directories, 4 files\n",
        );
    }
}

#[test]
fn one_filesystem_preserves_grouped_flags_and_filters() {
    let mut shell = shell();
    assert_tree(
        &mut shell,
        "-xd r",
        "r\n|-- empty\n`-- sub\n\n3 directories\n",
    );
    assert_tree(
        &mut shell,
        "-x --prune -P '*.txt' r",
        "r\n|-- a.txt\n|-- sub\n|   `-- c.txt\n`-- z.txt\n\n2 directories, 3 files\n",
    );
    assert_tree(
        &mut shell,
        "-xL 1 r",
        "r\n|-- a.txt\n|-- b.js\n|-- empty\n|-- sub\n`-- z.txt\n\n3 directories, 3 files\n",
    );
}

#[test]
fn one_filesystem_lists_mount_points_but_only_descends_on_each_roots_filesystem() {
    let root = Arc::new(MemoryVfs::new().fuse());
    let mut setup_shell = Shell::new(
        root.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = setup_shell
        .exec("mkdir -p r/local; touch r/local/a")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let mounts = MountFuse::new(vec![
        FuseMount {
            path: "/".into(),
            core: root,
            read_only: false,
        },
        FuseMount {
            path: "/r/mnt".into(),
            core: Arc::new(MemoryVfs::new().fuse()),
            read_only: false,
        },
    ])
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(mounts),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell.exec("touch r/mnt/b").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    // Keep the memory filesystem's built-in devices out of this fixture.
    assert_tree(
        &mut shell,
        "-I dev r",
        "r\n|-- local\n|   `-- a\n`-- mnt\n    `-- b\n\n3 directories, 2 files\n",
    );
    for args in ["-x -I dev r", "-xl -I dev r"] {
        assert_tree(
            &mut shell,
            args,
            "r\n|-- local\n|   `-- a\n`-- mnt\n\n3 directories, 1 file\n",
        );
    }
    assert_tree(
        &mut shell,
        "-x -I dev r/local r/mnt",
        "r/local\n`-- a\nr/mnt\n`-- b\n\n2 directories, 2 files\n",
    );
    assert_tree(
        &mut shell,
        "-xJi -I dev r",
        "[{\"type\":\"directory\",\"name\":\"r\",\"contents\":[{\"type\":\"directory\",\"name\":\"local\",\"contents\":[{\"type\":\"file\",\"name\":\"a\"}]},{\"type\":\"directory\",\"name\":\"mnt\"}]},{\"type\":\"report\",\"directories\":3,\"files\":1}]\n",
    );
}
