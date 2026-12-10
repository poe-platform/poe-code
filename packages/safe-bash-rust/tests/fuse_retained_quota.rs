use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::{MemoryVfs, MemoryVfsLimits};
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};
use std::task::{Context, Poll};
#[path = "support/fuse_async.rs"]
mod fuse_async;

#[test]
fn anonymous_growth_admits_the_replacement_peak_and_reclaims_on_final_release() {
    let storage = MemoryVfs::with_limits(MemoryVfsLimits {
        max_retained_bytes: 6,
        max_total_bytes: 6,
        ..Default::default()
    })
    .unwrap();
    let fs = storage.fuse();
    let file =
        fuse_async::block_on(fs.create_anonymous(fs.root(), 0o600, &Default::default())).unwrap();
    fuse_async::block_on(fs.setattr(
        file.entry.ino,
        &FuseAttributes {
            size: Some(3),
            ..Default::default()
        },
        Some(file.fh),
        &Default::default(),
    ))
    .unwrap();
    fs.write(file.entry.ino, file.fh, 0, b"abc", &Default::default())
        .unwrap();
    let error = fs
        .write(file.entry.ino, file.fh, 3, b"d", &Default::default())
        .unwrap_err();
    assert!(error.starts_with("ENOSPC:"), "{error}");
    assert_eq!(
        fs.read(file.entry.ino, file.fh, 0, 6, &Default::default())
            .unwrap(),
        b"abc"
    );
    fs.forget(file.entry.ino, 1).unwrap();
    let other =
        fuse_async::block_on(fs.create_anonymous(fs.root(), 0o600, &Default::default())).unwrap();
    assert!(
        fuse_async::block_on(fs.setattr(
            other.entry.ino,
            &FuseAttributes {
                size: Some(4),
                ..Default::default()
            },
            Some(other.fh),
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("ENOSPC:")
    );
    fs.release(file.entry.ino, file.fh, &Default::default())
        .unwrap();
    fuse_async::block_on(fs.setattr(
        other.entry.ino,
        &FuseAttributes {
            size: Some(6),
            ..Default::default()
        },
        Some(other.fh),
        &Default::default(),
    ))
    .unwrap();
    fs.release(other.entry.ino, other.fh, &Default::default())
        .unwrap();
    fs.forget(other.entry.ino, 1).unwrap();
}

#[test]
fn replaced_inode_allocations_release_after_the_last_reader() {
    let storage = MemoryVfs::with_limits(MemoryVfsLimits {
        max_retained_bytes: 8,
        // Keep the initial write from preallocating the retained capacity.
        max_file_bytes: 3,
        // The detached inode and its replacement each own three live bytes.
        max_total_bytes: 6,
        ..Default::default()
    })
    .unwrap();
    let fs = storage.fuse();
    run_fuse_future(write_fuse_file(&fs, b"/f", b"abc", &Default::default())).unwrap();
    let mut first =
        run_fuse_future(read_fuse_file_stream(&fs, b"/f", &Default::default())).unwrap();
    let second = run_fuse_future(read_fuse_file_stream(&fs, b"/f", &Default::default())).unwrap();
    let publish = |bytes: &[u8]| {
        let target = resolve_fuse_publication_target(&fs, b"/f", &Default::default()).unwrap();
        let result = run_fuse_future(fs.publish(
            target.parent,
            &target.name,
            Box::new(Chunks {
                chunks: vec![bytes.to_vec()].into_iter(),
                pulls: Arc::new(0.into()),
                closes: Arc::new(0.into()),
            }),
            &FusePublicationOptions {
                expected: target.entry.as_ref().unwrap().stat.revision.clone(),
                ..Default::default()
            },
        ));
        result.map(|published| {
            fs.forget(published.entry.ino, 1).unwrap();
        })
    };
    publish(b"def").unwrap();
    assert!(publish(b"ghi").unwrap_err().starts_with("ENOSPC:"));
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs, b"/f", &Default::default())).unwrap(),
        b"def"
    );
    let chunk = first.next().unwrap().unwrap();
    assert_eq!(chunk, b"abc");
    drop(first);
    assert!(publish(b"ghi").unwrap_err().starts_with("ENOSPC:"));
    drop(second);
    publish(b"ghi").unwrap();
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs, b"/f", &Default::default())).unwrap(),
        b"ghi"
    );
}

