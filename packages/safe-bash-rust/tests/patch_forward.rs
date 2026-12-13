use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell(files: &[(&str, &str)]) -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    for (path, text) in files {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            text.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
    }
    let sh = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (sh, fs)
}

const SKIPPED: &str = "Reversed (or previously applied) patch detected!  Skipping patch.\n";

#[test]
fn forward_skip_rejects_the_whole_patch_in_the_requested_orientation() {
    let patch = "--- old-name\n+++ document\n@@ -1 +1,2 @@ section\n-old\n+new\n+extra\n@@ -4 +5 @@\n-last\n+end\n";
    let reversed = "--- document\n+++ old-name\n@@ -1,2 +1 @@ section\n-new\n-extra\n+old\n@@ -5 +4 @@\n-end\n+last\n";
    for (options, document, reject) in [
        ("", "new\nextra\nmiddle\ncontext\nend\n", patch),
        // A reversed first hunk skips the entire file, even if later hunks could apply.
        ("", "new\nextra\nmiddle\ncontext\nlast\n", patch),
        ("-R", "old\nmiddle\ncontext\nlast\n", reversed),
    ] {
        let (mut sh, fs) = shell(&[("/document", document), ("/change", patch)]);
        let result = sh
            .exec(&format!("patch -N {options} document < change"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(
            result.stdout,
            format!(
                "patching file document\n{SKIPPED}2 out of 2 hunks ignored -- saving rejects to file document.rej\n"
            )
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/document",
                &Default::default()
            ))
            .unwrap(),
            document.as_bytes()
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/document.rej",
                &Default::default()
            ))
            .unwrap(),
            reject.as_bytes()
        );
    }
}

#[test]
fn forward_reapplication_saves_exact_rejects_and_preserves_sources() {
    for (old, new, tail, marker) in [
        ("beta", "GAMMA", "omega\n", ""),
        ("βήτα", "🦀", "ωμέγα\n", ""),
        ("beta", "GAMMA", "omega", "\n\\ No newline at end of file\n"),
    ] {
        let input = format!("alpha\n{old}\n{tail}");
        let output = format!("alpha\n{new}\n{tail}");
        let patch = format!(
            "--- document\n+++ document\n@@ -1,3 +1,3 @@\n alpha\n-{old}\n+{new}\n {tail}{marker}"
        );
        for (options, destination, quiet) in [
            ("", Some("document.rej"), false),
            ("-s", Some("document.rej"), true),
            ("-r rejects", Some("rejects"), false),
            ("-r -", None, false),
            ("--atomic", Some("document.rej"), false),
            ("--atomic -s -r rejects", Some("rejects"), true),
            ("--atomic -r -", None, false),
        ] {
            for existing in [false, true] {
                let mut files = vec![("/document", input.as_str()), ("/change", patch.as_str())];
                if existing {
                    files.extend([
                        ("/rejects", "previous rejects\n"),
                        ("/document.rej", "previous default\n"),
                    ]);
                }
                let (mut sh, fs) = shell(&files);
                let first = sh.exec("patch -s document < change").unwrap();
                assert_eq!(first.exit_code, 0, "{first:?}");
                let before = fs.export_entries().unwrap();
                let result = sh
                    .exec(&format!("patch -N {options} document < change"))
                    .unwrap();
                let context = format!("{options}, existing={existing}, {tail:?}: {result:?}");
                assert_eq!(result.exit_code, 1, "{context}");
                assert_eq!(result.stderr, "", "{context}");
                assert!(!result.used_typescript_bridge, "{context}");
                let mut expected_status = if quiet {
                    String::new()
                } else {
                    "patching file document\n".into()
                };
                expected_status.push_str(SKIPPED);
                expected_status.push_str("1 out of 1 hunk ignored");
                if let Some(destination) = destination {
                    expected_status.push_str(&format!(" -- saving rejects to file {destination}"));
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            &fs.fuse(),
                            format!("/{destination}").as_bytes(),
                            &Default::default()
                        ))
                        .unwrap(),
                        patch.as_bytes(),
                        "{context}"
                    );
                    // Compare the complete namespace after excluding only the chosen reject.
                    let excluded = format!("/{destination}");
                    let mut after = fs.export_entries().unwrap();
                    after.retain(|entry| entry.path != excluded);
                    let mut expected = before.clone();
                    expected.retain(|entry| entry.path != excluded);
                    assert_eq!(after, expected, "{context}");
                } else {
                    assert_eq!(fs.export_entries().unwrap(), before, "{context}");
                }
                expected_status.push('\n');
                assert_eq!(result.stdout, expected_status, "{context}");
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/document",
                        &Default::default()
                    ))
                    .unwrap(),
                    output.as_bytes()
                );
            }
        }
    }
}

