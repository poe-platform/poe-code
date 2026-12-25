use super::*;
use crate::vfs::fuse_runtime::*;
use crate::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn archive_record(name: &str, kind: u8, body: &[u8]) -> Vec<u8> {
    let mut bytes = header((name, ""), "", kind, 0o644, [3, 4], 10, body.len()).to_vec();
    bytes.extend_from_slice(body);
    bytes.resize(bytes.len().next_multiple_of(512), 0);
    bytes
}

fn pax(kind: u8, fields: &[(&str, &str)]) -> Vec<u8> {
    let mut records = String::new();
    for (key, value) in fields {
        record(&mut records, key, value);
    }
    archive_record("PaxHeader", kind, records.as_bytes())
}

fn original() -> Vec<u8> {
    [
        pax(
            b'g',
            &[
                ("uname", "owner"),
                ("gname", "staff"),
                ("comment", "kept"),
                ("uid", "42"),
                ("mtime", "100"),
            ],
        ),
        archive_record("a", b'0', b"a"),
        archive_record("b", b'0', b"b"),
        vec![0; 1024],
    ]
    .concat()
}

fn setup(archive: &[u8]) -> (MemoryVfs, Shell) {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/archive",
        archive,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("printf A > a; printf B > b; printf c > c; touch -d @50 a; touch -d @200 b c")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    (fs, shell)
}

#[test]
fn global_pax_mutations_match_recorded_gnu_member_effects() {
    // GNU tar 1.35 recorded behavior, also covered by the TypeScript command:
    // appended/concatenated USTAR members inherit global metadata; deleting a
    // member removes its preceding extended headers, including global headers.
    let original = original();
    let other = [archive_record("d", b'0', b"d"), vec![0; 1024]].concat();
    for (command, names, contents, owners, retained) in [
        (
            "tar -rf archive --format=ustar c",
            "a\nb\nc\n",
            "abc",
            vec![42, 42, 42],
            &original[..3072],
        ),
        (
            "tar -uf archive --format=ustar a b",
            "a\nb\nb\n",
            "abB",
            vec![42, 42, 42],
            &original[..3072],
        ),
        (
            "tar --delete -f archive a",
            "b\n",
            "b",
            vec![3],
            &original[2048..3072],
        ),
        (
            "tar --delete -f archive b",
            "a\n",
            "a",
            vec![42],
            &original[..2048],
        ),
        (
            "tar -Af archive other",
            "a\nb\nd\n",
            "abd",
            vec![42, 42, 42],
            &original[..3072],
        ),
    ] {
        let (fs, mut shell) = setup(&original);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/other",
            &other,
            &Default::default(),
        ))
        .unwrap();
        let listed = shell.exec("tar -tf archive").unwrap();
        assert_eq!((listed.exit_code, listed.stdout.as_str()), (0, "a\nb\n"));
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "", ""),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
        let listed = shell.exec("tar -tf archive").unwrap();
        assert_eq!(
            (listed.exit_code, listed.stdout.as_str()),
            (0, names),
            "{command}"
        );
        let extracted = shell.exec("tar -xOf archive").unwrap();
        assert_eq!(
            (extracted.exit_code, extracted.stdout.as_str()),
            (0, contents),
            "{command}"
        );
        let bytes =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/archive", &Default::default())).unwrap();
        assert!(
            bytes.starts_with(retained),
            "{command}: existing records changed"
        );
        let mut actual = Vec::new();
        read_members(&bytes, false, false, |member, _| {
            actual.push(member.uid.unwrap());
            assert_eq!(
                member.mtime_ns,
                Some(
                    if command.ends_with("archive a") {
                        10
                    } else {
                        100
                    } * 1_000_000_000
                )
            );
            Ok(())
        })
        .unwrap();
        assert_eq!(actual, owners, "{command}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/other", &Default::default())).unwrap(),
            other
        );
        // Extraction replaces the earlier a/b instances with the last member.
        let extracted = shell
            .exec("mkdir restored; tar -xf archive -C restored")
            .unwrap();
        assert_eq!(extracted.exit_code, 0, "{}", extracted.stderr);
        if command.starts_with("tar -uf") {
            assert_eq!(shell.exec("cat restored/b").unwrap().stdout, "B");
        }
    }
}

