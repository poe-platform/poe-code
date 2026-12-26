use super::*;
use std::cell::Cell;

thread_local! {
    static DEFLATE_CALLS: Cell<usize> = const { Cell::new(0) };
}

pub(super) fn zlib_deflate(bytes: &[u8]) -> Vec<u8> {
    DEFLATE_CALLS.with(|calls| calls.set(calls.get() + 1));
    crate::utils::zlib_deflate(bytes)
}

#[test]
fn existing_content_and_wrapped_objects_skip_compression() {
    let content = [b'x'; 512];
    let wrapped = GitObject::wrap("blob", &content);
    let expected = crate::utils::zlib_deflate(&wrapped);
    let oid = hash_object("blob", &content);
    let path = format!("/repo/.git/objects/{}/{}", &oid[..2], &oid[2..]);
    for (format, bytes) in [("content", content.as_slice()), ("wrapped", &wrapped)] {
        let fs = MemoryFs::new();
        DEFLATE_CALLS.set(0);
        for _ in 0..3 {
            // Non-deflated inputs compute their own ID, ignoring the override.
            assert_eq!(
                _write_object(
                    &fs,
                    "/repo/.git",
                    "blob",
                    bytes,
                    format,
                    Some("ignored"),
                    false
                )
                .unwrap(),
                oid
            );
            assert_eq!(fs.read(&path).unwrap(), expected);
            assert_eq!(DEFLATE_CALLS.get(), 1);
        }
    }
}

#[test]
fn deflated_objects_preserve_supplied_bytes_and_id_override() {
    let wrapped = b"blob 5\0hello";
    let deflated = crate::utils::zlib_deflate(wrapped);
    let oid = hash_object("blob", b"hello");
    for override_id in [None, Some("1234567890123456789012345678901234567890")] {
        let fs = MemoryFs::new();
        let expected_oid = override_id.unwrap_or(&oid);
        let path = format!(
            "/repo/.git/objects/{}/{}",
            &expected_oid[..2],
            &expected_oid[2..]
        );
        DEFLATE_CALLS.set(0);
        for _ in 0..2 {
            assert_eq!(
                _write_object(
                    &fs,
                    "/repo/.git",
                    "blob",
                    &deflated,
                    "deflated",
                    override_id,
                    false
                )
                .unwrap(),
                expected_oid
            );
            assert_eq!(fs.read(&path).unwrap(), deflated);
        }
        assert_eq!(DEFLATE_CALLS.get(), 0);
    }
    let fs = MemoryFs::new();
    assert!(
        _write_object(
            &fs,
            "/repo/.git",
            "blob",
            b"invalid",
            "deflated",
            None,
            false
        )
        .is_err()
    );
    assert_eq!(
        _write_object(
            &fs,
            "/repo/.git",
            "blob",
            b"opaque",
            "deflated",
            Some(&oid),
            false
        )
        .unwrap(),
        oid
    );
    let path = format!("/repo/.git/objects/{}/{}", &oid[..2], &oid[2..]);
    assert_eq!(fs.read(&path).unwrap(), b"opaque");
}

#[test]
fn repeated_add_compresses_each_distinct_blob_once() {
    let fs = MemoryFs::new();
    crate::init(&fs, Some("/repo"), None, false, None).unwrap();
    let content = [b'x'; 512];
    for name in ["a", "b", "c"] {
        fs.write(&format!("/repo/{name}"), &content);
    }
    DEFLATE_CALLS.set(0);
    let result = crate::execute_git_cli(&fs, "/repo", &["add", "-A"]);
    assert_eq!(result.exit_code, 0, "{result:?}");
    let index = fs.read("/repo/.git/index").unwrap();
    let entries = crate::models::GitIndex::from_buffer(&index)
        .unwrap()
        .entries();
    assert_eq!(entries.len(), 3);
    let oid = hash_object("blob", &content);
    for (entry, name) in entries.iter().zip(["a", "b", "c"]) {
        assert_eq!(entry.path, name);
        assert_eq!(entry.oid, oid);
        assert_eq!(entry.size, 512);
        assert_eq!(entry.mode, 0o100644);
    }
    let path = format!("/repo/.git/objects/{}/{}", &oid[..2], &oid[2..]);
    let stored = fs.read(&path).unwrap();
    assert_eq!(
        zlib_inflate(&stored).unwrap(),
        GitObject::wrap("blob", &content)
    );
    assert_eq!(DEFLATE_CALLS.get(), 1);
    let result = crate::execute_git_cli(&fs, "/repo", &["add", "-A"]);
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(fs.read("/repo/.git/index").unwrap(), index);
    assert_eq!(fs.read(&path).unwrap(), stored);
    assert_eq!(DEFLATE_CALLS.get(), 1);
    fs.write("/repo/b", b"changed");
    let result = crate::execute_git_cli(&fs, "/repo", &["add", "-A"]);
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(DEFLATE_CALLS.get(), 2);
}
