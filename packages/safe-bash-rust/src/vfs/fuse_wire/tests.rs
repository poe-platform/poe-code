use super::*;
use crate::fs::MemoryVfs;

#[test]
fn frames_preserve_cookie_and_name_bytes_and_reject_invalid_lengths() {
    let mut message = Output::default();
    message.bytes(&[0xff, 0, 0x80]).unwrap();
    message.u64(u64::MAX - 1);
    message.i128(i128::MIN + 7);
    let mut input = Input(&message.0);
    assert_eq!(input.bytes().unwrap(), [0xff, 0, 0x80]);
    assert_eq!(input.u64().unwrap(), u64::MAX - 1);
    assert_eq!(input.i128().unwrap(), i128::MIN + 7);
    input.end().unwrap();
    assert!(Input(&[255; 4]).bytes().is_err());
    assert!(Input(&[255; 4]).list(Input::byte).is_err());
    assert!(Input(&[2]).flag().is_err());
}

#[test]
fn fsyncdir_wire_rejects_foreign_and_released_directory_handles() {
    let fs = MemoryVfs::new().fuse();
    let resources = Mutex::default();
    let token = CancellationToken::new();
    let run = |resources: &Mutex<Resources>, frame: &Output| {
        dispatch(&fs, resources, &frame.0, &token, |_| unreachable!())
    };
    let mut open = Output::default();
    open.bytes(b"opendir").unwrap();
    open.ino(fs.root());
    let dh = Input(&run(&resources, &open).unwrap()).dh().unwrap();
    let mut sync = Output::default();
    sync.bytes(b"fsyncdir").unwrap();
    sync.ino(fs.root());
    sync.dh(dh);
    sync.flag(true);
    assert!(run(&resources, &sync).unwrap().is_empty());
    assert!(run(&Mutex::default(), &sync).unwrap_err().starts_with("EBADF:"));
    let mut close = Output::default();
    close.bytes(b"releasedir").unwrap();
    close.ino(fs.root());
    close.dh(dh);
    run(&resources, &close).unwrap();
    assert!(run(&resources, &sync).unwrap_err().starts_with("EBADF:"));
}

#[test]
fn malformed_link_has_no_effect_and_unlinked_target_stays_retained() {
    let memory = MemoryVfs::new();
    let fs = memory.fuse();
    let resources = Mutex::default();
    let token = CancellationToken::new();
    let mut link = Output::default();
    link.bytes(b"symlink").unwrap();
    link.ino(fs.root());
    link.bytes(b"test").unwrap();
    link.bytes(b"file").unwrap();
    link.u32(0);
    link.u32(0);
    link.byte(7);
    let run = |f: &Output| dispatch(&fs, &resources, &f.0, &token, |_| unreachable!());
    assert!(run(&link).unwrap_err().starts_with("EINVAL:"));
    assert!(
        fs.lookup(fs.root(), b"test", &Default::default())
            .unwrap_err()
            .starts_with("ENOENT:")
    );
    link.0.pop();
    let entry = run(&link).unwrap();
    let inode = Input(&entry).ino().unwrap();
    let mut unlink = Output::default();
    unlink.bytes(b"unlink").unwrap();
    unlink.ino(fs.root());
    unlink.bytes(b"test").unwrap();
    unlink.byte(0);
    unlink.byte(0);
    unlink.u32(0);
    unlink.u32(0);
    run(&unlink).unwrap();
    let mut read = Output::default();
    read.bytes(b"readlink").unwrap();
    read.ino(inode);
    assert_eq!(run(&read).unwrap(), b"file");
    fs.forget(inode, 1).unwrap();
    assert!(run(&read).is_err());
}

