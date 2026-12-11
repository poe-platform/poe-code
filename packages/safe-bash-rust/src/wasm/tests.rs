use super::*;
use crate::vfs::fuse::FuseInode;
use crate::vfs::fuse_wire::wire::{Input, Output};

fn session() -> u32 {
    let inf = f64::INFINITY;
    let id = safe_bash_create_session(inf, inf, inf, inf);
    assert_ne!(id, 0);
    id
}

fn request(id: u32, operation: &str, build: impl FnOnce(&mut Output)) -> Result<Vec<u8>, String> {
    let mut frame = Output::default();
    frame.bytes(operation.as_bytes()).unwrap();
    build(&mut frame);
    let mut response = std::ptr::null_mut();
    let status =
        unsafe { safe_bash_fuse_request(id, frame.0.as_ptr(), frame.0.len(), &mut response, 0) };
    let bytes = if response.is_null() {
        assert_eq!(status, 0);
        Vec::new()
    } else {
        let len = status.unsigned_abs() as usize;
        unsafe { Vec::from_raw_parts(response, len, len) }
    };
    if status < 0 {
        Err(String::from_utf8(bytes).unwrap())
    } else {
        Ok(bytes)
    }
}
fn guards(frame: &mut Output) {
    frame.u32(0);
    frame.u32(0);
}
fn root(id: u32) -> FuseInode {
    Input(&request(id, "root", |_| {}).unwrap()).ino().unwrap()
}
fn lookup(id: u32, parent: FuseInode, name: &[u8]) -> Result<FuseInode, String> {
    let bytes = request(id, "lookup", |f| {
        f.ino(parent);
        f.bytes(name).unwrap()
    })?;
    Input(&bytes).ino()
}
fn exec(id: u32, script: &[u8]) -> (i32, Vec<u8>) {
    let status = unsafe { safe_bash_exec(id, script.as_ptr(), script.len(), std::ptr::null(), 0) };
    let packet =
        unsafe { std::slice::from_raw_parts(safe_bash_output_ptr(id), safe_bash_output_len(id)) };
    assert_eq!(status, i32::from_le_bytes(packet[0..4].try_into().unwrap()));
    let len = u32::from_le_bytes(packet[4..8].try_into().unwrap()) as usize;
    (status, packet[16..16 + len].to_vec())
}

#[test]
fn host_fuse_error_markers_survive_file_cleanup() {
    for code in ["ENOENT", "EACCES", "EIO"] {
        let marker = format!("{code}:fuse-host:1:2");
        let mut response = std::ptr::null_mut();
        let status = unsafe {
            write_reply(
                &mut response,
                Err(format!("{marker}; file cleanup failed: EIO: cleanup")),
            )
        };
        assert_eq!(status, -(marker.len() as i32));
        let output = unsafe { Vec::from_raw_parts(response, marker.len(), marker.len()) };
        assert_eq!(output, marker.as_bytes());
    }
}

#[test]
fn initial_namespace_obeys_memory_limits() {
    let inf = f64::INFINITY;
    for (bytes, units) in [(inf, 0.), (inf, 8.), (39., inf)] {
        assert_eq!(safe_bash_create_session(inf, inf, bytes, units), 0);
    }
    let id = safe_bash_create_session(inf, inf, 40., 9.);
    assert_ne!(id, 0);
    let error = request(id, "create", |f| {
        f.ino(root(id));
        f.bytes(b"x").unwrap();
        f.byte(1);
        f.byte(2);
        f.byte(0);
        f.byte(0);
        f.flag(true);
        f.u32(0o600);
        f.flag(false);
        f.byte(0);
        guards(f);
    })
    .unwrap_err();
    assert!(error.starts_with("ENOSPC:"), "{error}");
    safe_bash_destroy_session(id);
}

