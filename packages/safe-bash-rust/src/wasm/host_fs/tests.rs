use super::*;
use crate::budget::CancellationToken;
use crate::vfs::fuse_runtime::run_fuse_future;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::task::{Context, Poll};

unsafe extern "C" fn publication(request: *const Request, reply: *mut Reply, _: u32) -> i32 {
    let data = unsafe { &(*request).data };
    let mut input = Input(unsafe { std::slice::from_raw_parts(data.ptr, data.len) });
    let mut out = Output::default();
    match input.text().unwrap() {
        "publishBegin" => {
            out.u32(42);
            out.byte(0);
        }
        "publishStep" => {
            assert_eq!(input.u32().unwrap(), 42);
            match input.byte().unwrap() {
                0 => {
                    assert_eq!(input.bytes().unwrap(), [0, 255]);
                    out.byte(0);
                }
                1 | 3 => out.byte(1),
                2 => {
                    out.byte(3);
                    out.bytes(b"EIO: publication rejected").unwrap();
                }
                _ => unreachable!(),
            }
        }
        _ => unreachable!(),
    }
    let size = out.0.len();
    unsafe {
        reply.write(Reply {
            ptr: Box::into_raw(out.0.into_boxed_slice()).cast::<u8>(),
            len: size,
        });
    }
    0
}

unsafe extern "C" fn commit_at_eof(request: *const Request, reply: *mut Reply, id: u32) -> i32 {
    let data = unsafe { &(*request).data };
    let mut input = Input(unsafe { std::slice::from_raw_parts(data.ptr, data.len) });
    if input.text().unwrap() != "publishStep"
        || input.u32().unwrap() != 42
        || input.byte().unwrap() != 1
    {
        return unsafe { publication(request, reply, id) };
    }
    let mut out = Output::default();
    out.byte(2);
    let fs = crate::fs::MemoryVfs::new().fuse();
    let mut stat = fs.getattr(fs.root(), None, &Default::default()).unwrap();
    stat.metadata.identity = None;
    stat.revision = None;
    out.ino(FuseInode { scope: 1, id: 2 });
    out.stat(&stat).unwrap();
    out.flag(false);
    out.flag(false);
    let size = out.0.len();
    unsafe {
        reply.write(Reply {
            ptr: Box::into_raw(out.0.into_boxed_slice()).cast::<u8>(),
            len: size,
        });
    }
    0
}

struct Source {
    polls: usize,
    closed: Arc<AtomicUsize>,
    waiting: Option<std::sync::mpsc::SyncSender<()>>,
}
impl FuseByteSource for Source {
    fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
        if let Some(waiting) = self.waiting.take() {
            waiting.send(()).unwrap();
            return Poll::Pending;
        }
        self.polls += 1;
        Poll::Ready((self.polls == 1).then(|| Ok(vec![0, 255])))
    }
    fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
        self.closed.fetch_add(1, Ordering::SeqCst);
        Poll::Ready(Ok(()))
    }
}
fn host() -> HostFs {
    HostFs {
        call: publication,
        root: FuseInode { scope: 1, id: 1 },
        fsync: false,
        path_limits: None,
        cleanup_ids: Default::default(),
    }
}

#[test]
fn copy_up_capacity_refuses_before_host_or_producer_admission() {
    static CALLS: AtomicUsize = AtomicUsize::new(0);
    unsafe extern "C" fn count(_: *const Request, _: *mut Reply, _: u32) -> i32 {
        CALLS.fetch_add(1, Ordering::SeqCst);
        -1
    }
    let mut fs = host();
    fs.call = count;
    let closed = Arc::new(AtomicUsize::new(0));
    let result = run_fuse_future(fs.publish(
        fs.root(), b"name",
        Box::new(Source { polls: 0, closed: closed.clone(), waiting: None }),
        &FusePublicationOptions { reserve_copy_up_capacity: true, ..Default::default() },
    ));
    assert!(result.err().unwrap().starts_with("ENOTSUP:"));
    assert_eq!(CALLS.load(Ordering::SeqCst), 0);
    assert_eq!(closed.load(Ordering::SeqCst), 0);
}