struct Chunks {
    chunks: std::vec::IntoIter<Vec<u8>>,
    pulls: Arc<AtomicUsize>,
    closes: Arc<AtomicUsize>,
}
impl FuseByteSource for Chunks {
    fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
        self.pulls.fetch_add(1, Ordering::Relaxed);
        Poll::Ready(self.chunks.next().map(Ok))
    }
    fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
        self.closes.fetch_add(1, Ordering::Relaxed);
        Poll::Ready(Ok(()))
    }
}
fn source(chunks: &[&[u8]], pulls: &Arc<AtomicUsize>, closes: &Arc<AtomicUsize>) -> Box<Chunks> {
    Box::new(Chunks {
        chunks: chunks
            .iter()
            .map(|chunk| chunk.to_vec())
            .collect::<Vec<_>>()
            .into_iter(),
        pulls: pulls.clone(),
        closes: closes.clone(),
    })
}
#[test]
fn private_publication_charges_chunks_and_assembly_and_refunds_failures() {
    let storage = MemoryVfs::with_limits(MemoryVfsLimits {
        max_retained_bytes: 10,
        max_total_bytes: 3,
        max_file_bytes: 3,
        ..Default::default()
    })
    .unwrap();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/f",
        b"old",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let original = fs.lookup(fs.root(), b"f", &Default::default()).unwrap();
    let options = FusePublicationOptions {
        expected: original.stat.revision,
        preserve_identity: true,
        ..Default::default()
    };
    let pulls = Arc::new(AtomicUsize::new(0));
    let closes = Arc::new(AtomicUsize::new(0));
    let error = fuse_async::block_on(fs.publish(
        fs.root(),
        b"f",
        source(&[b"n", b"ew"], &pulls, &closes),
        &options,
    ))
    .unwrap_err();
    assert!(error.starts_with("ENOSPC:"), "{error}");
    assert_eq!(pulls.load(Ordering::Relaxed), 3);
    assert_eq!(closes.load(Ordering::Relaxed), 1);
    assert_eq!(
        fuse_async::block_on(read_fuse_file(&fs, b"/f", &Default::default())).unwrap(),
        b"old"
    );
    let published = fuse_async::block_on(fs.publish(
        fs.root(),
        b"f",
        source(&[b"new"], &pulls, &closes),
        &options,
    ))
    .unwrap();
    assert_eq!(published.entry.ino, original.ino);
    assert_eq!(
        fuse_async::block_on(read_fuse_file(&fs, b"/f", &Default::default())).unwrap(),
        b"new"
    );
    fs.forget(original.ino, 2).unwrap();
}

#[test]
fn retained_names_and_symlink_targets_have_independent_ownership() {
    let storage = MemoryVfs::with_limits(MemoryVfsLimits {
        max_retained_bytes: 6,
        max_total_bytes: 0,
        ..Default::default()
    })
    .unwrap();
    let fs = storage.fuse();
    let link =
        fuse_async::block_on(fs.symlink(fs.root(), b"a", b"x", &Default::default())).unwrap();
    let alias =
        fuse_async::block_on(fs.link(link.ino, fs.root(), b"b", &Default::default())).unwrap();
    assert!(
        fuse_async::block_on(fs.mkdir(fs.root(), b"c", Some(0o755), &Default::default()))
            .unwrap_err()
            .starts_with("ENOSPC:")
    );
    fuse_async::block_on(fs.unlink(fs.root(), b"a", &Default::default())).unwrap();
    fuse_async::block_on(fs.unlink(fs.root(), b"b", &Default::default())).unwrap();
    let dir =
        fuse_async::block_on(fs.mkdir(fs.root(), b"aa", Some(0o755), &Default::default())).unwrap();
    assert!(
        fuse_async::block_on(fs.mkdir(fs.root(), b"c", Some(0o755), &Default::default())).is_err()
    );
    assert_eq!(fs.readlink(link.ino, &Default::default()).unwrap(), b"x");
    fs.forget(link.ino, 1).unwrap();
    fs.forget(alias.ino, 1).unwrap();
    let other =
        fuse_async::block_on(fs.mkdir(fs.root(), b"c", Some(0o755), &Default::default())).unwrap();
    fs.forget(dir.entry.ino, 1).unwrap();
    fs.forget(other.entry.ino, 1).unwrap();
}