#[test]
fn replaced_entry_rejects_the_original_wire_receipt_before_rename() {
    let memory = MemoryVfs::new();
    let fs = memory.fuse();
    let controls = Default::default();
    let first = run_fuse_future(fs.symlink(fs.root(), b"target", b"first", &controls)).unwrap();
    let revision = first.stat.revision.unwrap().to_wire_bytes().unwrap();
    run_fuse_future(fs.unlink(fs.root(), b"target", &Default::default())).unwrap();
    let replacement =
        run_fuse_future(fs.symlink(fs.root(), b"target", b"second", &controls)).unwrap();
    let mut frame = Output::default();
    frame.bytes(b"rename").unwrap();
    frame.ino(fs.root());
    frame.bytes(b"target").unwrap();
    frame.ino(fs.root());
    frame.bytes(b"stolen").unwrap();
    frame.flag(false);
    frame.u32(1);
    frame.ino(fs.root());
    frame.bytes(b"target").unwrap();
    frame.flag(true);
    frame.bytes(&revision).unwrap();
    frame.u32(0);
    let error = dispatch(
        &fs,
        &Mutex::default(),
        &frame.0,
        &CancellationToken::new(),
        |_| unreachable!(),
    )
    .unwrap_err();
    assert!(error.starts_with("EAGAIN:"), "{error}");
    assert_eq!(
        fs.readlink(replacement.ino, &Default::default()).unwrap(),
        b"second"
    );
    assert!(
        fs.lookup(fs.root(), b"stolen", &Default::default())
            .is_err()
    );
    fs.forget(first.ino, 1).unwrap();
    fs.forget(replacement.ino, 1).unwrap();
}

#[test]
fn stat_wire_round_trips_storage_identity_device_numbers_and_exact_times() {
    use crate::vfs::EntryIdentity;
    let memory = MemoryVfs::new();
    let fs = memory.fuse();
    let mut stat = fs.getattr(fs.root(), None, &Default::default()).unwrap();
    stat.metadata.size = (1u64 << 46) + 37;
    stat.metadata.identity = Some(EntryIdentity::Host {
        scope: u64::MAX - 4,
        dev: u64::MAX - 3,
        ino: u64::MAX - 2,
    });
    stat.rdev_major = Some(u64::MAX - 1);
    stat.rdev_minor = Some(0x1_0000_0001);
    stat.snapshot_rmdir = true;
    stat.mtime_ns = Some(-123_456_789_123_456_789);
    stat.revision = None;
    let mut output = Output::default();
    output.stat(&stat).unwrap();
    let mut input = Input(&output.0);
    let decoded = input.host_stat(fs.root()).unwrap();
    input.end().unwrap();
    assert_eq!(decoded.metadata.size, (1u64 << 46) + 37);
    assert_eq!(decoded.metadata.identity, stat.metadata.identity);
    assert_eq!(
        (decoded.rdev_major, decoded.rdev_minor),
        (stat.rdev_major, stat.rdev_minor)
    );
    assert_eq!(decoded.mtime_ns, stat.mtime_ns);
    assert!(decoded.snapshot_rmdir);
}

#[test]
fn publication_pulls_chunks_and_cleans_unsettled_owned_tree() {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::task::{Context, Poll};
    struct Chunks {
        chunks: std::vec::IntoIter<Vec<u8>>,
        closed: Arc<AtomicBool>,
    }
    impl FuseByteSource for Chunks {
        fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
            Poll::Ready(self.chunks.next().map(Ok))
        }
        fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
            self.closed.store(true, Ordering::Release);
            Poll::Ready(Ok(()))
        }
    }
    let memory = MemoryVfs::new();
    let fs = memory.fuse();
    let resources = Mutex::default();
    let mut frame = Output::default();
    frame.bytes(b"publish").unwrap();
    frame.ino(fs.root());
    frame.bytes(b"result").unwrap();
    frame.u32(123);
    frame.flag(false);
    frame.optional(Some(4), Output::u64);
    frame.flag(false);
    frame.flag(false);
    frame.flag(false);
    frame.flag(true);
    frame.flag(false);
    frame.flag(false);
    frame.u32(0);
    frame.u32(0);
    frame.u32(0);
    let closed = Arc::new(AtomicBool::new(false));
    let closed_copy = closed.clone();
    let response = dispatch(
        &fs,
        &resources,
        &frame.0,
        &CancellationToken::new(),
        move |id| {
            assert_eq!(id, 123);
            Box::new(Chunks {
                chunks: vec![vec![1, 2], vec![0, 255]].into_iter(),
                closed: closed_copy.clone(),
            })
        },
    )
    .unwrap();
    assert!(closed.load(Ordering::Acquire));
    let inode = Input(&response).ino().unwrap();
    let handle = run_fuse_future(fs.open(
        inode,
        &FuseOpenOptions {
            access: FuseAccess::Read,
            special: None,
            synchronization: None,
            write_operation: None,
        },
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        fs.read(inode, handle, 0, 4, &Default::default()).unwrap(),
        [1, 2, 0, 255]
    );
    fs.release(inode, handle, &Default::default()).unwrap();
    run_fuse_future(resources.into_inner().unwrap().destroy(&fs)).unwrap();
    assert!(
        fs.lookup(fs.root(), b"result", &Default::default())
            .unwrap_err()
            .starts_with("ENOENT:")
    );
}

