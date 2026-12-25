use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn adjusted_hunk_counts_trigger_only_the_affected_files_mismatch_backup() {
    for counts in [[3, 3, 3], [2, 3, 3], [3, 2, 3], [3, 3, 4], [3, 3, 2]] {
        for flags in ["", "--backup-if-mismatch", "--no-backup-if-mismatch"] {
            for reverse in [false, true] {
                let fs = MemoryVfs::new();
                let original = if reverse {
                    b"head\nnew\ntail\n\0\xff".as_slice()
                } else {
                    b"head\nold\ntail\n\0\xff".as_slice()
                };
                let expected = if reverse {
                    b"head\nold\ntail\n\0\xff".as_slice()
                } else {
                    b"head\nnew\ntail\n\0\xff".as_slice()
                };
                let mut patch = String::new();
                for (name, count) in ["first", "second", "last"].into_iter().zip(counts) {
                    run_fuse_future(write_fuse_file(
                        &fs.fuse(),
                        format!("/{name}").as_bytes(),
                        original,
                        &Default::default(),
                    ))
                    .unwrap();
                    patch.push_str(&format!(
                        "diff --git {name} {name}\n--- {name}\n+++ {name}\n@@ -1,{count} +1,{count} @@\n head\n-old\n+new\n tail\n"
                    ));
                }
                let mut shell = Shell::new(
                    Arc::new(fs.fuse()),
                    ShellOptions {
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let direction = if reverse { "-R" } else { "" };
                let result = shell
                    .exec(&format!(
                        "patch {flags} {direction} <<'PATCH'\n{patch}PATCH"
                    ))
                    .unwrap();
                assert_eq!(
                    result.exit_code, 0,
                    "{counts:?} {flags} {direction}: {result:?}"
                );
                assert_eq!(result.stderr, "");
                for (name, count) in ["first", "second", "last"].into_iter().zip(counts) {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            &fs.fuse(),
                            format!("/{name}").as_bytes(),
                            &Default::default(),
                        ))
                        .unwrap(),
                        expected,
                        "{counts:?} {flags} {direction}: {name}"
                    );
                    let backup = run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        format!("/{name}.orig").as_bytes(),
                        &Default::default(),
                    ));
                    if count != 3 && flags != "--no-backup-if-mismatch" {
                        assert_eq!(backup.unwrap(), original, "{name}.orig");
                    } else {
                        assert!(backup.unwrap_err().starts_with("ENOENT:"), "{name}.orig");
                    }
                }
            }
        }
    }
}

#[test]
fn exact_hunks_at_context_boundaries_and_ignored_trailers_need_no_backup() {
    for (original, body, count, expected) in [
        ("head\nold\n", " head\n-old\n+new\n", 2, "head\nnew\n"),
        ("old\ntail\n", "-old\n+new\n tail\n", 2, "new\ntail\n"),
        (
            "head\nold\ntail\n",
            " head\n-old\n+new\n tail\n ignored trailer\n",
            3,
            "head\nnew\ntail\n",
        ),
    ] {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/target",
            original.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!(
                "patch <<'PATCH'\n--- target\n+++ target\n@@ -1,{count} +1,{count} @@\n{body}PATCH"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{body}: {result:?}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/target", &Default::default())).unwrap(),
            expected.as_bytes()
        );
        assert!(
            stat_fuse_path(&fs.fuse(), b"/target.orig", &Default::default())
                .unwrap_err()
                .starts_with("ENOENT:")
        );
    }
}
