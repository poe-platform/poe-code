use git_rust::{CliResult, MemoryFs, execute_git_cli};

fn ok(fs: &MemoryFs, args: &[&str]) -> CliResult {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    result
}

fn entries(bytes: &[u8]) -> Vec<(String, Vec<u8>)> {
    let mut entries = Vec::new();
    let mut long_name = None;
    let mut offset = 0;
    while offset + 512 <= bytes.len() && bytes[offset] != 0 {
        let header = &bytes[offset..offset + 512];
        let size = usize::from_str_radix(
            std::str::from_utf8(&header[124..136])
                .unwrap()
                .trim_matches(['\0', ' ']),
            8,
        )
        .unwrap();
        let data = &bytes[offset + 512..offset + 512 + size];
        if header[156] == b'L' {
            assert!(long_name.is_none());
            assert_eq!(data.last(), Some(&0));
            long_name = Some(
                std::str::from_utf8(&data[..data.len() - 1])
                    .unwrap()
                    .to_string(),
            );
        } else if header[156] != b'g' {
            assert!(matches!(header[156], b'0' | b'5'));
            let name = long_name.take().unwrap_or_else(|| {
                std::str::from_utf8(&header[..100])
                    .unwrap()
                    .trim_end_matches('\0')
                    .to_string()
            });
            if header[156] == b'0' {
                entries.push((name, data.to_vec()));
            }
        }
        offset += 512 + size.div_ceil(512) * 512;
    }
    assert!(long_name.is_none());
    assert_eq!(&bytes[offset..], &[0; 1024]);
    entries
}

#[test]
fn archive_keeps_invoice_names_with_identical_first_hundred_bytes() {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    let shared = format!("order-{}", "A".repeat(94));
    let east = format!("{shared}-east.txt");
    let west = format!("{shared}-west.txt");
    fs.write_str(&format!("/repo/{east}"), "paid\n");
    fs.write_str(&format!("/repo/{west}"), "pending\n");
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "release"]);
    ok(&fs, &["archive", "-o", "release.tar", "HEAD"]);
    assert_eq!(
        entries(&fs.read("/repo/release.tar").unwrap()),
        vec![(east, b"paid\n".to_vec()), (west, b"pending\n".to_vec()),]
    );
}

#[test]
fn archive_preserves_long_paths_and_distinct_payloads() {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    let shared = format!("order-{}", "A".repeat(94));
    let mut files = vec![
        (format!("{shared}-east.txt"), b"paid\n".to_vec()),
        (format!("{shared}-west.txt"), b"pending\n".to_vec()),
        ("short.txt".into(), b"short\n".to_vec()),
        ("b".repeat(100), b"boundary\n".to_vec()),
        ("c".repeat(101), b"over boundary\n".to_vec()),
        (
            format!("{}invoice.txt", "nested/".repeat(80)),
            b"deep\n".to_vec(),
        ),
        (format!("{}é.txt", "d".repeat(99)), b"unicode\n".to_vec()),
    ];
    files.sort();
    for (name, data) in &files {
        fs.write(&format!("/repo/{name}"), data);
    }
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "release"]);
    for prefix in [
        String::new(),
        "release/".into(),
        format!("{}/", "prefix".repeat(30)),
    ] {
        let prefix_arg = format!("--prefix={prefix}");
        ok(&fs, &["archive", &prefix_arg, "-o", "release.tar", "HEAD"]);
        let bytes = fs.read("/repo/release.tar").unwrap();
        let expected = files
            .iter()
            .map(|(name, data)| (format!("{prefix}{name}"), data.clone()))
            .collect::<Vec<_>>();
        assert_eq!(entries(&bytes), expected);
        let stdout = ok(&fs, &["archive", &prefix_arg, "HEAD"]);
        assert_eq!(
            stdout
                .stdout_bytes
                .unwrap_or_else(|| stdout.stdout.into_bytes()),
            bytes
        );
    }
}