#[test]
fn borrowed_crash_cleanup_releases_only_its_lookup_and_handles() {
    let memory = MemoryVfs::new();
    let fs = memory.fuse();
    let made = run_fuse_future(fs.create(fs.root(), b"file", &Default::default())).unwrap();
    fs.release(made.entry.ino, made.fh, &Default::default())
        .unwrap();
    let held = Mutex::default();
    let other = Mutex::default();
    let token = CancellationToken::new();
    let request = |resources: &Mutex<Resources>, op: &str, build: &dyn Fn(&mut Output)| {
        let mut frame = Output::default();
        frame.bytes(op.as_bytes()).unwrap();
        build(&mut frame);
        dispatch(&fs, resources, &frame.0, &token, |_| unreachable!())
    };
    let lookup = |f: &mut Output| {
        f.ino(fs.root());
        f.bytes(b"file").unwrap();
    };
    let inode = Input(&request(&held, "lookup", &lookup).unwrap())
        .ino()
        .unwrap();
    request(&other, "lookup", &lookup).unwrap();
    let handle = Input(
        &request(&held, "open", &|f| {
            f.ino(inode);
            f.byte(0);
            f.byte(0);
            f.byte(0);
            f.byte(0);
            f.u32(0);
            f.u32(0)
        })
        .unwrap(),
    )
    .fh()
    .unwrap();
    let directory = Input(&request(&held, "opendir", &|f| f.ino(fs.root())).unwrap())
        .dh()
        .unwrap();
    assert!(
        request(&other, "release", &|f| {
            f.ino(inode);
            f.fh(handle);
            f.flag(false)
        })
        .unwrap_err()
        .starts_with("EBADF:")
    );
    run_fuse_future(held.into_inner().unwrap().destroy(&fs)).unwrap();
    assert!(fs.file_info(inode, handle, &Default::default()).is_err());
    assert!(
        fs.readdir(fs.root(), directory, 0, 1, &Default::default())
            .is_err()
    );
    assert!(fs.getattr(inode, None, &Default::default()).is_ok());
    run_fuse_future(other.into_inner().unwrap().destroy(&fs)).unwrap();
    fs.forget(made.entry.ino, 1).unwrap();
    assert!(fs.getattr(inode, None, &Default::default()).is_err());
}

