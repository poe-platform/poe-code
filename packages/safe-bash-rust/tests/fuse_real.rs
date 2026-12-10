#![cfg(all(
    target_os = "linux",
    any(target_arch = "x86_64", target_arch = "aarch64")
))]
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::real::RealFuse;
use std::os::unix::{ffi::OsStringExt, fs::symlink};
use std::path::PathBuf;
#[path = "support/fuse_async.rs"]
mod fuse_async;

struct Tree(PathBuf);
impl Tree {
    fn new() -> Self {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../out/fuse-real-tests")
            .join(format!(
                "{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            ));
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}
impl Drop for Tree {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn real_clone_file_preserves_inode_links_and_open_handles() {
    use std::os::unix::fs::{FileExt, MetadataExt, PermissionsExt};

    let tree = Tree::new();
    let source_path = tree.0.join("source");
    let destination_path = tree.0.join("destination");
    std::fs::write(&source_path, b"new whole-file contents").unwrap();
    std::fs::write(&destination_path, b"old").unwrap();
    std::fs::set_permissions(&destination_path, std::fs::Permissions::from_mode(0o640)).unwrap();
    std::fs::hard_link(&destination_path, tree.0.join("alias")).unwrap();
    let reader = std::fs::File::open(&destination_path).unwrap();
    let before = reader.metadata().unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let source = fs
        .lookup(fs.root(), b"source", &Default::default())
        .unwrap();
    let destination = fs
        .lookup(fs.root(), b"destination", &Default::default())
        .unwrap();
    let open = FuseOpenOptions {
        access: FuseAccess::ReadWrite,
        synchronization: None,
        write_operation: None,
        special: None,
    };
    let source_fh = fuse_async::block_on(fs.open(source.ino, &open, &Default::default())).unwrap();
    let destination_fh =
        fuse_async::block_on(fs.open(destination.ino, &open, &Default::default())).unwrap();
    let observer_fh = fuse_async::block_on(fs.open(
        destination.ino,
        &FuseOpenOptions {
            access: FuseAccess::Read,
            ..open
        },
        &Default::default(),
    ))
    .unwrap();

    for bytes in [
        b"new whole-file contents".as_slice(),
        b"same size new contents!",
    ] {
        std::fs::write(&source_path, bytes).unwrap();
        let guard = FuseGetattrOptions {
            expected: fs.getattr(destination.ino, Some(destination_fh), &Default::default()).unwrap().revision,
            ..Default::default()
        };
        fuse_async::block_on(fs.clone_file(
            source.ino,
            source_fh,
            destination.ino,
            destination_fh,
            &Default::default(),
        ))
        .unwrap();
        assert!(fs.getattr(destination.ino, Some(observer_fh), &guard).unwrap_err().starts_with("EAGAIN:"));
        assert_eq!(std::fs::read(&destination_path).unwrap(), bytes);
        assert_eq!(std::fs::read(tree.0.join("alias")).unwrap(), bytes);
        assert_eq!(
            fs.read(destination.ino, observer_fh, 0, 100, &Default::default())
                .unwrap(),
            bytes
        );
        let mut buffer = vec![0; bytes.len() + 1];
        let count = reader.read_at(&mut buffer, 0).unwrap();
        assert_eq!(&buffer[..count], bytes);
        let after = reader.metadata().unwrap();
        assert_eq!(
            (after.dev(), after.ino(), after.nlink(), after.mode()),
            (before.dev(), before.ino(), before.nlink(), before.mode())
        );
        let stat = fs
            .getattr(destination.ino, Some(destination_fh), &Default::default())
            .unwrap();
        assert_ne!(stat.revision, destination.stat.revision);
        assert!(!stat.atomic_publication && !stat.preserve_identity_publication);
        assert!(!fs.supports_atomic_observations());
        assert!(
            fs.file_info(destination.ino, destination_fh, &Default::default())
                .unwrap()
                .publication
                .is_none()
        );
    }
    fs.write(source.ino, source_fh, 0, b"SRC", &Default::default())
        .unwrap();
    assert_eq!(
        fs.read(destination.ino, observer_fh, 0, 4, &Default::default())
            .unwrap(),
        b"same"
    );
    fs.write(
        destination.ino,
        destination_fh,
        0,
        b"DST",
        &Default::default(),
    )
    .unwrap();
    assert_eq!(
        fs.read(source.ino, source_fh, 0, 3, &Default::default())
            .unwrap(),
        b"SRC"
    );
    fuse_async::block_on(fs.destroy()).unwrap();
}

#[test]
fn real_clone_file_refuses_shrinking_without_changing_either_inode() {
    use std::os::unix::fs::MetadataExt;

    let tree = Tree::new();
    let source_path = tree.0.join("source");
    let destination_path = tree.0.join("destination");
    std::fs::write(&source_path, b"").unwrap();
    std::fs::write(&destination_path, vec![b'd'; 8192]).unwrap();
    let before = std::fs::metadata(&destination_path).unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let source = fs
        .lookup(fs.root(), b"source", &Default::default())
        .unwrap();
    let destination = fs
        .lookup(fs.root(), b"destination", &Default::default())
        .unwrap();
    let open = FuseOpenOptions {
        access: FuseAccess::Read,
        synchronization: None,
        write_operation: None,
        special: None,
    };
    let source_fh = fuse_async::block_on(fs.open(source.ino, &open, &Default::default())).unwrap();
    let destination_fh = fuse_async::block_on(fs.open(
        destination.ino,
        &FuseOpenOptions {
            access: FuseAccess::Write,
            ..open
        },
        &Default::default(),
    ))
    .unwrap();
    for size in [0, 3, 4096] {
        let bytes = vec![b's'; size];
        std::fs::write(&source_path, &bytes).unwrap();
        let failure = fuse_async::block_on(fs.clone_file(
            source.ino,
            source_fh,
            destination.ino,
            destination_fh,
            &Default::default(),
        ))
        .unwrap_err();
        assert!(failure.starts_with("ENOTSUP:"), "{failure}");
        assert_eq!(std::fs::read(&destination_path).unwrap(), vec![b'd'; 8192]);
        assert_eq!(std::fs::read(&source_path).unwrap(), bytes);
        let after = std::fs::metadata(&destination_path).unwrap();
        assert_eq!(
            (
                after.ino(),
                after.len(),
                after.mtime(),
                after.mtime_nsec(),
                after.ctime(),
                after.ctime_nsec()
            ),
            (
                before.ino(),
                before.len(),
                before.mtime(),
                before.mtime_nsec(),
                before.ctime(),
                before.ctime_nsec()
            )
        );
    }
    fuse_async::block_on(fs.destroy()).unwrap();
}

#[test]
fn real_clone_file_rejects_invalid_foreign_and_incompatible_handles() {
    let tree = Tree::new();
    std::fs::write(tree.0.join("source"), b"new contents").unwrap();
    std::fs::write(tree.0.join("destination"), b"old").unwrap();
    std::fs::hard_link(tree.0.join("destination"), tree.0.join("alias")).unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let other = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let source = fs
        .lookup(fs.root(), b"source", &Default::default())
        .unwrap();
    let destination = fs
        .lookup(fs.root(), b"destination", &Default::default())
        .unwrap();
    let alias = fs.lookup(fs.root(), b"alias", &Default::default()).unwrap();
    let open = |ino, access| {
        fuse_async::block_on(fs.open(
            ino,
            &FuseOpenOptions {
                access,
                synchronization: None,
                write_operation: None,
                special: None,
            },
            &Default::default(),
        ))
        .unwrap()
    };
    let source_fh = open(source.ino, FuseAccess::Read);
    let source_write = open(source.ino, FuseAccess::Write);
    let destination_fh = open(destination.ino, FuseAccess::ReadWrite);
    let destination_read = open(destination.ino, FuseAccess::Read);
    let alias_fh = open(alias.ino, FuseAccess::ReadWrite);
    let retired = open(destination.ino, FuseAccess::Write);
    fs.release(destination.ino, retired, &Default::default())
        .unwrap();
    let foreign = other
        .lookup(other.root(), b"source", &Default::default())
        .unwrap();
    let foreign_fh = fuse_async::block_on(other.open(
        foreign.ino,
        &FuseOpenOptions {
            access: FuseAccess::ReadWrite,
            synchronization: None,
            write_operation: None,
            special: None,
        },
        &Default::default(),
    ))
    .unwrap();
    let invalid = FuseFileHandle {
        id: u64::MAX,
        ..source_fh
    };
    for (src, src_fh, dst, dst_fh, code) in [
        (
            destination.ino,
            destination_fh,
            destination.ino,
            destination_fh,
            "EINVAL:",
        ),
        (
            alias.ino,
            alias_fh,
            destination.ino,
            destination_fh,
            "EINVAL:",
        ),
        (
            source.ino,
            source_write,
            destination.ino,
            destination_fh,
            "EBADF:",
        ),
        (
            source.ino,
            source_fh,
            destination.ino,
            destination_read,
            "EBADF:",
        ),
        (
            source.ino,
            destination_fh,
            destination.ino,
            destination_fh,
            "EBADF:",
        ),
        (source.ino, source_fh, destination.ino, source_fh, "EBADF:"),
        (
            source.ino,
            invalid,
            destination.ino,
            destination_fh,
            "EBADF:",
        ),
        (source.ino, source_fh, destination.ino, invalid, "EBADF:"),
        (source.ino, source_fh, destination.ino, retired, "EBADF:"),
        (
            foreign.ino,
            foreign_fh,
            destination.ino,
            destination_fh,
            "EBADF:",
        ),
        (source.ino, source_fh, foreign.ino, foreign_fh, "EBADF:"),
        (
            source.ino,
            foreign_fh,
            destination.ino,
            destination_fh,
            "EBADF:",
        ),
        (source.ino, source_fh, destination.ino, foreign_fh, "EBADF:"),
        (
            fs.root(),
            source_fh,
            destination.ino,
            destination_fh,
            "EBADF:",
        ),
        (source.ino, source_fh, fs.root(), destination_fh, "EBADF:"),
    ] {
        let failure =
            fuse_async::block_on(fs.clone_file(src, src_fh, dst, dst_fh, &Default::default()))
                .unwrap_err();
        assert!(failure.starts_with(code), "{failure}; expected {code}");
        assert_eq!(
            std::fs::read(tree.0.join("source")).unwrap(),
            b"new contents"
        );
        assert_eq!(std::fs::read(tree.0.join("destination")).unwrap(), b"old");
    }
    fuse_async::block_on(fs.destroy()).unwrap();
    fuse_async::block_on(other.destroy()).unwrap();
}

#[test]
fn real_clone_file_uses_retained_handles_after_unlink_and_forget() {
    let tree = Tree::new();
    std::fs::write(tree.0.join("source"), b"retained contents").unwrap();
    std::fs::write(tree.0.join("destination"), b"old").unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let source = fs
        .lookup(fs.root(), b"source", &Default::default())
        .unwrap();
    let destination = fs
        .lookup(fs.root(), b"destination", &Default::default())
        .unwrap();
    let open = FuseOpenOptions {
        access: FuseAccess::ReadWrite,
        synchronization: None,
        write_operation: None,
        special: None,
    };
    let source_fh = fuse_async::block_on(fs.open(source.ino, &open, &Default::default())).unwrap();
    let destination_fh =
        fuse_async::block_on(fs.open(destination.ino, &open, &Default::default())).unwrap();
    for (name, ino) in [("source", source.ino), ("destination", destination.ino)] {
        std::fs::remove_file(tree.0.join(name)).unwrap();
        std::fs::write(tree.0.join(name), b"replacement").unwrap();
        fs.forget(ino, 1).unwrap();
    }
    fuse_async::block_on(fs.clone_file(
        source.ino,
        source_fh,
        destination.ino,
        destination_fh,
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        fs.read(destination.ino, destination_fh, 0, 100, &Default::default())
            .unwrap(),
        b"retained contents"
    );
    for (name, ino, fh) in [
        ("source", source.ino, source_fh),
        ("destination", destination.ino, destination_fh),
    ] {
        assert_eq!(std::fs::read(tree.0.join(name)).unwrap(), b"replacement");
        fs.release(ino, fh, &Default::default()).unwrap();
        assert!(
            fs.getattr(ino, None, &Default::default())
                .unwrap_err()
                .starts_with("EBADF:")
        );
    }
}

#[test]
fn real_clone_file_checks_cancellation_and_admission_when_polled() {
    let tree = Tree::new();
    std::fs::write(tree.0.join("source"), b"new contents").unwrap();
    std::fs::write(tree.0.join("destination"), b"old").unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let source = fs
        .lookup(fs.root(), b"source", &Default::default())
        .unwrap();
    let destination = fs
        .lookup(fs.root(), b"destination", &Default::default())
        .unwrap();
    let open = FuseOpenOptions {
        access: FuseAccess::ReadWrite,
        synchronization: None,
        write_operation: None,
        special: None,
    };
    let source_fh = fuse_async::block_on(fs.open(source.ino, &open, &Default::default())).unwrap();
    let destination_fh =
        fuse_async::block_on(fs.open(destination.ino, &open, &Default::default())).unwrap();
    let options = FuseOptions::default();
    drop(fs.clone_file(
        source.ino,
        source_fh,
        destination.ino,
        destination_fh,
        &options,
    ));
    assert_eq!(std::fs::read(tree.0.join("destination")).unwrap(), b"old");
    let cancel = safe_bash_rust::CancellationToken::new();
    let cancelled = FuseOptions {
        cancel: Some(&cancel),
        ..Default::default()
    };
    let operation = fs.clone_file(
        source.ino,
        source_fh,
        destination.ino,
        destination_fh,
        &cancelled,
    );
    cancel.cancel();
    assert!(
        fuse_async::block_on(operation)
            .unwrap_err()
            .starts_with("ECANCELED:")
    );
    assert_eq!(std::fs::read(tree.0.join("destination")).unwrap(), b"old");
    let operation = fs.clone_file(
        source.ino,
        source_fh,
        destination.ino,
        destination_fh,
        &options,
    );
    let destruction = fs.destroy();
    assert!(
        fuse_async::block_on(operation)
            .unwrap_err()
            .starts_with("EBADF:")
    );
    assert_eq!(std::fs::read(tree.0.join("destination")).unwrap(), b"old");
    fuse_async::block_on(destruction).unwrap();
}

#[cfg(not(target_feature = "crt-static"))]
#[test]
fn real_clone_file_normalizes_ioctl_errors_without_fallback() {
    use std::os::unix::fs::MetadataExt;

    if std::env::var_os("REAL_FUSE_CLONE_ERRNO").is_none() {
        let fixture = Tree::new();
        let source = fixture.0.join("clone-error.c");
        let library = fixture.0.join("clone-error.so");
        // Each child performs one clone. Fail the process on a retry, or on an
        // ioctl other than FICLONE, so no alternate mutation can go unnoticed.
        std::fs::write(
            &source,
            r#"
#include <errno.h>
#include <stdlib.h>
#include <unistd.h>
int ioctl(int fd, unsigned long request, ...) {
    static int calls;
    (void)fd;
    if (atoi(getenv("REAL_FUSE_CLONE_ERRNO")) == 0) _exit(91);
    if (request != 0x40049409 || ++calls != 1) _exit(90);
    errno = atoi(getenv("REAL_FUSE_CLONE_ERRNO"));
    return -1;
}
"#,
        )
        .unwrap();
        let compile = std::process::Command::new("cc")
            .args(["-shared", "-fPIC", "-Wall", "-Wextra", "-Werror"])
            .arg(&source)
            .arg("-o")
            .arg(&library)
            .output()
            .unwrap();
        assert!(
            compile.status.success(),
            "{}",
            String::from_utf8_lossy(&compile.stderr)
        );
        for errno in [25, 38, 95, 18, 22, 30, 1, 28] {
            let child = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "real_clone_file_normalizes_ioctl_errors_without_fallback",
                    "--nocapture",
                ])
                .env("REAL_FUSE_CLONE_ERRNO", errno.to_string())
                .env("LD_PRELOAD", &library)
                .output()
                .unwrap();
            assert!(
                child.status.success(),
                "errno {errno}: {}{}",
                String::from_utf8_lossy(&child.stdout),
                String::from_utf8_lossy(&child.stderr)
            );
        }
        for test in [
            "real_clone_file_refuses_shrinking_without_changing_either_inode",
            "real_clone_file_rejects_invalid_foreign_and_incompatible_handles",
            "real_clone_file_checks_cancellation_and_admission_when_polled",
        ] {
            let child = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", test, "--nocapture"])
                .env("REAL_FUSE_CLONE_ERRNO", "0")
                .env("LD_PRELOAD", &library)
                .output()
                .unwrap();
            assert!(
                child.status.success(),
                "{test}: {}{}",
                String::from_utf8_lossy(&child.stdout),
                String::from_utf8_lossy(&child.stderr)
            );
        }
        return;
    }
    assert!(std::env::var_os("LD_PRELOAD").is_some());
    let errno: i32 = std::env::var("REAL_FUSE_CLONE_ERRNO")
        .unwrap()
        .parse()
        .unwrap();
    let expected = match errno {
        25 | 38 | 95 => "ENOTSUP:",
        18 => "EXDEV:",
        22 => "EINVAL:",
        30 => "EROFS:",
        1 => "EPERM:",
        28 => "ENOSPC:",
        _ => panic!("unexpected injected errno {errno}"),
    };
    let tree = Tree::new();
    std::fs::write(tree.0.join("source"), b"new contents").unwrap();
    std::fs::write(tree.0.join("destination"), b"old").unwrap();
    let before = std::fs::metadata(tree.0.join("destination")).unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let source = fs
        .lookup(fs.root(), b"source", &Default::default())
        .unwrap();
    let destination = fs
        .lookup(fs.root(), b"destination", &Default::default())
        .unwrap();
    let open = FuseOpenOptions {
        access: FuseAccess::ReadWrite,
        synchronization: None,
        write_operation: None,
        special: None,
    };
    let source_fh = fuse_async::block_on(fs.open(source.ino, &open, &Default::default())).unwrap();
    let destination_fh =
        fuse_async::block_on(fs.open(destination.ino, &open, &Default::default())).unwrap();
    let failure = fuse_async::block_on(fs.clone_file(
        source.ino,
        source_fh,
        destination.ino,
        destination_fh,
        &Default::default(),
    ))
    .unwrap_err();
    assert!(
        failure.starts_with(expected),
        "{failure}; expected {expected}"
    );
    assert_eq!(
        std::fs::read(tree.0.join("source")).unwrap(),
        b"new contents"
    );
    assert_eq!(std::fs::read(tree.0.join("destination")).unwrap(), b"old");
    let after = std::fs::metadata(tree.0.join("destination")).unwrap();
    assert_eq!(
        (
            after.ino(),
            after.len(),
            after.mtime(),
            after.mtime_nsec(),
            after.ctime(),
            after.ctime_nsec()
        ),
        (
            before.ino(),
            before.len(),
            before.mtime(),
            before.mtime_nsec(),
            before.ctime(),
            before.ctime_nsec()
        )
    );
    fuse_async::block_on(fs.destroy()).unwrap();
}

#[test]
fn real_root_and_files_retain_authority_across_namespace_replacement() {
    let tree = Tree::new();
    let root = tree.0.join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("file"), b"original").unwrap();
    let fs = RealFuse::open(&root, &Default::default()).unwrap();
    let entry = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    std::fs::rename(&root, tree.0.join("moved")).unwrap();
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("file"), b"replacement").unwrap();
    assert_eq!(
        fuse_async::block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(),
        b"original"
    );
    std::fs::remove_file(tree.0.join("moved/file")).unwrap();
    let handle = fuse_async::block_on(fs.open(
        entry.ino,
        &FuseOpenOptions {
            synchronization: None,
            access: FuseAccess::ReadWrite,
            write_operation: None,
            special: None,
        },
        &Default::default(),
    ))
    .unwrap();
    fs.forget(entry.ino, 1).unwrap();
    assert_eq!(
        fs.read(entry.ino, handle, 0, 8, &Default::default())
            .unwrap(),
        b"original"
    );
    fs.write(entry.ino, handle, 0, b"retained", &Default::default())
        .unwrap();
    let appended = fs
        .append(entry.ino, handle, b"!", &Default::default())
        .unwrap();
    assert_eq!(appended.count, 1);
    assert_eq!(appended.position, Some(9));
    assert_eq!(
        fs.read(entry.ino, handle, 0, 20, &Default::default())
            .unwrap(),
        b"retained!"
    );
    fs.fsync(entry.ino, handle, false, &Default::default())
        .unwrap();
    assert_eq!(std::fs::read(root.join("file")).unwrap(), b"replacement");
    fs.release(entry.ino, handle, &Default::default()).unwrap();
    assert!(
        fs.getattr(entry.ino, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    fuse_async::block_on(fs.destroy()).unwrap();
    assert!(
        fs.getattr(fs.root(), None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    fuse_async::block_on(fs.destroy()).unwrap();
}

#[test]
fn real_symlink_targets_and_byte_names_are_retained_and_confined() {
    let tree = Tree::new();
    std::fs::write(tree.0.join("file"), b"inside").unwrap();
    symlink("file", tree.0.join("link")).unwrap();
    symlink("../../outside", tree.0.join("escape")).unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let link = fs.lookup(fs.root(), b"link", &Default::default()).unwrap();
    std::fs::remove_file(tree.0.join("link")).unwrap();
    symlink("escape", tree.0.join("link")).unwrap();
    assert_eq!(fs.readlink(link.ino, &Default::default()).unwrap(), b"file");
    let directory_error = fs.opendir(link.ino, &Default::default()).unwrap_err();
    assert!(directory_error.starts_with("ENOTDIR:"), "{directory_error}");
    assert!(
        fuse_async::block_on(read_fuse_file(
            &fs,
            b"/escape",
            &FuseReadOptions {
                resolution: ResolveFusePathOptions {
                    root: Some(fs.root()),
                    ..Default::default()
                },
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("EACCES:")
    );
    let raw = std::ffi::OsString::from_vec(vec![0xff]);
    std::fs::write(tree.0.join(raw), b"raw").unwrap();
    assert_eq!(
        fuse_async::block_on(read_fuse_file(&fs, b"/\xff", &Default::default())).unwrap(),
        b"raw"
    );
    assert!(
        fuse_async::block_on(fs.open(
            link.ino,
            &FuseOpenOptions {
                synchronization: None,
                access: FuseAccess::Read,
                write_operation: None,
                special: None
            },
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("ELOOP:")
    );
    fs.forget(link.ino, 1).unwrap();
}

#[test]
fn real_directory_pages_keep_retained_authority_and_replay_cookies() {
    let tree = Tree::new();
    let root = tree.0.join("root");
    std::fs::create_dir(&root).unwrap();
    for name in ["a", "b", "c"] {
        std::fs::write(root.join(name), b"x").unwrap();
    }
    let fs = RealFuse::open(&root, &Default::default()).unwrap();
    let dh = fs.opendir(fs.root(), &Default::default()).unwrap();
    std::fs::rename(&root, tree.0.join("moved")).unwrap();
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("foreign"), b"x").unwrap();
    let first = fs
        .readdir(fs.root(), dh, 0, 1, &Default::default())
        .unwrap();
    assert_eq!(first.entries.len(), 1);
    let cookie = first.entries[0].cookie;
    let second = fs
        .readdir(fs.root(), dh, cookie, 1, &Default::default())
        .unwrap();
    let replay = fs
        .readdir(fs.root(), dh, cookie, 1, &Default::default())
        .unwrap();
    assert_eq!(second.entries[0].name, replay.entries[0].name);
    assert_ne!(first.entries[0].name, second.entries[0].name);
    let names = read_fuse_directory(&fs, b"/", &Default::default())
        .unwrap()
        .into_iter()
        .map(|entry| entry.name)
        .collect::<std::collections::BTreeSet<_>>();
    assert_eq!(names, [b"a".to_vec(), b"b".to_vec(), b"c".to_vec()].into());
    assert!(
        !fs.readdir(fs.root(), dh, 0, 0, &Default::default())
            .unwrap()
            .eof
    );
    for index in 0..300 {
        std::fs::write(tree.0.join(format!("moved/extra-{index}")), b"x").unwrap();
    }
    assert_eq!(
        fs.readdir(fs.root(), dh, 0, usize::MAX, &Default::default())
            .unwrap()
            .entries
            .len(),
        256
    );
    fs.releasedir(fs.root(), dh).unwrap();
    assert!(
        fs.readdir(fs.root(), dh, 0, 1, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
}

#[test]
fn real_handles_reject_foreign_authority_access_and_cancellation() {
    let tree = Tree::new();
    std::fs::write(tree.0.join("file"), b"one").unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let other = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let entry = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    assert!(
        other
            .getattr(entry.ino, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    assert!(fs.forget(entry.ino, 2).unwrap_err().starts_with("EINVAL:"));
    let handle = fuse_async::block_on(fs.open(
        entry.ino,
        &FuseOpenOptions {
            synchronization: None,
            access: FuseAccess::Read,
            write_operation: None,
            special: None,
        },
        &Default::default(),
    ))
    .unwrap();
    assert!(
        fs.write(entry.ino, handle, 0, b"two", &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    let before = fs
        .getattr(entry.ino, Some(handle), &Default::default())
        .unwrap()
        .revision;
    std::fs::write(tree.0.join("file"), b"changed").unwrap();
    assert_ne!(
        fs.getattr(entry.ino, Some(handle), &Default::default())
            .unwrap()
            .revision,
        before
    );
    let cancel = safe_bash_rust::CancellationToken::new();
    cancel.cancel();
    assert!(
        fs.read(
            entry.ino,
            handle,
            0,
            3,
            &FuseOptions {
                cancel: Some(&cancel),
                ..Default::default()
            }
        )
        .unwrap_err()
        .starts_with("ECANCELED:")
    );
    fs.flush(entry.ino, handle, &Default::default()).unwrap();
    fs.release(entry.ino, handle, &Default::default()).unwrap();
    assert!(
        fs.flush(entry.ino, handle, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    fs.forget(entry.ino, 1).unwrap();
}

#[test]
fn real_namespace_mutations_use_retained_parents_and_preserve_handles() {
    let tree = Tree::new();
    std::fs::create_dir(tree.0.join("dir")).unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let parent = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
    std::fs::rename(tree.0.join("dir"), tree.0.join("moved")).unwrap();
    std::fs::create_dir(tree.0.join("dir")).unwrap();
    let created = fuse_async::block_on(fs.create(
        parent.ino,
        b"file",
        &FuseCreateOptions {
            access: FuseAccess::ReadWrite,
            flag: FuseCreateFlag::WriteExclusive,
            mode: Some(0o640),
            ..Default::default()
        },
    ))
    .unwrap();
    fs.write(
        created.entry.ino,
        created.fh,
        0,
        b"abc",
        &Default::default(),
    )
    .unwrap();
    assert_eq!(created.creation, FuseCreation::Created);
    assert!(
        fuse_async::block_on(fs.create(
            parent.ino,
            b"file",
            &FuseCreateOptions {
                flag: FuseCreateFlag::WriteExclusive,
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("EEXIST:")
    );
    fuse_async::block_on(fs.rename(
        parent.ino,
        b"file",
        parent.ino,
        b"renamed",
        &Default::default(),
    ))
    .unwrap();
    let linked =
        fuse_async::block_on(fs.link(created.entry.ino, parent.ino, b"hard", &Default::default()))
            .unwrap();
    assert_eq!(linked.ino, created.entry.ino);
    fuse_async::block_on(fs.unlink(parent.ino, b"renamed", &Default::default())).unwrap();
    assert_eq!(
        fs.read(created.entry.ino, created.fh, 0, 3, &Default::default())
            .unwrap(),
        b"abc"
    );
    let stat = fuse_async::block_on(fs.setattr(
        created.entry.ino,
        &FuseAttributes {
            size: Some(2),
            mode: Some(0o600),
            mtime_ns: Some(1_000_000_000),
            ..Default::default()
        },
        Some(created.fh),
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(stat.metadata.size, 2);
    assert_eq!(stat.metadata.mode & 0o7777, 0o600);
    assert_eq!(stat.metadata.mtime_ms, 1000.0);
    assert_eq!(std::fs::read(tree.0.join("moved/hard")).unwrap(), b"ab");
    assert!(!tree.0.join("dir/file").exists());
    fs.release(created.entry.ino, created.fh, &Default::default()).unwrap();
    fs.forget(created.entry.ino, 2).unwrap();
    let dir =
        fuse_async::block_on(fs.mkdir(parent.ino, b"empty", Some(0o700), &Default::default())).unwrap();
    fs.forget(dir.entry.ino, 1).unwrap();
    fuse_async::block_on(fs.rmdir(parent.ino, b"empty", &Default::default())).unwrap();
    let link = fuse_async::block_on(fs.symlink(parent.ino, b"link", b"hard", &Default::default()))
        .unwrap();
    assert_eq!(fs.readlink(link.ino, &Default::default()).unwrap(), b"hard");
    fs.forget(link.ino, 1).unwrap();
    fs.forget(parent.ino, 1).unwrap();
    fuse_async::block_on(remove_fuse_path(
        &fs,
        b"/moved",
        &FuseRemovePathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    assert!(!tree.0.join("moved").exists());
}

#[test]
fn real_create_flags_and_anonymous_files_keep_their_inode_authority() {
    let tree = Tree::new();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    fuse_async::block_on(write_fuse_file(&fs, b"/file", b"old", &Default::default())).unwrap();
    let appended = fuse_async::block_on(fs.create(
        fs.root(),
        b"file",
        &FuseCreateOptions {
            flag: FuseCreateFlag::Append,
            access: FuseAccess::ReadWrite,
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(appended.creation, FuseCreation::Opened);
    fs.append(appended.entry.ino, appended.fh, b"!", &Default::default())
        .unwrap();
    fs.release(appended.entry.ino, appended.fh, &Default::default()).unwrap();
    fs.forget(appended.entry.ino, 1).unwrap();
    assert_eq!(
        fuse_async::block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(),
        b"old!"
    );
    let truncated = fuse_async::block_on(fs.create(
        fs.root(),
        b"file",
        &FuseCreateOptions {
            flag: FuseCreateFlag::Write,
            access: FuseAccess::Read,
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(truncated.creation, FuseCreation::Truncated);
    assert!(
        fs.read(truncated.entry.ino, truncated.fh, 0, 3, &Default::default())
            .unwrap()
            .is_empty()
    );
    fs.release(truncated.entry.ino, truncated.fh, &Default::default()).unwrap();
    fs.forget(truncated.entry.ino, 1).unwrap();
    let anonymous =
        fuse_async::block_on(fs.create_anonymous(fs.root(), 0o600, &Default::default())).unwrap();
    fs.write(
        anonymous.entry.ino,
        anonymous.fh,
        0,
        b"private",
        &Default::default(),
    )
    .unwrap();
    let linked = fuse_async::block_on(fs.link(
        anonymous.entry.ino,
        fs.root(),
        b"published",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(linked.ino, anonymous.entry.ino);
    assert_eq!(
        fuse_async::block_on(read_fuse_file(&fs, b"/published", &Default::default())).unwrap(),
        b"private"
    );
    fs.release(anonymous.entry.ino, anonymous.fh, &Default::default()).unwrap();
    fs.forget(anonymous.entry.ino, 2).unwrap();
}

#[test]
fn real_namespace_refusals_happen_before_effects() {
    let tree = Tree::new();
    std::fs::write(tree.0.join("file"), b"keep").unwrap();
    std::fs::write(tree.0.join("other"), b"other").unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let entry = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let expected = entry.stat.revision.clone();
    assert!(
        fuse_async::block_on(fs.unlink(
            fs.root(),
            b"file",
            &FuseRemoveOptions {
                expected: expected.clone(),
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("ENOTSUP:")
    );
    assert!(
        fuse_async::block_on(fs.rename(
            fs.root(),
            b"file",
            fs.root(),
            b"other",
            &FuseRenameOptions {
                no_replace: true,
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("EEXIST:")
    );
    assert!(
        fuse_async::block_on(fs.create(
            fs.root(),
            b"file",
            &FuseCreateOptions {
                own_cleanup: true,
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("ENOTSUP:")
    );
    assert!(
        fuse_async::block_on(fs.setattr(
            entry.ino,
            &FuseAttributes {
                size: Some(0),
                mode: Some(0o10000),
                ..Default::default()
            },
            None,
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("EINVAL:")
    );
    let bindings = [FuseAncestorBinding {
        parent: fs.root(),
        name: b"file".to_vec(),
        ino: entry.ino,
    }];
    assert!(
        fuse_async::block_on(fs.symlink(
            fs.root(),
            b"new",
            b"file",
            &FuseMutationOptions {
                ancestors: &bindings,
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("ENOTSUP:")
    );
    assert_eq!(std::fs::read(tree.0.join("file")).unwrap(), b"keep");
    assert_eq!(std::fs::read(tree.0.join("other")).unwrap(), b"other");
    assert!(!tree.0.join("new").exists());
    fs.forget(entry.ino, 1).unwrap();
}

#[test]
fn real_revision_receipts_do_not_recur_after_lookup_retirement() {
    let tree = Tree::new();
    std::fs::write(tree.0.join("file"), b"old").unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let first = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    fs.forget(first.ino, 1).unwrap();
    std::fs::write(tree.0.join("file"), b"new").unwrap();
    let second = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    assert_ne!(first.stat.revision, second.stat.revision);
    fs.forget(second.ino, 1).unwrap();
}

#[test]
fn real_directory_modes_restore_retained_inodes_and_refuse_foreign_changes() {
    use std::os::unix::fs::PermissionsExt;
    let tree = Tree::new();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let created = fuse_async::block_on(fs.mkdir(
        fs.root(),
        b"dir",
        Some(0o700),
        &FuseMkdirOptions {
            restore_mode: Some(0o500),
            ..Default::default()
        },
    ))
    .unwrap();
    let restore = created.mode_restore.unwrap();
    fs.forget(created.entry.ino, 1).unwrap();
    std::fs::rename(tree.0.join("dir"), tree.0.join("moved")).unwrap();
    std::fs::create_dir(tree.0.join("dir")).unwrap();
    assert_eq!(
        fs.getattr(created.entry.ino, None, &Default::default())
            .unwrap()
            .metadata
            .mode
            & 0o7777,
        0o700
    );
    fuse_async::block_on(restore.restore()).unwrap();
    fuse_async::block_on(restore.restore()).unwrap();
    assert_eq!(
        std::fs::metadata(tree.0.join("moved"))
            .unwrap()
            .permissions()
            .mode()
            & 0o7777,
        0o500
    );
    assert!(
        fs.getattr(created.entry.ino, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    let changed = fuse_async::block_on(fs.mkdir(
        fs.root(),
        b"changed",
        Some(0o700),
        &FuseMkdirOptions {
            restore_mode: Some(0o500),
            ..Default::default()
        },
    ))
    .unwrap();
    let rejected = changed.mode_restore.unwrap();
    std::fs::set_permissions(
        tree.0.join("changed"),
        std::fs::Permissions::from_mode(0o750),
    )
    .unwrap();
    let error = fuse_async::block_on(rejected.restore()).unwrap_err();
    assert!(error.starts_with("EAGAIN:"));
    assert_eq!(fuse_async::block_on(rejected.restore()).unwrap_err(), error);
    assert_eq!(
        std::fs::metadata(tree.0.join("changed"))
            .unwrap()
            .permissions()
            .mode()
            & 0o7777,
        0o750
    );
    fs.forget(changed.entry.ino, 1).unwrap();
}

#[test]
fn real_destroy_settles_all_mode_restores_and_caches_failure() {
    use std::os::unix::fs::PermissionsExt;
    let tree = Tree::new();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let bad = fuse_async::block_on(fs.mkdir(
        fs.root(),
        b"bad",
        Some(0o700),
        &FuseMkdirOptions {
            restore_mode: Some(0o500),
            ..Default::default()
        },
    ))
    .unwrap();
    let good = fuse_async::block_on(fs.mkdir(
        fs.root(),
        b"good",
        Some(0o700),
        &FuseMkdirOptions {
            restore_mode: Some(0o500),
            ..Default::default()
        },
    ))
    .unwrap();
    std::fs::set_permissions(tree.0.join("bad"), std::fs::Permissions::from_mode(0o750)).unwrap();
    let error = fuse_async::block_on(fs.destroy()).unwrap_err();
    assert!(error.starts_with("EAGAIN:"));
    assert_eq!(fuse_async::block_on(fs.destroy()).unwrap_err(), error);
    assert_eq!(
        std::fs::metadata(tree.0.join("good"))
            .unwrap()
            .permissions()
            .mode()
            & 0o7777,
        0o500
    );
    fuse_async::block_on(good.mode_restore.unwrap().restore()).unwrap();
    assert_eq!(
        fuse_async::block_on(bad.mode_restore.unwrap().restore()).unwrap_err(),
        error
    );
}

// This fault injection requires a dynamic loader; static binaries ignore LD_PRELOAD.
#[cfg(not(target_feature = "crt-static"))]
#[test]
fn real_missing_procfs_never_reports_existing_entries_as_absent() {
    if std::env::var_os("FUSE_NO_PROC_CHILD").is_none() {
        let fixture = Tree::new();
        let library = fixture.0.join("no-proc.so");
        let compile = std::process::Command::new("cc")
            .args(["-shared", "-fPIC", "-Wall", "-Wextra", "-Werror"])
            .arg(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/tests/support/fuse_no_proc.c"
            ))
            .args(["-ldl", "-o"])
            .arg(&library)
            .output()
            .unwrap();
        assert!(
            compile.status.success(),
            "{}",
            String::from_utf8_lossy(&compile.stderr)
        );
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "real_missing_procfs_never_reports_existing_entries_as_absent",
                "--nocapture",
            ])
            .env("FUSE_NO_PROC_CHILD", "1")
            .env("LD_PRELOAD", library)
            .output()
            .unwrap();
        assert!(
            child.status.success(),
            "{}{}",
            String::from_utf8_lossy(&child.stdout),
            String::from_utf8_lossy(&child.stderr)
        );
        return;
    }
    assert!(std::env::var_os("LD_PRELOAD").is_some());
    let tree = Tree::new();
    std::fs::create_dir(tree.0.join("dir")).unwrap();
    std::fs::write(tree.0.join("dir/file"), b"old").unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
    let file = fs.lookup(dir.ino, b"file", &Default::default()).unwrap();
    assert!(
        fuse_async::block_on(fs.open(
            file.ino,
            &FuseOpenOptions {
                synchronization: None,
                access: FuseAccess::Read,
                write_operation: None,
                special: None
            },
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("ENOTSUP:")
    );
    assert!(
        fuse_async::block_on(fs.setattr(
            file.ino,
            &FuseAttributes {
                mode: Some(0o600),
                ..Default::default()
            },
            None,
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("ENOTSUP:")
    );
    assert!(
        fuse_async::block_on(fs.setattr(
            file.ino,
            &FuseAttributes {
                mtime_ns: Some(0),
                ..Default::default()
            },
            None,
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("ENOTSUP:")
    );
    assert!(
        fs.opendir(dir.ino, &Default::default())
            .unwrap_err()
            .starts_with("ENOTSUP:")
    );
    fs.forget(file.ino, 1).unwrap();
    fs.forget(dir.ino, 1).unwrap();
    assert!(
        fuse_async::block_on(remove_fuse_path(
            &fs,
            b"/dir",
            &FuseRemovePathOptions {
                recursive: true,
                force: true,
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("ENOTSUP:")
    );
    assert!(tree.0.join("dir/file").exists());
}

#[test]
fn real_readlink_requires_a_symlink_inode() {
    let tree = Tree::new();
    std::fs::write(tree.0.join("file"), b"inside").unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let error = fs.readlink(file.ino, &Default::default()).unwrap_err();
    assert!(error.starts_with("EINVAL:"), "{error}");
    fs.forget(file.ino, 1).unwrap();
}

#[test]
fn real_special_metadata_and_directory_entries_do_not_open_devices() {
    use std::os::unix::ffi::OsStrExt;
    unsafe extern "C" {
        fn mkfifo(path: *const std::ffi::c_char, mode: u32) -> i32;
    }
    let tree = Tree::new();
    let fifo = std::ffi::CString::new(tree.0.join("fifo").as_os_str().as_bytes()).unwrap();
    assert_eq!(unsafe { mkfifo(fifo.as_ptr(), 0o600) }, 0);
    use std::os::fd::AsRawFd;
    let directory = std::fs::File::open(&tree.0).unwrap();
    let _socket = std::os::unix::net::UnixListener::bind(format!(
        "/proc/self/fd/{}/socket",
        directory.as_raw_fd()
    ))
    .unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    for (name, kind) in [
        (b"fifo".as_slice(), 0o010000),
        (b"socket".as_slice(), 0o140000),
    ] {
        let entry = fs.lookup(fs.root(), name, &Default::default()).unwrap();
        assert_eq!(entry.stat.metadata.mode & 0o170000, kind);
        let error = fuse_async::block_on(fs.setattr(
            entry.ino,
            &FuseAttributes {
                size: Some(0),
                ..Default::default()
            },
            None,
            &Default::default(),
        ))
        .unwrap_err();
        assert!(error.starts_with("ENOTSUP:"), "{error}");
        assert!(
            fuse_async::block_on(fs.open(
                entry.ino,
                &FuseOpenOptions {
                    synchronization: None,
                    access: FuseAccess::Read,
                    write_operation: None,
                    special: None
                },
                &Default::default()
            ))
            .unwrap_err()
            .starts_with("ENOTSUP:")
        );
        fs.forget(entry.ino, 1).unwrap();
    }
    assert_eq!(
        read_fuse_directory(&fs, b"/", &Default::default())
            .unwrap()
            .len(),
        2
    );
    fuse_async::block_on(remove_fuse_path(&fs, b"/fifo", &Default::default())).unwrap();
    fuse_async::block_on(remove_fuse_path(&fs, b"/socket", &Default::default())).unwrap();
    let devices = RealFuse::open("/dev", &Default::default()).unwrap();
    let null = devices
        .lookup(devices.root(), b"null", &Default::default())
        .unwrap();
    assert_eq!(null.stat.metadata.mode & 0o170000, 0o020000);
    let error = fuse_async::block_on(devices.setattr(
        null.ino,
        &FuseAttributes {
            size: Some(0),
            ..Default::default()
        },
        None,
        &Default::default(),
    ))
    .unwrap_err();
    assert!(error.starts_with("ENOTSUP:"), "{error}");
    assert!(
        fuse_async::block_on(devices.open(
            null.ino,
            &FuseOpenOptions {
                synchronization: None,
                access: FuseAccess::Read,
                write_operation: None,
                special: None
            },
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("ENOTSUP:")
    );
    devices.forget(null.ino, 1).unwrap();
    fuse_async::block_on(fs.destroy()).unwrap();
    fuse_async::block_on(devices.destroy()).unwrap();
}

#[test]
fn real_timestamps_retain_nanoseconds_before_and_after_unlink() {
    use std::os::unix::fs::MetadataExt;
    let tree = Tree::new();
    std::fs::write(tree.0.join("file"), b"data").unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let entry = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let atime = 1_796_789_000_123_456_789;
    let mtime = -876_543_211;
    let changed = fuse_async::block_on(fs.setattr(
        entry.ino,
        &FuseAttributes {
            atime_ns: Some(atime),
            mtime_ns: Some(mtime),
            ..Default::default()
        },
        None,
        &Default::default(),
    ))
    .unwrap();
    let host = std::fs::metadata(tree.0.join("file")).unwrap();
    let exact = |seconds: i64, nanos: i64| i128::from(seconds) * 1_000_000_000 + i128::from(nanos);
    assert_eq!(exact(host.atime(), host.atime_nsec()), atime);
    assert_eq!(exact(host.mtime(), host.mtime_nsec()), mtime);
    assert_eq!(changed.atime_ns, Some(atime));
    assert_eq!(changed.mtime_ns, Some(mtime));
    assert_eq!(
        changed.ctime_ns,
        Some(exact(host.ctime(), host.ctime_nsec()))
    );
    std::fs::remove_file(tree.0.join("file")).unwrap();
    let retained = fs.getattr(entry.ino, None, &Default::default()).unwrap();
    assert_eq!(retained.atime_ns, Some(atime));
    assert_eq!(retained.mtime_ns, Some(mtime));
    fs.forget(entry.ino, 1).unwrap();
    fuse_async::block_on(fs.destroy()).unwrap();
}

#[test]
fn real_destroy_closes_admission_before_polling_and_stays_closed_after_drop() {
    let fs = RealFuse::open(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")),
        &Default::default(),
    )
    .unwrap();
    let root = fs.root();
    let directory = fs.opendir(root, &Default::default()).unwrap();
    let destruction = fs.destroy();
    assert!(
        fs.getattr(root, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    drop(destruction);
    assert!(
        fs.opendir(root, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    fuse_async::block_on(fs.destroy()).unwrap();
    fuse_async::block_on(fs.destroy()).unwrap();
    assert!(
        fs.readdir(root, directory, 0, 1, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
}

#[test]
fn real_admission_never_promises_atomic_guards_or_publication() {
    let tree = Tree::new();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    assert!(!fs.supports_atomic_observations());
    let root = fs.getattr(fs.root(), None, &Default::default()).unwrap();
    assert!(root.permissions && root.anonymous_files);
    assert!(!root.conditional_removal && !root.tree_removal && !root.tree_cleanup
        && !root.atomic_publication && !root.preserve_identity_publication);
    fuse_async::block_on(write_fuse_file(&fs, b"/file", b"data", &Default::default())).unwrap();
    let entry = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    assert!(!entry.stat.anonymous_files && entry.stat.permissions);
    let open = FuseOpenOptions { access: FuseAccess::ReadWrite, synchronization: None, write_operation: None, special: None };
    let fh = fuse_async::block_on(fs.open(entry.ino, &open, &Default::default())).unwrap();
    let guards = FuseMutationOptions {
        ancestors: &[FuseAncestorBinding { parent: fs.root(), name: b"file".to_vec(), ino: entry.ino }],
        ..Default::default()
    };
    for result in [
        fuse_async::block_on(fs.open(entry.ino, &open, &guards)).map(|_| ()),
        fs.write(entry.ino, fh, 0, b"bad", &guards).map(|_| ()),
        fs.append(entry.ino, fh, b"bad", &guards).map(|_| ()),
    ] { assert!(result.unwrap_err().starts_with("ENOTSUP:")); }
    assert_eq!(fs.read(entry.ino, fh, 0, 16, &Default::default()).unwrap(), b"data");
    fs.release(entry.ino, fh, &Default::default()).unwrap();
    fs.forget(entry.ino, 1).unwrap();
    fuse_async::block_on(fs.destroy()).unwrap();
}

#[test]
fn real_directory_spelling_follows_retained_root_and_preserves_byte_names() {
    use std::os::unix::ffi::OsStrExt;
    let tree = Tree::new();
    let root = tree.0.join("root");
    std::fs::create_dir(&root).unwrap();
    let fs = RealFuse::open(&root, &Default::default()).unwrap();
    let name = std::ffi::OsString::from_vec(b"dir-\xff (deleted)".to_vec());
    std::fs::create_dir(root.join(&name)).unwrap();
    let entry = fs
        .lookup(fs.root(), name.as_bytes(), &Default::default())
        .unwrap();
    assert_eq!(
        fs.getpath(entry.ino, &Default::default()).unwrap(),
        b"/dir-\xff (deleted)"
    );
    std::fs::rename(&root, tree.0.join("moved")).unwrap();
    std::fs::create_dir(&root).unwrap();
    assert_eq!(fs.getpath(fs.root(), &Default::default()).unwrap(), b"/");
    assert_eq!(
        fs.getpath(entry.ino, &Default::default()).unwrap(),
        b"/dir-\xff (deleted)"
    );
    std::fs::rename(tree.0.join("moved").join(&name), tree.0.join("outside")).unwrap();
    assert!(
        fs.getpath(entry.ino, &Default::default())
            .unwrap_err()
            .starts_with("ENOENT:")
    );
    std::fs::rename(tree.0.join("outside"), tree.0.join("moved/renamed")).unwrap();
    assert_eq!(
        fs.getpath(entry.ino, &Default::default()).unwrap(),
        b"/renamed"
    );
    std::fs::remove_dir(tree.0.join("moved/renamed")).unwrap();
    std::fs::create_dir(tree.0.join("moved/renamed")).unwrap();
    assert!(
        fs.getpath(entry.ino, &Default::default())
            .unwrap_err()
            .starts_with("ENOENT:")
    );
    fs.forget(entry.ino, 1).unwrap();
    assert!(
        fs.getpath(entry.ino, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    std::fs::write(tree.0.join("moved/file"), b"text").unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    assert!(
        fs.getpath(file.ino, &Default::default())
            .unwrap_err()
            .starts_with("ENOTDIR:")
    );
    fs.forget(file.ino, 1).unwrap();
    fuse_async::block_on(fs.destroy()).unwrap();
    assert!(
        fs.getpath(fs.root(), &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
}

#[test]
fn provider_pins_survive_caller_forget_without_opening_directory_contents() {
    use std::os::unix::fs::PermissionsExt;
    let tree = Tree::new();
    std::fs::create_dir(tree.0.join("directory")).unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let other = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let entry = fs.lookup(fs.root(), b"directory", &Default::default()).unwrap();
    std::fs::set_permissions(tree.0.join("directory"), std::fs::Permissions::from_mode(0o300)).unwrap();
    assert!(fs.owns_revision(entry.stat.revision.as_ref().unwrap()));
    let foreign = other.getattr(other.root(), None, &Default::default()).unwrap();
    assert!(!fs.owns_revision(foreign.revision.as_ref().unwrap()));
    fs.retain_inode(entry.ino, &Default::default()).unwrap();
    fs.forget(entry.ino, 1).unwrap();
    assert!(fs.getattr(entry.ino, None, &Default::default()).is_ok());
    assert!(fs.retain_inode(other.root(), &Default::default()).unwrap_err().starts_with("EBADF:"));
    let cancel = safe_bash_rust::CancellationToken::new();
    cancel.cancel();
    assert!(fs.retain_inode(entry.ino, &FuseOptions { cancel: Some(&cancel), ..Default::default() }).unwrap_err().starts_with("ECANCELED:"));
    fs.forget(entry.ino, 1).unwrap();
    assert!(fs.getattr(entry.ino, None, &Default::default()).unwrap_err().starts_with("EBADF:"));
    std::fs::set_permissions(tree.0.join("directory"), std::fs::Permissions::from_mode(0o700)).unwrap();
    fuse_async::block_on(fs.destroy()).unwrap();
    assert!(fs.retain_inode(fs.root(), &Default::default()).unwrap_err().starts_with("EBADF:"));
    fuse_async::block_on(other.destroy()).unwrap();
}

#[test]
fn large_sparse_file_keeps_its_size_and_reads_only_the_requested_range() {
    use std::os::unix::fs::FileExt;

    let tree = Tree::new();
    let offset = u64::from(u32::MAX) + 8;
    let file = std::fs::File::create(tree.0.join("large")).unwrap();
    file.write_all_at(b"end", offset).unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let mut opened = fuse_async::block_on(open_fuse_file(
        &fs,
        b"/large",
        &FuseOpenOptions {
            access: FuseAccess::Read,
            synchronization: None,
            write_operation: None,
            special: None,
        },
        &Default::default(),
    ))
    .unwrap();
    let size = offset + 3;
    assert_eq!(opened.path.entry.stat.metadata.size, size);
    assert_eq!(
        fs.getattr(opened.path.entry.ino, Some(opened.fh), &Default::default())
            .unwrap()
            .metadata
            .size,
        size
    );
    assert_eq!(
        fs.seek_end(opened.path.entry.ino, opened.fh, &Default::default())
            .unwrap(),
        size
    );
    assert_eq!(
        fs.read(
            opened.path.entry.ino,
            opened.fh,
            offset,
            3,
            &Default::default()
        )
        .unwrap(),
        b"end"
    );
    opened.release(&Default::default()).unwrap();
    let error = fuse_async::block_on(read_fuse_file(
        &fs,
        b"/large",
        &FuseReadOptions {
            max_bytes: Some(3),
            ..Default::default()
        },
    ))
    .unwrap_err();
    assert!(error.starts_with("EFBIG:"), "{error}");
}


#[test]
fn guarded_getattr_checks_real_retained_handle_after_unlink() {
    let tree = Tree::new();
    std::fs::write(tree.0.join("file"), b"before").unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let mut file = fuse_async::block_on(open_fuse_file(&fs, b"/file", &FuseOpenOptions {
        access: FuseAccess::ReadWrite, synchronization: None, write_operation: None, special: None
    }, &Default::default())).unwrap();
    let ino = file.path.entry.ino;
    let guard = FuseGetattrOptions {
        expected: fs.getattr(ino, Some(file.fh), &Default::default()).unwrap().revision,
        ..Default::default()
    };
    assert!(fs.getattr(ino, Some(file.fh), &guard).unwrap_err().starts_with("ENOTSUP:"));
    fs.write(ino, file.fh, 0, b"after!", &Default::default()).unwrap();
    assert!(fs.getattr(ino, Some(file.fh), &guard).unwrap_err().starts_with("EAGAIN:"));
    std::fs::remove_file(tree.0.join("file")).unwrap();
    let retained = FuseGetattrOptions {
        expected: fs.getattr(ino, Some(file.fh), &Default::default()).unwrap().revision,
        ..Default::default()
    };
    file.path.forget().unwrap();
    assert_eq!(fs.getattr(ino, Some(file.fh), &Default::default()).unwrap().revision, retained.expected);
    assert!(fs.getattr(ino, Some(file.fh), &retained).unwrap_err().starts_with("ENOTSUP:"));
    file.release(&Default::default()).unwrap();
    fuse_async::block_on(fs.destroy()).unwrap();
}
