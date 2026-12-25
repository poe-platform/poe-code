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

fn shell(patch: &str, existing_outputs: bool) -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    let mut files = vec![("/a", "head\nold\ntail\n"), ("/change", patch)];
    if existing_outputs {
        files.extend([
            ("/a.orig", "previous backup\n"),
            ("/a.rej", "previous rejects\n"),
        ]);
    }
    for (path, contents) in files {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            contents.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
    }
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs)
}

#[test]
fn malformed_first_hunks_preserve_target_rejects_and_backups() {
    for (old_count, new_count, body) in [
        (3, 3, " head\n-old\n"),
        (3, 3, " head\n+new\n"),
        (4, 3, " head\n-old\n+new\n tail\n"),
        (3, 4, " head\n-old\n+new\n tail\n"),
        (9, 3, " head\n-old\n+new\n tail\n"),
        (3, 9, " head\n-old\n+new\n tail\n"),
        (2, 3, " head\n-old\n+new\n tail\n"),
        (3, 2, " head\n-old\n+new\n tail\n"),
        (4, 4, " head\n-old\n+new\n tail\n@@ -3 +3 @@\n-tail\n+end\n"),
        (
            4,
            4,
            " head\n-old\n+new\n tail\n\\ No newline at end of file\n",
        ),
    ] {
        let patch = format!("--- a\n+++ a\n@@ -1,{old_count} +1,{new_count} @@\n{body}");
        for options in ["", "-b", "--atomic -b", "-R -b"] {
            for existing_outputs in [false, true] {
                let (mut shell, fs) = shell(&patch, existing_outputs);
                let before = fs.export_entries().unwrap();
                let result = shell
                    .exec(&format!("patch --batch -s {options} < change"))
                    .unwrap();
                let context =
                    format!("{patch:?}, {options}, existing={existing_outputs}: {result:?}");
                assert_eq!(result.exit_code, 2, "{context}");
                assert!(!result.used_typescript_bridge, "{context}");
                assert!(result.stderr.contains("hunk"), "{context}");
                assert_eq!(fs.export_entries().unwrap(), before, "{context}");
            }
        }
    }
}

#[test]
fn complete_hunks_and_equally_missing_eof_context_still_apply() {
    for (old_count, new_count, body, expected) in [
        (3, 3, " head\n-old\n+new\n tail\n", "head\nnew\ntail\n"),
        (4, 4, " head\n-old\n+new\n tail\n", "head\nnew\ntail\n"),
        (3, 2, " head\n-old\n tail\n", "head\ntail\n"),
        (4, 3, " head\n-old\n tail\n", "head\ntail\n"),
        (3, 4, " head\n+new\n old\n tail\n", "head\nnew\nold\ntail\n"),
    ] {
        let patch = format!("--- a\n+++ a\n@@ -1,{old_count} +1,{new_count} @@\n{body}");
        let (mut shell, fs) = shell(&patch, false);
        let result = shell.exec("patch --batch -s < change").unwrap();
        assert_eq!(result.exit_code, 0, "{patch:?}: {result:?}");
        assert!(!result.used_typescript_bridge, "{result:?}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/a", &Default::default())).unwrap(),
            expected.as_bytes(),
            "{patch:?}"
        );
    }
}
