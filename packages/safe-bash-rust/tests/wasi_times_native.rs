#![cfg(not(target_arch = "wasm32"))]

use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn check(script: &str, expected: &str) {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/work".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec(script).unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, expected, ""),
        "{script}"
    );
    assert!(!result.used_typescript_bridge);
}

// Compact reference outputs recorded with native Ruby and CPython.
#[test]
fn ruby_utime_file() {
    check(
        r#"ruby -e 'File.write("a","hello"); File.utime(Time.at(123),Time.at(456),"a"); s=File.stat("a"); puts [s.atime.to_i,s.mtime.to_i].join(" "); puts File.read("a")'"#,
        "123 456\nhello\n",
    );
}

#[test]
fn ruby_utime_directory() {
    check(
        r#"ruby -e 'Dir.mkdir("d"); File.write("d/a","hello"); File.utime(Time.at(123),Time.at(456),"d"); s=File.stat("d"); puts [s.atime.to_i,s.mtime.to_i].join(" "); puts File.read("d/a")'"#,
        "123 456\nhello\n",
    );
}

#[test]
fn ruby_utime_follows_symlink() {
    check(
        r#"ruby -e 'File.write("a","hello"); File.symlink("a","link"); File.utime(Time.at(123),Time.at(456),"link"); s=File.stat("a"); puts [s.atime.to_i,s.mtime.to_i].join(" "); puts File.readlink("link"); puts File.read("a")'"#,
        "123 456\na\nhello\n",
    );
}

#[test]
fn python_utime_path() {
    check(
        r#"printf hello > a; python -c 'import os; os.utime("a", ns=(123000000000, 456000000000)); s=os.stat("a"); print(s.st_atime_ns, s.st_mtime_ns); print(open("a").read())'"#,
        "123000000000 456000000000\nhello\n",
    );
}

#[test]
fn python_utime_open_fd() {
    check(
        r#"printf hello > a; python -c 'import os; f=os.open("a", os.O_RDWR); os.utime(f, ns=(123000000000, 456000000000)); s=os.fstat(f); os.close(f); print(s.st_atime_ns, s.st_mtime_ns); print(open("a").read())'"#,
        "123000000000 456000000000\nhello\n",
    );
}

#[test]
fn python_utime_dirfd() {
    check(
        r#"printf hello > a; python -c 'import os; d=os.open(".", os.O_RDONLY); os.utime("a", ns=(123000000000, 456000000000), dir_fd=d); os.close(d); s=os.stat("a"); print(s.st_atime_ns, s.st_mtime_ns); print(open("a").read())'"#,
        "123000000000 456000000000\nhello\n",
    );
}

#[test]
fn python_wasi_file_controls() {
    check(
        r#"printf hello > a; python -c 'import os; f=os.open("a", os.O_RDWR); os.lseek(f, 1, 0); print(os.pread(f, 2, 2)); print(os.pwrite(f, b"XY", 3)); print(os.lseek(f, 0, 1)); os.ftruncate(f, 4); print(os.fstat(f).st_size); os.close(f); os.symlink("a", "link"); print(os.readlink("link")); print(open("link").read())'"#,
        "b'll'\n2\n1\n4\na\nhelX\n",
    );
}