#[test]
fn global_pax_trailing_state_and_local_overrides_survive_mutation() {
    let global = pax(b'g', &[("uid", "42"), ("mtime", "100")]);
    let local = pax(b'x', &[("uid", "7")]);
    let tail = pax(b'g', &[("uid", "99")]);
    let prefix = [global, local, archive_record("a", b'0', b"a"), tail].concat();
    let original = [prefix.clone(), vec![0; 1024]].concat();
    for command in ["tar -rf archive --format=ustar c", "tar -Af archive other"] {
        let (fs, mut shell) = setup(&original);
        let other = [archive_record("c", b'0', b"c"), vec![0; 1024]].concat();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/other",
            &other,
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        let bytes =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/archive", &Default::default())).unwrap();
        assert!(bytes.starts_with(&prefix));
        let mut owners = Vec::new();
        read_members(&bytes, false, false, |member, _| {
            owners.push(member.uid.unwrap());
            Ok(())
        })
        .unwrap();
        assert_eq!(owners, [7, 99]);
        assert_eq!(shell.exec("tar -xOf archive").unwrap().stdout, "ac");
    }
}

#[test]
fn global_pax_concatenation_preserves_source_headers_and_their_scope() {
    let original = original();
    let (fs, mut shell) = setup(&original);
    let source = [
        pax(b'g', &[("uid", "77")]),
        archive_record("d", b'0', b"d"),
        pax(b'g', &[("uid", "99")]),
    ]
    .concat();
    let other = [source.clone(), vec![0; 1024]].concat();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/other",
        &other,
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("tar -Af archive other; tar -rf archive --format=ustar c")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(result.stderr.is_empty());
    let bytes =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/archive", &Default::default())).unwrap();
    assert_eq!(&bytes[3072..3072 + source.len()], source);
    let mut owners = Vec::new();
    read_members(&bytes, false, false, |member, _| {
        owners.push(member.uid.unwrap());
        Ok(())
    })
    .unwrap();
    assert_eq!(owners, [42, 42, 77, 99]);
    assert_eq!(shell.exec("tar -xOf archive").unwrap().stdout, "abdc");
}

#[test]
fn global_pax_failed_mutations_and_unchanged_updates_preserve_archive() {
    let original = original();
    for (command, diagnostic) in [
        ("tar -uf archive a", ""),
        ("tar -rf archive c missing", "ENOENT"),
        ("tar -uf archive b missing", "ENOENT"),
        ("tar --delete -f archive a missing", "member not found"),
        ("tar -Af archive other", "truncated archive"),
    ] {
        let (fs, mut shell) = setup(&original);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/other",
            b"bad",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec(command).unwrap();
        assert_eq!(
            result.exit_code,
            if diagnostic.is_empty() { 0 } else { 2 },
            "{command}: {}",
            result.stderr
        );
        assert!(
            result.stderr.contains(diagnostic),
            "{command}: {}",
            result.stderr
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/archive", &Default::default())).unwrap(),
            original,
            "{command}"
        );
    }
    for key in [
        "SCHILY.realsize",
        "SUN.holesdata",
        "GNU.volume.size",
        "GNU.sparse.size",
    ] {
        let archive = [pax(b'g', &[(key, "1")]), original.clone()].concat();
        let (fs, mut shell) = setup(&archive);
        let result = shell.exec("tar -rf archive c").unwrap();
        assert_eq!(result.exit_code, 2);
        assert!(result.stderr.contains("unsupported"), "{}", result.stderr);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/archive", &Default::default())).unwrap(),
            archive
        );
    }
    for suffix in [vec![1; 512], vec![0]] {
        let archive = [original.clone(), suffix].concat();
        let (fs, mut shell) = setup(&archive);
        let result = shell.exec("tar -rf archive c").unwrap();
        assert_eq!(result.exit_code, 2);
        assert!(result.stderr.contains("trailing"), "{}", result.stderr);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/archive", &Default::default())).unwrap(),
            archive
        );
    }
    let (fs, mut shell) = setup(&original);
    let mut limits = shell.limits().clone();
    limits.max_output_bytes = original.len();
    shell.set_limits(limits);
    let error = shell.exec("tar -rf archive c").unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/archive", &Default::default())).unwrap(),
        original
    );
}