#[test]
fn skipped_rejects_preserve_final_line_markers_and_can_be_reapplied() {
    for (old, new) in [("beta", "GAMMA"), ("βήτα", "🦀")] {
        for (old_ending, new_ending) in [("", ""), ("", "\n"), ("\n", ""), ("\n", "\n")] {
            let marker = "\n\\ No newline at end of file\n";
            let old_record = format!("{old}{}", if old_ending.is_empty() { marker } else { "\n" });
            let new_record = format!("{new}{}", if new_ending.is_empty() { marker } else { "\n" });
            let patch = format!(
                "--- document\n+++ document\n@@ -1,2 +1,2 @@\n alpha\n-{old_record}+{new_record}"
            );
            let input = format!("alpha\n{old}{old_ending}");
            let output = format!("alpha\n{new}{new_ending}");
            for reverse in [false, true] {
                let (input, output, old_record, new_record, options) = if reverse {
                    (&output, &input, &new_record, &old_record, "-R")
                } else {
                    (&input, &output, &old_record, &new_record, "")
                };
                let (mut sh, fs) = shell(&[("/document", input), ("/change", &patch)]);
                let first = sh
                    .exec(&format!("patch -s {options} document < change"))
                    .unwrap();
                assert_eq!(first.exit_code, 0, "{first:?}");
                let result = sh
                    .exec(&format!("patch -N {options} document < change"))
                    .unwrap();
                assert_eq!(result.exit_code, 1, "{result:?}");
                let reject = run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/document.rej",
                    &Default::default(),
                ))
                .unwrap();
                let expected = format!(
                    "--- document\n+++ document\n@@ -1,2 +1,2 @@\n alpha\n-{old_record}+{new_record}"
                );
                assert_eq!(reject, expected.as_bytes(), "{options}, {patch}");
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/document",
                        &Default::default()
                    ))
                    .unwrap(),
                    output.as_bytes()
                );
                let (mut replay, replay_fs) = shell(&[
                    ("/document", input),
                    ("/reject", std::str::from_utf8(&reject).unwrap()),
                ]);
                let applied = replay.exec("patch -s document < reject").unwrap();
                assert_eq!(applied.exit_code, 0, "{applied:?}");
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &replay_fs.fuse(),
                        b"/document",
                        &Default::default()
                    ))
                    .unwrap(),
                    output.as_bytes()
                );
            }
        }
    }
}

#[test]
fn atomic_forward_skip_is_published_only_after_successful_preflight() {
    let skipped = "--- document\n+++ document\n@@ -1 +1 @@\n-old\n+new\n";
    let change = "--- other\n+++ other\n@@ -1 +1 @@\n-before\n+after\n";
    for first in [true, false] {
        for conflict in [true, false] {
            for existing in [true, false] {
                let patch = if first {
                    format!("{skipped}{change}")
                } else {
                    format!("{change}{skipped}")
                };
                let mut files = vec![
                    ("/document", "new\n"),
                    ("/other", if conflict { "conflict\n" } else { "before\n" }),
                    ("/change", &patch),
                ];
                if existing {
                    files.push(("/rejects", "previous\n"));
                }
                let (mut sh, fs) = shell(&files);
                let before = fs.export_entries().unwrap();
                let result = sh.exec("patch --atomic -N -r rejects < change").unwrap();
                assert_eq!(result.exit_code, 1, "{result:?}");
                if conflict {
                    assert_eq!(fs.export_entries().unwrap(), before, "{result:?}");
                    assert!(!result.stdout.contains("saving rejects"), "{result:?}");
                } else {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            &fs.fuse(),
                            b"/rejects",
                            &Default::default()
                        ))
                        .unwrap(),
                        skipped.as_bytes()
                    );
                    assert_eq!(
                        run_fuse_future(read_fuse_file(&fs.fuse(), b"/other", &Default::default()))
                            .unwrap(),
                        b"after\n"
                    );
                }
            }
        }
    }
}
