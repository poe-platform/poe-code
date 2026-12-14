#[path = "../support/fresh_fuse.rs"]
mod fresh_fuse;
use fresh_fuse::FreshFs;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;
use std::task::{Context, Poll};

struct Bytes(Option<Vec<u8>>);
impl FuseByteSource for Bytes {
    fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
        Poll::Ready(self.0.take().map(Ok))
    }
    fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
        self.0 = None;
        Poll::Ready(Ok(()))
    }
}
fn bytes() -> Box<dyn FuseByteSource> { Box::new(Bytes(Some(b"published".to_vec()))) }
fn seed(fs: &dyn FuseFileSystem, path: &[u8], data: &[u8]) {
    run_fuse_future(write_fuse_file(fs, path, data, &Default::default())).unwrap();
}
fn contents(fs: &dyn FuseFileSystem, path: &[u8]) -> Vec<u8> {
    run_fuse_future(read_fuse_file(fs, path, &Default::default())).unwrap()
}

#[test]
fn overlay_mutations_accept_fresh_receipts_and_preserve_the_original_at_commit() {
    for action in ["create", "setattr", "link", "unlink", "publish", "batch"] {
        for race in [false, true] {
            let inner = MemoryVfs::new().fuse();
            seed(&inner, b"/input", b"before");
            seed(&inner, b"/source", b"source");
            let input = inner.lookup(inner.root(), b"input", &Default::default()).unwrap();
            let upper = Arc::new(FreshFs::new(inner, input.ino));
            let lower = Arc::new(MemoryVfs::new().fuse());
            let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
            let target = fs.lookup(fs.root(), b"input", &Default::default()).unwrap();
            let expected = target.stat.revision.clone().unwrap();
            let fresh = fs.getattr(target.ino, None, &FuseGetattrOptions {
                expected: Some(expected.clone()), ..Default::default()
            }).unwrap();
            assert_ne!(fresh.revision.as_ref(), Some(&expected));
            if race { *upper.mutate_on_publish.lock().unwrap() = Some(b"racer!".to_vec()); }
            let result: Result<(), String> = (|| {
                match action {
                    "create" => {
                        let created = run_fuse_future(fs.create(fs.root(), b"input", &FuseCreateOptions {
                            expected: FuseExpected::Revision(expected.clone()), ..Default::default()
                        }))?;
                        fs.release(created.entry.ino, created.fh, &Default::default())?;
                        fs.forget(created.entry.ino, 1)?;
                    }
                    "setattr" => {
                        run_fuse_future(fs.setattr(target.ino, &FuseAttributes { mode: Some(0o600), ..Default::default() },
                            None, &FuseSetattrOptions { expected: Some(expected.clone()), ..Default::default() }))?;
                    }
                    "link" => {
                        let source = fs.lookup(fs.root(), b"source", &Default::default())?;
                        let result = run_fuse_future(fs.link(source.ino, fs.root(), b"input", &FuseLinkOptions {
                            expected: FuseExpected::Revision(expected.clone()), ..Default::default()
                        }));
                        fs.forget(source.ino, 1)?;
                        fs.forget(result?.ino, 1)?;
                    }
                    "unlink" => {
                        run_fuse_future(fs.unlink(fs.root(), b"input", &FuseRemoveOptions {
                            expected: Some(expected.clone()), ..Default::default()
                        }))?;
                    }
                    "publish" => {
                        let published = run_fuse_future(fs.publish(fs.root(), b"input", bytes(), &FusePublicationOptions {
                            expected: Some(expected.clone()), ..Default::default()
                        }))?;
                        fs.forget(published.entry.ino, 1)?;
                    }
                    "batch" => {
                        let published = run_fuse_future(fs.publish_batch(vec![FuseBatchFile {
                            parent: fs.root(), name: b"input".to_vec(), source: bytes(),
                            expected: Some(expected.clone()), mode: None, max_bytes: None, atime_ns: None, mtime_ns: None,
                        }], &Default::default()))?;
                        for entry in published { fs.forget(entry.ino, 1)?; }
                    }
                    _ => unreachable!(),
                }
                Ok(())
            })();
            if race {
                assert!(result.unwrap_err().starts_with("EAGAIN:"), "{action}");
                assert_eq!(contents(&upper.inner, b"/input"), b"racer!", "{action}");
            } else { assert!(result.is_ok(), "{action}: {result:?}"); }
            let actual = if action == "publish" || action == "batch" {
                upper.published_expected.lock().unwrap().clone()
            } else { upper.mutated_expected.lock().unwrap().clone() };
            assert_eq!(actual, vec![Some(expected)], "{action}");
            fs.forget(target.ino, 1).unwrap();
            run_fuse_future(fs.destroy()).unwrap();
            upper.inner.forget(input.ino, 1).unwrap();
            run_fuse_future(upper.destroy()).unwrap();
            run_fuse_future(lower.destroy()).unwrap();
        }
    }
}