#[test]
fn publication_closes_once_after_the_last_demand() {
    let fs = host();
    let closed = Arc::new(AtomicUsize::new(0));
    let result = run_fuse_future(fs.publish(
        fs.root(),
        b"name",
        Box::new(Source {
            polls: 0,
            closed: closed.clone(),
            waiting: None,
        }),
        &Default::default(),
    ));
    assert_eq!(result.err().unwrap(), "EIO: publication rejected");
    assert_eq!(closed.load(Ordering::SeqCst), 1);
}

#[test]
fn publication_can_commit_as_soon_as_the_source_reaches_eof() {
    let mut fs = host();
    fs.call = commit_at_eof;
    let closed = Arc::new(AtomicUsize::new(0));
    let entry = run_fuse_future(fs.publish(
        fs.root(),
        b"name",
        Box::new(Source {
            polls: 0,
            closed: closed.clone(),
            waiting: None,
        }),
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(entry.entry.ino.id, 2);
    assert_eq!(closed.load(Ordering::SeqCst), 1);
}

#[test]
fn cancelling_a_pending_source_wakes_publication_and_closes_it() {
    let (tx, rx) = std::sync::mpsc::sync_channel(0);
    let token = CancellationToken::new();
    let closed = Arc::new(AtomicUsize::new(0));
    std::thread::scope(|scope| {
        let cancel = token.clone();
        scope.spawn(move || {
            rx.recv().unwrap();
            cancel.cancel();
        });
        let fs = host();
        let options = FusePublicationOptions {
            mutation: FuseMutationOptions {
                operation: FuseOptions {
                    cancel: Some(&token),
                    ..Default::default()
                },
                ..Default::default()
            },
            ..Default::default()
        };
        let result = run_fuse_future(fs.publish(
            fs.root(),
            b"name",
            Box::new(Source {
                polls: 0,
                closed: closed.clone(),
                waiting: Some(tx),
            }),
            &options,
        ));
        assert!(result.err().unwrap().starts_with("ECANCELED:"));
    });
    assert_eq!(closed.load(Ordering::SeqCst), 1);
}

#[test]
fn backup_codec_places_rename_after_guards_and_rejects_invalid_flags() {
    let fs = HostFs { call: publication, root: FuseInode { scope: 1, id: 1 }, fsync: false, path_limits: None, cleanup_ids: Default::default() };
    for rename in [false, true] {
        let options = FusePublicationOptions {
            backup: Some(FusePublicationBackup { rename, parent: fs.root, name: b"backup".to_vec(), expected: None, mutation: Default::default() }),
            ..Default::default()
        };
        let mut frame = Output::default();
        fs.publication_backup(&mut frame, options.backup.as_ref()).unwrap();
        let mut input = Input(&frame.0);
        assert!(input.flag().unwrap());
        assert_eq!(input.ino().unwrap(), fs.root);
        assert_eq!(input.bytes().unwrap(), b"backup");
        assert!(input.optional(Input::revision).unwrap().is_none());
        input.guards().unwrap();
        assert_eq!(input.flag().unwrap(), rename);
        input.end().unwrap();
        if rename {
            let invalid = FusePublicationOptions { preserve_identity: true, ..options };
            assert!(fs.publication_options(&mut Output::default(), &invalid).unwrap_err().starts_with("EINVAL:"));
        }
    }
}

#[test]
fn backup_cancellation_during_source_close_cannot_commit() {
    struct CancelOnClose<'a> { token: &'a CancellationToken, closed: &'a AtomicUsize, pending: bool }
    impl FuseByteSource for CancelOnClose<'_> {
        fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> { Poll::Ready(None) }
        fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
            self.closed.fetch_add(1, Ordering::SeqCst);
            self.token.cancel();
            if self.pending { Poll::Pending } else { Poll::Ready(Ok(())) }
        }
    }
    for pending in [false, true] {
        let mut fs = host();
        fs.call = commit_at_eof;
        let token = CancellationToken::new();
        let closed = AtomicUsize::new(0);
        let options = FusePublicationOptions {
            backup: Some(FusePublicationBackup {
                rename: true, parent: fs.root(), name: b"backup".to_vec(), expected: None,
                mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&token), ..Default::default() }, ..Default::default() },
            }),
            ..Default::default()
        };
        let mut future = fs.publish(fs.root(), b"name", Box::new(CancelOnClose { token: &token, closed: &closed, pending }), &options);
        match future.as_mut().poll(&mut Context::from_waker(std::task::Waker::noop())) {
            Poll::Ready(Err(reason)) => assert!(reason.starts_with("ECANCELED:"), "{reason}"),
            other => panic!("cancelled source close must abort publication: {other:?}"),
        }
        assert_eq!(closed.load(Ordering::SeqCst), 1);
    }
}

