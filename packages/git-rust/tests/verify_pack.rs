use git_rust::cli::execute_git_cli;
use git_rust::models::{GitPackIndex, encode_pack, git_object::UnwrappedObject};
use git_rust::utils::shasum_bytes;
use git_rust::{GitError, MemoryFs};

fn pair() -> (MemoryFs, Vec<u8>, Vec<u8>) {
    let fs = MemoryFs::new();
    let pack = encode_pack([Ok(UnwrappedObject {
        object_type: "blob".into(),
        object: b"hello".to_vec(),
    })])
    .unwrap();
    let index =
        GitPackIndex::from_pack::<fn(&str) -> Result<UnwrappedObject, GitError>>(&pack, None)
            .unwrap()
            .to_buffer()
            .unwrap();
    fs.write("/repo/test.idx", &index);
    fs.write("/repo/test.pack", &pack);
    (fs, index, pack)
}

fn fails(fs: &MemoryFs) {
    let result = execute_git_cli(fs, "/repo", &["verify-pack", "test.idx"]);
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(!result.stdout.contains(": ok"), "{result:?}");
    assert!(result.stderr.contains("test.idx"), "{result:?}");
}

#[test]
fn malformed_index_never_reports_success() {
    for bytes in [
        b"x".as_slice(),
        b"",
        b"\xfftOc\0\0\0\x02",
        b"\xfftOc\0\0\0\x03",
    ] {
        let fs = MemoryFs::new();
        fs.write("/repo/test.idx", bytes);
        fails(&fs);
    }
}

#[test]
fn verifies_both_files_and_accepts_the_pack_path() {
    let (fs, _, _) = pair();
    for path in ["test.idx", "test.pack"] {
        let result = execute_git_cli(&fs, "/repo", &["verify-pack", path]);
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(result.stderr.is_empty());
    }
    fs.unlink("/repo/test.pack").unwrap();
    fails(&fs);
    fs.write("/repo/test.pack", b"broken");
    fails(&fs);
}

#[test]
fn checks_pack_checksum_and_object_payload() {
    let (fs, _, pack) = pair();
    let mut corrupt = pack.clone();
    *corrupt.last_mut().unwrap() ^= 1;
    fs.write("/repo/test.pack", &corrupt);
    fails(&fs);
    // A matching outer checksum must not hide a malformed object stream.
    let mut corrupt = pack;
    corrupt[13] = 0;
    let end = corrupt.len() - 20;
    let checksum = shasum_bytes(&corrupt[..end]);
    corrupt[end..].copy_from_slice(&checksum);
    fs.write("/repo/test.pack", &corrupt);
    fails(&fs);
}

#[test]
fn checks_every_index_table_and_checksum_against_the_pack() {
    let (fs, index, _) = pair();
    // Fanout, object ID, CRC, offset, pack checksum, and index checksum.
    for offset in [8, 1032, 1052, 1056, 1060, 1080] {
        let mut corrupt = index.clone();
        corrupt[offset] ^= 1;
        // Except for the checksum case, preserve a valid index checksum.
        if offset != 1080 {
            let end = corrupt.len() - 20;
            let checksum = shasum_bytes(&corrupt[..end]);
            corrupt[end..].copy_from_slice(&checksum);
        }
        fs.write("/repo/test.idx", &corrupt);
        fails(&fs);
    }
    let mut trailing = index;
    trailing.push(0);
    fs.write("/repo/test.idx", &trailing);
    fails(&fs);
}

#[test]
fn rejects_stat_only_instead_of_claiming_verification() {
    let (fs, _, _) = pair();
    for option in ["-s", "--stat-only"] {
        let result = execute_git_cli(&fs, "/repo", &["verify-pack", option, "test.idx"]);
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stderr.contains("not supported"), "{result:?}");
        assert!(result.stdout.is_empty());
    }
}

#[test]
fn verbose_reports_the_verified_blob_instead_of_a_placeholder_commit() {
    let (fs, _, pack) = pair();
    let result = execute_git_cli(&fs, "/repo", &["verify-pack", "-v", "test.idx"]);
    assert_eq!(result.exit_code, 0, "{result:?}");
    let fields: Vec<_> = result
        .stdout
        .lines()
        .next()
        .unwrap()
        .split_whitespace()
        .collect();
    assert_eq!(
        &fields[1..],
        &["blob", "5", &(pack.len() - 32).to_string(), "12"]
    );
}

#[test]
fn refuses_oversized_entry_count_before_allocating_index_tables() {
    let (fs, mut index, _) = pair();
    index[1028..1032].copy_from_slice(&1_000_001u32.to_be_bytes());
    fs.write("/repo/test.idx", &index);
    fails(&fs);
}

#[test]
fn verifies_an_empty_pack_and_rejects_an_empty_argument_list() {
    let fs = MemoryFs::new();
    let pack = encode_pack([]).unwrap();
    let index =
        GitPackIndex::from_pack::<fn(&str) -> Result<UnwrappedObject, GitError>>(&pack, None)
            .unwrap()
            .to_buffer()
            .unwrap();
    fs.write("/repo/test.idx", &index);
    fs.write("/repo/test.pack", &pack);
    assert_eq!(
        execute_git_cli(&fs, "/repo", &["verify-pack", "test.idx"]).exit_code,
        0
    );
    assert_ne!(execute_git_cli(&fs, "/repo", &["verify-pack"]).exit_code, 0);
}