#[test]
fn merged_directory_removal_accepts_fresh_backing_receipts() {
    let low = MemoryVfs::new().fuse();
    let high = MemoryVfs::new().fuse();
    let low_dir = run_fuse_future(low.mkdir(low.root(), b"dir", None, &Default::default())).unwrap();
    let high_dir = run_fuse_future(high.mkdir(high.root(), b"dir", None, &Default::default())).unwrap();
    let lower = Arc::new(FreshFs::new(low, low_dir.entry.ino));
    let upper = Arc::new(FreshFs::new(high, high_dir.entry.ino));
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
    let expected = dir.stat.revision.clone().unwrap();
    fs.check_entries(&FuseMutationOptions {
        entries: &[FuseEntryBinding { parent: fs.root(), name: b"dir".to_vec(), expected: Some(expected.clone()) }],
        ..Default::default()
    }).unwrap();
    run_fuse_future(fs.rmdir(fs.root(), b"dir", &FuseRemoveOptions {
        expected: Some(expected), ..Default::default()
    })).unwrap();
    assert!(fs.lookup(fs.root(), b"dir", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    fs.forget(dir.ino, 1).unwrap();
    run_fuse_future(fs.destroy()).unwrap();
    lower.inner.forget(low_dir.entry.ino, 1).unwrap();
    upper.inner.forget(high_dir.entry.ino, 1).unwrap();
    run_fuse_future(lower.destroy()).unwrap();
    run_fuse_future(upper.destroy()).unwrap();
}

#[test]
fn copy_and_copy_up_use_the_selected_private_image_size() {
    for selected in [b"private image is longer".as_slice(), b"x".as_slice()] {
        for overlay in [false, true] {
            let inner = MemoryVfs::new().fuse();
            seed(&inner, b"/input", b"namespace");
            seed(&inner, b"/selected", selected);
            seed(&inner, b"/output", b"previous");
            let input = inner.lookup(inner.root(), b"input", &Default::default()).unwrap();
            let image = inner.lookup(inner.root(), b"selected", &Default::default()).unwrap();
            let mut fresh = FreshFs::new(inner, input.ino);
            fresh.selected = Some(image.ino);
            let fresh = Arc::new(fresh);
            if overlay {
                let upper = Arc::new(MemoryVfs::new().fuse());
                let fs = OverlayFuse::new(fresh.clone(), upper.clone()).unwrap();
                let file = fs.lookup(fs.root(), b"input", &Default::default()).unwrap();
                let fh = run_fuse_future(fs.open(file.ino, &FuseOpenOptions {
                    access: FuseAccess::ReadWrite, synchronization: None, write_operation: None, special: None
                }, &Default::default())).unwrap();
                fs.release(file.ino, fh, &Default::default()).unwrap();
                assert_eq!(contents(upper.as_ref(), b"/input"), selected);
                assert_eq!(contents(&fresh.inner, b"/input"), b"namespace");
                fs.forget(file.ino, 1).unwrap();
                run_fuse_future(fs.destroy()).unwrap();
                run_fuse_future(upper.destroy()).unwrap();
            } else {
                let mut shell = Shell::new(fresh.clone(), ShellOptions {
                    mode: BackendMode::NativeOnly, ..Default::default()
                });
                let result = shell.exec("cp --remove-destination /input /output").unwrap();
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                assert_eq!(contents(&fresh.inner, b"/output"), selected);
                assert_eq!(contents(&fresh.inner, b"/input"), b"namespace");
            }
            fresh.inner.forget(input.ino, 1).unwrap();
            fresh.inner.forget(image.ino, 1).unwrap();
            run_fuse_future(fresh.destroy()).unwrap();
        }
    }
}

#[test]
fn overlay_setattr_guards_the_actual_upper_private_handle() {
    let inner = MemoryVfs::new().fuse();
    seed(&inner, b"/input", b"namespace");
    seed(&inner, b"/selected", b"private");
    let input = inner.lookup(inner.root(), b"input", &Default::default()).unwrap();
    let image = inner.lookup(inner.root(), b"selected", &Default::default()).unwrap();
    let mut fresh = FreshFs::new(inner, input.ino);
    fresh.selected = Some(image.ino);
    let upper = Arc::new(fresh);
    let lower = Arc::new(MemoryVfs::new().fuse());
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let file = fs.lookup(fs.root(), b"input", &Default::default()).unwrap();
    let fh = run_fuse_future(fs.open(file.ino, &FuseOpenOptions {
        access: FuseAccess::ReadWrite, synchronization: None, write_operation: None, special: None
    }, &Default::default())).unwrap();
    let expected = fs.getattr(file.ino, Some(fh), &Default::default()).unwrap().revision;
    run_fuse_future(fs.setattr(file.ino, &FuseAttributes { size: Some(2), ..Default::default() }, Some(fh),
        &FuseSetattrOptions { expected: expected.clone(), ..Default::default() })).unwrap();
    assert_eq!(*upper.mutated_expected.lock().unwrap(), vec![expected]);
    assert_eq!(contents(&upper.inner, b"/input"), b"namespace");
    assert_eq!(contents(&upper.inner, b"/selected"), b"pr");
    fs.release(file.ino, fh, &Default::default()).unwrap();
    fs.forget(file.ino, 1).unwrap();
    run_fuse_future(fs.destroy()).unwrap();
    upper.inner.forget(input.ino, 1).unwrap();
    upper.inner.forget(image.ino, 1).unwrap();
    run_fuse_future(upper.destroy()).unwrap();
    run_fuse_future(lower.destroy()).unwrap();
}