#[test]
fn rename_admits_only_name_growth_and_refuses_without_namespace_effects() {
    let storage = MemoryVfs::with_limits(MemoryVfsLimits {
        max_retained_bytes: 2,
        ..Default::default()
    })
    .unwrap();
    let fs = storage.fuse();
    let dir =
        fuse_async::block_on(fs.mkdir(fs.root(), b"a", Some(0o755), &Default::default())).unwrap();
    fuse_async::block_on(fs.rename(fs.root(), b"a", fs.root(), b"b", &Default::default())).unwrap();
    assert!(
        fuse_async::block_on(fs.rename(fs.root(), b"b", fs.root(), b"cc", &Default::default()))
            .unwrap_err()
            .starts_with("ENOSPC:")
    );
    let moved = fs.lookup(fs.root(), b"b", &Default::default()).unwrap();
    assert_eq!(moved.ino, dir.entry.ino);
    assert!(
        fs.lookup(fs.root(), b"cc", &Default::default())
            .unwrap_err()
            .starts_with("ENOENT:")
    );
    fuse_async::block_on(fs.rmdir(fs.root(), b"b", &Default::default())).unwrap();
    let replacement =
        fuse_async::block_on(fs.mkdir(fs.root(), b"c", Some(0o755), &Default::default())).unwrap();
    fs.forget(dir.entry.ino, 2).unwrap();
    fs.forget(replacement.entry.ino, 1).unwrap();
}

#[test]
fn abandoned_publication_returns_its_private_capacity() {
    use std::future::Future;
    use std::task::Waker;
    struct Pending(bool);
    impl FuseByteSource for Pending {
        fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
            if std::mem::replace(&mut self.0, false) {
                Poll::Ready(Some(Ok(b"abc".to_vec())))
            } else {
                Poll::Pending
            }
        }
        fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
            Poll::Ready(Ok(()))
        }
    }
    let storage = MemoryVfs::with_limits(MemoryVfsLimits {
        max_retained_bytes: 5,
        ..Default::default()
    })
    .unwrap();
    let fs = storage.fuse();
    let options = FusePublicationOptions::default();
    let mut pending =
        Box::pin(fs.publish(fs.root(), b"pending", Box::new(Pending(true)), &options));
    assert!(
        pending
            .as_mut()
            .poll(&mut Context::from_waker(Waker::noop()))
            .is_pending()
    );
    let file =
        fuse_async::block_on(fs.create_anonymous(fs.root(), 0o600, &Default::default())).unwrap();
    assert!(
        fuse_async::block_on(fs.setattr(
            file.entry.ino,
            &FuseAttributes {
                size: Some(3),
                ..Default::default()
            },
            Some(file.fh),
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("ENOSPC:")
    );
    drop(pending);
    fuse_async::block_on(fs.setattr(
        file.entry.ino,
        &FuseAttributes {
            size: Some(5),
            ..Default::default()
        },
        Some(file.fh),
        &Default::default(),
    ))
    .unwrap();
    fs.release(file.entry.ino, file.fh, &Default::default())
        .unwrap();
    fs.forget(file.entry.ino, 1).unwrap();
}

#[test]
fn first_write_preallocation_obeys_retained_and_logical_capacity() {
    for max_total_bytes in [256 * 1024 * 1024, 20_000] {
        let storage = MemoryVfs::with_limits(MemoryVfsLimits {
            max_retained_bytes: 70_000,
            max_total_bytes,
            ..Default::default()
        })
        .unwrap();
        let fs = storage.fuse();
        let data = vec![1; 10_000];
        fuse_async::block_on(write_fuse_file(&fs, b"/a", &data, &Default::default())).unwrap();
        let second = fuse_async::block_on(write_fuse_file(&fs, b"/b", &data, &Default::default()));
        if max_total_bytes == 20_000 {
            second.unwrap();
        } else {
            assert!(second.unwrap_err().starts_with("ENOSPC:"));
        }
        assert_eq!(
            fuse_async::block_on(read_fuse_file(&fs, b"/a", &Default::default())).unwrap(),
            data
        );
    }
}