#[test]
fn snapshot_host_sends_only_inode_and_checks_cancellation_before_admission() {
    static CALLS: AtomicUsize = AtomicUsize::new(0);
    unsafe extern "C" fn snapshot(request: *const Request, reply: *mut Reply, _: u32) -> i32 {
        CALLS.fetch_add(1, Ordering::SeqCst);
        let data = unsafe { &(*request).data };
        let mut input = Input(unsafe { std::slice::from_raw_parts(data.ptr, data.len) });
        assert_eq!(input.text().unwrap(), "openSnapshot");
        assert_eq!(input.ino().unwrap(), FuseInode { scope: 1, id: 1 });
        input.end().unwrap();
        let mut out = Output::default();
        out.fh(FuseFileHandle {
            scope: 1,
            id: u64::MAX - 1,
        });
        let len = out.0.len();
        unsafe {
            reply.write(Reply {
                ptr: Box::into_raw(out.0.into_boxed_slice()).cast::<u8>(),
                len,
            });
        }
        0
    }
    let mut fs = host();
    fs.call = snapshot;
    let token = CancellationToken::new();
    token.cancel();
    let options = FuseOptions {
        cancel: Some(&token),
        ..Default::default()
    };
    assert!(run_fuse_future(fs.open_snapshot(fs.root(), &options)).is_err());
    assert_eq!(CALLS.load(Ordering::SeqCst), 0);
    let handle = run_fuse_future(fs.open_snapshot(fs.root(), &Default::default())).unwrap();
    assert_eq!(
        handle,
        FuseFileHandle {
            scope: 1,
            id: u64::MAX - 1
        }
    );
    assert_eq!(CALLS.load(Ordering::SeqCst), 1);
}

#[test]
fn range_host_preserves_exact_optional_bounds_and_pre_admission_cancellation() {
    static CALLS: AtomicUsize = AtomicUsize::new(0);
    unsafe extern "C" fn range(request: *const Request, reply: *mut Reply, _: u32) -> i32 {
        let call = CALLS.fetch_add(1, Ordering::SeqCst);
        let data = unsafe { &(*request).data };
        let mut input = Input(unsafe { std::slice::from_raw_parts(data.ptr, data.len) });
        assert_eq!(input.text().unwrap(), "openReadRange");
        assert_eq!(input.ino().unwrap(), FuseInode { scope: 1, id: 1 });
        assert_eq!(input.u64().unwrap(), u64::MAX - 1);
        assert_eq!(
            input.optional(Input::u64).unwrap(),
            if call == 0 { None } else { Some(u64::MAX) }
        );
        input.end().unwrap();
        let mut out = Output::default();
        out.fh(FuseFileHandle {
            scope: 1,
            id: u64::MAX,
        });
        let len = out.0.len();
        unsafe {
            reply.write(Reply {
                ptr: Box::into_raw(out.0.into_boxed_slice()).cast::<u8>(),
                len,
            });
        }
        0
    }
    let mut fs = host();
    fs.call = range;
    let token = CancellationToken::new();
    token.cancel();
    let options = FuseOptions {
        cancel: Some(&token),
        ..Default::default()
    };
    assert!(
        run_fuse_future(fs.open_read_range(fs.root(), 0, None, &options))
            .unwrap_err()
            .starts_with("ECANCELED:")
    );
    assert_eq!(CALLS.load(Ordering::SeqCst), 0);
    for end in [None, Some(u64::MAX)] {
        let handle =
            run_fuse_future(fs.open_read_range(fs.root(), u64::MAX - 1, end, &Default::default()))
                .unwrap();
        assert_eq!(
            handle,
            FuseFileHandle {
                scope: 1,
                id: u64::MAX
            }
        );
    }
    assert_eq!(CALLS.load(Ordering::SeqCst), 2);
}
