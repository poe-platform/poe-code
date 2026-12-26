#![cfg(not(target_arch = "wasm32"))]

use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn python_rename_and_link_use_independent_retained_directory_handles() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/work".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec(r#"python -c '
import os
for operation in (os.rename, os.link):
    for destination in ("same", "different", "moved"):
        prefix = operation.__name__ + "_" + destination
        os.mkdir(prefix)
        os.chdir(prefix)
        os.mkdir("d1")
        os.mkdir("d2")
        with open("d1/a", "w") as out:
            out.write("hello")
        source = os.open("d1", os.O_RDONLY)
        target = os.open("d1" if destination == "same" else "d2", os.O_RDONLY)
        if destination == "moved":
            os.rename("d1", "moved1")
            os.rename("d2", "moved2")
            os.mkdir("d1")
            os.mkdir("d2")
        operation("a", "b", src_dir_fd=source, dst_dir_fd=target)
        source_path = "moved1/a" if destination == "moved" else "d1/a"
        target_path = {"same": "d1/b", "different": "d2/b", "moved": "moved2/b"}[destination]
        print(operation.__name__, destination, open(target_path).read(), os.path.exists(source_path))
        if operation is os.link:
            assert os.stat(source_path).st_ino == os.stat(target_path).st_ino
        if destination == "moved":
            assert not os.listdir("d1") and not os.listdir("d2")
        os.close(source)
        os.close(target)
        os.chdir("..")
'"#).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(
        result.stdout,
        concat!(
            "rename same hello False\n",
            "rename different hello False\n",
            "rename moved hello False\n",
            "link same hello True\n",
            "link different hello True\n",
            "link moved hello True\n",
        )
    );
    assert!(!result.used_typescript_bridge);
}
