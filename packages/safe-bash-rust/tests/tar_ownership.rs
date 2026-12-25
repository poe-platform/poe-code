use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> (MemoryVfs, Shell) {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("printf data > f").unwrap().exit_code, 0);
    (fs, shell)
}

fn octal(bytes: &[u8]) -> u32 {
    u32::from_str_radix(
        std::str::from_utf8(bytes)
            .unwrap()
            .trim_matches(['\0', ' ']),
        8,
    )
    .unwrap()
}

fn metadata(fs: &MemoryVfs) -> (Vec<u8>, String) {
    let archive =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/a.tar", &Default::default())).unwrap();
    let mut offset = 0;
    let mut pax = String::new();
    loop {
        let header = &archive[offset..offset + 512];
        let checksum: u32 = header
            .iter()
            .enumerate()
            .map(|(i, &byte)| {
                if (148..156).contains(&i) {
                    32
                } else {
                    u32::from(byte)
                }
            })
            .sum();
        assert_eq!(octal(&header[148..156]), checksum);
        if header[156] != b'x' {
            return (header.to_vec(), pax);
        }
        let size = octal(&header[124..136]) as usize;
        pax.push_str(std::str::from_utf8(&archive[offset + 512..offset + 512 + size]).unwrap());
        offset += 512 + size.next_multiple_of(512);
    }
}

#[test]
fn explicit_owner_and_group_preserve_recorded_names_and_ids() {
    // GNU tar 1.35 recorded metadata for --mtime=@1 --owner=named:123
    // and independently --group=named:456: requested name and ID, other ID 0.
    // --numeric-owner clears both names; V7 has no name fields.
    for format in ["pax", "posix", "ustar", "gnu", "v7"] {
        for (options, uid, gid, uname, gname) in [
            ("--owner=named:123", 123, 0, "named", ""),
            ("--group named:456", 0, 456, "", "named"),
            (
                "--owner named:123 --group=named:456",
                123,
                456,
                "named",
                "named",
            ),
            (
                "--owner=named:123 --group=named:456 --numeric-owner",
                123,
                456,
                "",
                "",
            ),
        ] {
            let (fs, mut shell) = shell();
            let result = shell
                .exec(&format!(
                    "tar -cf a.tar -b1 --format={format} --mtime=@1 {options} f"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{format} {options}: {}", result.stderr);
            assert!(!result.used_typescript_bridge);
            let (header, _) = metadata(&fs);
            assert_eq!(octal(&header[108..116]), uid);
            assert_eq!(octal(&header[116..124]), gid);
            for (offset, name) in [(265, uname), (297, gname)] {
                let expected = if format == "v7" { "" } else { name };
                assert_eq!(
                    std::str::from_utf8(&header[offset..offset + 32])
                        .unwrap()
                        .trim_end_matches('\0'),
                    expected
                );
            }
            let read = shell.exec("tar -xOf a.tar f").unwrap();
            assert_eq!(read.exit_code, 0, "{}", read.stderr);
            assert_eq!(read.stdout, "data");
            assert!(!read.used_typescript_bridge);
        }
    }
}

#[test]
fn numeric_only_owner_and_group_controls_clear_previous_names() {
    for options in [
        "--owner=123 --group=456",
        "--owner 123 --group 456",
        "--owner=named:1 --group=named:2 --owner=123 --group=456",
        "--owner=:123 --group=:456",
    ] {
        let (fs, mut shell) = shell();
        let result = shell
            .exec(&format!("tar -cf a.tar --mtime=@1 {options} f"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let (header, _) = metadata(&fs);
        assert_eq!(octal(&header[108..116]), 123);
        assert_eq!(octal(&header[116..124]), 456);
        assert!(header[265..329].iter().all(|&byte| byte == 0));
    }
}

#[test]
fn pax_preserves_extended_ownership_metadata() {
    let name = "n".repeat(33);
    for (option, name_key, id_key, offset, name, record) in [
        (
            "owner",
            "uname",
            "uid",
            265,
            name.as_str(),
            format!("43 uname={name}\n"),
        ),
        (
            "group",
            "gname",
            "gid",
            297,
            "café",
            "15 gname=café\n".into(),
        ),
    ] {
        let (fs, mut shell) = shell();
        let result = shell
            .exec(&format!(
                "tar -cf a.tar -b1 --format=pax --mtime=@1 --{option}={name}:4294967295 f"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let (header, pax) = metadata(&fs);
        assert!(pax.contains(&record), "{name_key}: {pax}");
        assert!(pax.contains(&format!("18 {id_key}=4294967295\n")), "{pax}");
        assert!(header[offset..offset + 32].iter().all(|&byte| byte == 0));
    }
}

#[test]
fn fixed_ownership_fields_count_bytes_and_reject_unrepresentable_names() {
    for format in ["ustar", "gnu"] {
        for name in [
            "n".repeat(32),
            "é".repeat(16),
            "n".repeat(33),
            "é".repeat(17),
        ] {
            let (fs, mut shell) = shell();
            assert_eq!(shell.exec("printf sentinel > a.tar").unwrap().exit_code, 0);
            let result = shell.exec(&format!(
                "tar -cf a.tar --format={format} --mtime=@1 --owner={name}:123 --group={name}:456 f"
            )).unwrap();
            assert!(!result.used_typescript_bridge);
            if name.len() > 32 {
                assert_eq!(result.exit_code, 2, "{}", result.stderr);
                assert!(
                    result.stderr.contains("requires PAX format"),
                    "{}",
                    result.stderr
                );
                let archive =
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/a.tar", &Default::default()))
                        .unwrap();
                assert_eq!(archive, b"sentinel");
            } else {
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                let (header, _) = metadata(&fs);
                assert_eq!(&header[265..297], name.as_bytes());
                assert_eq!(&header[297..329], name.as_bytes());
            }
        }
    }
}

#[test]
fn unknown_bare_accounts_and_malformed_ids_fail_without_replacing_archives() {
    for option in ["owner", "group"] {
        for value in [
            "",
            "unknown_account",
            "named:",
            "named:abc",
            "named:-1",
            "named:+1",
            "named:4294967296",
            "a:b:123",
        ] {
            let (fs, mut shell) = shell();
            assert_eq!(shell.exec("printf sentinel > a.tar").unwrap().exit_code, 0);
            let result = shell
                .exec(&format!("tar -cf a.tar --{option}={value} f"))
                .unwrap();
            assert_eq!(result.exit_code, 2, "{option}={value}");
            assert!(!result.used_typescript_bridge);
            assert!(result.stderr.contains(option), "{}", result.stderr);
            let archive =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/a.tar", &Default::default()))
                    .unwrap();
            assert_eq!(archive, b"sentinel");
        }
    }
}