#[test]
fn session_environment_limits_links_sleep_and_output() {
    let id = session();
    unsafe {
        assert_eq!(
            safe_bash_set_env(id, b"FFI_VAR".as_ptr(), 7, b"ffi_val".as_ptr(), 7),
            0
        );
        assert_eq!(
            safe_bash_set_limit(id, b"maxLoopIterations".as_ptr(), 17, 500),
            0
        );
    }
    assert_eq!(exec(id,br#"mkdir -p sub; echo ffi-payload >sub/ffi; ln -s ffi sub/link; sleep 0.02; echo "$FFI_VAR:$(cat sub/link)""#),(0,b"ffi_val:ffi-payload\n".to_vec()));
    assert!(safe_bash_last_elapsed_ms(id) >= 20);
    safe_bash_destroy_session(id);
    assert!(
        request(id, "root", |_| {})
            .unwrap_err()
            .starts_with("EBADF:")
    );
    unsafe {
        assert_eq!(
            safe_bash_exec(id, std::ptr::null(), 0, std::ptr::null(), 0),
            -1
        );
    }
    assert_eq!(safe_bash_output_len(id), 0);
    assert!(safe_bash_output_ptr(id).is_null());
}

#[test]
fn retained_handle_survives_rename_and_unlink_and_rejects_foreign_scope() {
    let id = session();
    let dir = lookup(id, root(id), b"workspace").unwrap();
    assert_eq!(exec(id, b"printf payload >old").0, 0);
    let ino = lookup(id, dir, b"old").unwrap();
    let opened = request(id, "open", |f| {
        f.ino(ino);
        f.byte(0);
        f.byte(0);
        f.byte(0);
        f.byte(0);
        guards(f)
    })
    .unwrap();
    let fh = Input(&opened).fh().unwrap();
    let rename = |f: &mut Output| {
        f.ino(dir);
        f.bytes(b"old").unwrap();
        f.ino(dir);
        f.bytes(b"new").unwrap();
        f.flag(false);
        guards(f);
    };
    assert!(
        request(id, "rename", |f| {
            rename(f);
            f.byte(0)
        })
        .unwrap_err()
        .starts_with("EINVAL:")
    );
    request(id, "rename", rename).unwrap();
    assert!(lookup(id, dir, b"old").unwrap_err().starts_with("ENOENT:"));
    request(id, "unlink", |f| {
        f.ino(dir);
        f.bytes(b"new").unwrap();
        f.flag(false);
        f.flag(false);
        guards(f)
    })
    .unwrap();
    let read = |f: &mut Output| {
        f.ino(ino);
        f.fh(fh);
        f.u64(0);
        f.u32(7);
    };
    assert_eq!(request(id, "read", read).unwrap(), b"payload");
    let child = safe_bash_fork_session(id);
    assert_ne!(root(id), root(child));
    assert!(request(child, "read", read).is_err());
    safe_bash_destroy_session(child);
    assert_eq!(request(id, "read", read).unwrap(), b"payload");
    request(id, "release", |f| {
        f.ino(ino);
        f.fh(fh);
        f.flag(false)
    })
    .unwrap();
    assert!(request(id, "read", read).is_err());
    for i in [ino, dir] {
        request(id, "forget", |f| {
            f.ino(i);
            f.u64(1)
        })
        .unwrap();
    }
    safe_bash_destroy_session(id);
}

#[test]
fn parent_disposal_retires_its_session_without_revoking_its_fork() {
    let parent = session();
    assert_eq!(exec(parent, b"printf data >file").0, 0);
    let child = safe_bash_fork_session(parent);
    safe_bash_destroy_session(parent);
    assert!(request(parent, "root", |_| {}).is_err());
    assert_eq!(exec(child, b"cat file"), (0, b"data".to_vec()));
    safe_bash_destroy_session(child);
}


#[test]
fn native_fuse_replies_preserve_provider_diagnostic_bytes() {
    for message in [
        "ENOENT: missing entry",
        "EACCES: provider says: denied",
        "EIO:fuse-host:1:2",
    ] {
        let mut response = std::ptr::null_mut();
        let status = unsafe { write_reply(&mut response, Err(message.to_owned())) };
        assert!(status < 0);
        let len = status.unsigned_abs() as usize;
        let bytes = unsafe { Vec::from_raw_parts(response, len, len) };
        assert_eq!(bytes, message.as_bytes());
    }
}

#[test]
fn constructor_seeds_backing_device_files_before_protecting_virtual_entries() {
    for provided in [false, true] {
        let id = session();
        if provided {
            safe_bash_use_provided_devices(id);
        }
        let mut frame = Output::default();
        frame.u32(1);
        frame.bytes(b"/dev/nested").unwrap();
        frame.u32(2);
        for (path, contents) in [(b"/dev/zero".as_slice(), b"ordinary".as_slice()), (b"/dev/null", b"backing")] {
            frame.bytes(path).unwrap();
            frame.bytes(contents).unwrap();
            frame.u32(0o640);
            frame.optional(None, Output::i128);
        }
        frame.u32(1);
        frame.bytes(b"/dev/link").unwrap();
        frame.bytes(b"zero").unwrap();
        frame.bytes(b"/").unwrap();
        let mut response = std::ptr::null_mut();
        let status = unsafe { safe_bash_seed(id, frame.0.as_ptr(), frame.0.len(), &mut response) };
        if status < 0 {
            let len = status.unsigned_abs() as usize;
            let error = unsafe { Vec::from_raw_parts(response, len, len) };
            panic!("{}", String::from_utf8_lossy(&error));
        }
        assert_eq!(status, 0);
        assert!(response.is_null());
        assert_eq!(exec(id, b"ls -1 /dev"), (0, b"link\nnested\nnull\nzero\n".to_vec()));
        assert_eq!(exec(id, b"stat -c %a /dev/zero"), (0, b"640\n".to_vec()));
        assert_eq!(exec(id, b"test -d /dev/nested").0, 0);
        assert_eq!(exec(id, b"cat /dev/zero /dev/link"), (0, b"ordinaryordinary".to_vec()));
        assert_eq!(exec(id, b"cat /dev/null"), (0, if provided { b"backing".to_vec() } else { vec![] }));
        if !provided {
            assert_eq!(exec(id, b"mv /dev /renamed").0, 1);
            assert_eq!(exec(id, b"test -e /renamed").0, 1);
            assert_eq!(exec(id, b"rm /dev/null").0, 1);
            assert_eq!(exec(id, b"test -c /dev/null").0, 0);
        }
        safe_bash_destroy_session(id);
    }
}

#[test]
fn failed_constructor_seed_restores_default_device_protection() {
    let id = session();
    let mut frame = Output::default();
    frame.u32(0);
    frame.u32(2);
    for path in [b"/dev/zero".as_slice(), b"relative"] {
        frame.bytes(path).unwrap();
        frame.bytes(b"partial").unwrap();
        frame.u32(0o640);
        frame.optional(None, Output::i128);
    }
    frame.u32(0);
    frame.bytes(b"/").unwrap();
    let mut response = std::ptr::null_mut();
    let status = unsafe { safe_bash_seed(id, frame.0.as_ptr(), frame.0.len(), &mut response) };
    assert!(status < 0);
    let len = status.unsigned_abs() as usize;
    drop(unsafe { Vec::from_raw_parts(response, len, len) });
    assert_eq!(exec(id, b"cat /dev/zero"), (0, b"partial".to_vec()));
    assert_eq!(exec(id, b"test -c /dev/null").0, 0);
    assert_eq!(exec(id, b"rm /dev/null").0, 1);
    safe_bash_destroy_session(id);
}