#[test]
fn backup_wire_displaces_for_all_publications_and_links() {
    for operation in ["publish", "publishSymlink", "link"] {
        let fs = MemoryVfs::new().fuse();
        run_fuse_future(crate::vfs::fuse_runtime::write_fuse_file(&fs, b"/target", b"old", &Default::default())).unwrap();
        run_fuse_future(crate::vfs::fuse_runtime::write_fuse_file(&fs, b"/source", b"new", &Default::default())).unwrap();
        let old = fs.lookup(fs.root(), b"target", &Default::default()).unwrap();
        let source = fs.lookup(fs.root(), b"source", &Default::default()).unwrap();
        let mut frame = Output::default();
        frame.bytes(operation.as_bytes()).unwrap();
        if operation == "link" { frame.ino(source.ino); }
        frame.ino(fs.root());
        frame.bytes(b"target").unwrap();
        if operation == "publish" { frame.u32(17); }
        if operation == "publishSymlink" { frame.bytes(b"source").unwrap(); }
        if operation == "link" {
            frame.byte(2);
            frame.bytes(&old.stat.revision.as_ref().unwrap().to_wire_bytes().unwrap()).unwrap();
            frame.guards(fs.root().scope, &Default::default()).unwrap();
        } else {
            frame.flag(true);
            frame.bytes(&old.stat.revision.as_ref().unwrap().to_wire_bytes().unwrap()).unwrap();
            for _ in 0..4 { frame.flag(false); } // max bytes, mode, timestamps
            frame.flag(false); // own cleanup
            frame.flag(false); // preserve identity
        }
        frame.flag(true);
        frame.ino(fs.root());
        frame.bytes(b"target~").unwrap();
        frame.flag(false); // absent backup
        frame.guards(fs.root().scope, &Default::default()).unwrap();
        frame.flag(true); // rename follows backup guards
        if operation != "link" {
            frame.u32(0); // companion removals
            frame.guards(fs.root().scope, &Default::default()).unwrap();
        }
        struct Bytes(bool);
        impl FuseByteSource for Bytes {
            fn poll_next(&mut self, _: &mut std::task::Context<'_>) -> std::task::Poll<Option<Result<Vec<u8>, String>>> {
                std::task::Poll::Ready(if std::mem::replace(&mut self.0, false) { Some(Ok(b"new".to_vec())) } else { None })
            }
            fn poll_close(&mut self, _: &mut std::task::Context<'_>) -> std::task::Poll<Result<(), String>> { std::task::Poll::Ready(Ok(())) }
        }
        let resources = Mutex::default();
        let token = CancellationToken::new();
        dispatch(&fs, &resources, &frame.0, &token, |id| { assert_eq!(id, 17); Box::new(Bytes(true)) }).unwrap();
        assert_eq!(fs.lookup(fs.root(), b"target~", &Default::default()).unwrap().ino, old.ino);
        assert_ne!(fs.lookup(fs.root(), b"target", &Default::default()).unwrap().ino, old.ino);
        // An old or malformed frame must fail rather than silently choose snapshot semantics.
        let end = frame.0.pop().unwrap();
        assert!(dispatch(&fs, &resources, &frame.0, &token, |_| panic!("invalid frame acquired source")).is_err());
        frame.0.push(end);
    }
}

#[test]
fn snapshot_wire_retains_content_and_file_handle_ownership() {
    let fs = MemoryVfs::new().fuse();
    run_fuse_future(crate::vfs::fuse_runtime::write_fuse_file(
        &fs,
        b"/file",
        b"before",
        &Default::default(),
    ))
    .unwrap();
    let inode = fs
        .lookup(fs.root(), b"file", &Default::default())
        .unwrap()
        .ino;
    let resources = Mutex::default();
    let token = CancellationToken::new();
    let mut open = Output::default();
    open.bytes(b"openSnapshot").unwrap();
    open.ino(inode);
    let handle = Input(&dispatch(&fs, &resources, &open.0, &token, |_| unreachable!()).unwrap())
        .fh()
        .unwrap();
    run_fuse_future(crate::vfs::fuse_runtime::write_fuse_file(
        &fs,
        b"/file",
        b"changed contents",
        &Default::default(),
    ))
    .unwrap();
    let mut read = Output::default();
    read.bytes(b"read").unwrap();
    read.ino(inode);
    read.fh(handle);
    read.u64(0);
    read.u32(32);
    assert_eq!(
        dispatch(&fs, &resources, &read.0, &token, |_| unreachable!()).unwrap(),
        b"before"
    );
    assert!(
        dispatch(&fs, &Mutex::default(), &read.0, &token, |_| unreachable!())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    let mut end = Output::default();
    end.bytes(b"seekEnd").unwrap();
    end.ino(inode);
    end.fh(handle);
    assert_eq!(
        Input(&dispatch(&fs, &resources, &end.0, &token, |_| unreachable!()).unwrap())
            .u64()
            .unwrap(),
        6
    );
    let mut close = Output::default();
    close.bytes(b"release").unwrap();
    close.ino(inode);
    close.fh(handle);
    close.flag(false);
    dispatch(&fs, &resources, &close.0, &token, |_| unreachable!()).unwrap();
    assert!(
        dispatch(&fs, &resources, &read.0, &token, |_| unreachable!())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    assert!(resources.lock().unwrap().files.is_empty());
    fs.forget(inode, 1).unwrap();
}

#[test]
fn snapshot_wire_destroy_and_cancel_use_existing_handle_retirement() {
    let fs = MemoryVfs::new().fuse();
    let made = run_fuse_future(fs.create(fs.root(), b"file", &Default::default())).unwrap();
    fs.release(made.entry.ino, made.fh, &Default::default())
        .unwrap();
    let mut open = Output::default();
    open.bytes(b"openSnapshot").unwrap();
    open.ino(made.entry.ino);
    let resources = Mutex::default();
    let token = CancellationToken::new();
    let handle = Input(&dispatch(&fs, &resources, &open.0, &token, |_| unreachable!()).unwrap())
        .fh()
        .unwrap();
    run_fuse_future(resources.into_inner().unwrap().destroy(&fs)).unwrap();
    assert!(
        fs.file_info(made.entry.ino, handle, &Default::default())
            .is_err()
    );
    let resources = Mutex::default();
    token.cancel();
    assert!(dispatch(&fs, &resources, &open.0, &token, |_| unreachable!()).is_err());
    assert!(resources.lock().unwrap().files.is_empty());
    fs.forget(made.entry.ino, 1).unwrap();
}

#[test]
fn range_wire_rejects_malformed_and_unsupported_requests_without_a_handle() {
    let fs = MemoryVfs::new().fuse();
    let resources = Mutex::default();
    let token = CancellationToken::new();
    for end in [None, Some(u64::MAX)] {
        let mut request = Output::default();
        request.bytes(b"openReadRange").unwrap();
        request.ino(fs.root());
        request.u64(u64::MAX - 1);
        request.optional(end, Output::u64);
        assert!(
            dispatch(&fs, &resources, &request.0, &token, |_| unreachable!())
                .unwrap_err()
                .starts_with("ENOTSUP:")
        );
        request.0.push(0);
        assert!(
            dispatch(&fs, &resources, &request.0, &token, |_| unreachable!())
                .unwrap_err()
                .starts_with("EINVAL:")
        );
        request.0.pop();
        request.0.pop();
        assert!(
            dispatch(&fs, &resources, &request.0, &token, |_| unreachable!())
                .unwrap_err()
                .starts_with("EINVAL:")
        );
        assert!(resources.lock().unwrap().files.is_empty());
    }
    let mut request = Output::default();
    request.bytes(b"openReadRange").unwrap();
    request.ino(fs.root());
    request.u64(0);
    request.optional(None, Output::u64);
    token.cancel();
    assert!(
        dispatch(&fs, &resources, &request.0, &token, |_| unreachable!())
            .unwrap_err()
            .starts_with("ECANCELED:")
    );
    assert!(resources.lock().unwrap().files.is_empty());
}


#[test]
fn guarded_getattr_wire_preserves_expected_revision_and_checks_staleness() {
    let fs = MemoryVfs::new().fuse();
    let created = run_fuse_future(fs.create(fs.root(), b"file", &Default::default())).unwrap();
    let revision = created.entry.stat.revision.as_ref().unwrap().to_wire_bytes().unwrap();
    let mut frame = Output::default();
    frame.bytes(b"getattr").unwrap();
    frame.ino(created.entry.ino);
    frame.flag(false);
    frame.flag(true);
    frame.bytes(&revision).unwrap();
    let run = |frame: &Output| dispatch(&fs, &Mutex::default(), &frame.0, &CancellationToken::new(), |_| unreachable!());
    assert!(run(&frame).is_ok());
    fs.write(created.entry.ino, created.fh, 0, b"changed", &Default::default()).unwrap();
    assert!(run(&frame).unwrap_err().starts_with("EAGAIN:"));
    let mut unguarded = Output::default();
    unguarded.bytes(b"getattr").unwrap();
    unguarded.ino(created.entry.ino);
    unguarded.flag(false);
    unguarded.flag(false);
    assert!(run(&unguarded).is_ok());
    fs.release(created.entry.ino, created.fh, &Default::default()).unwrap();
    fs.forget(created.entry.ino, 1).unwrap();
    run_fuse_future(fs.destroy()).unwrap();
}
