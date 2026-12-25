use super::*;
use super::super::{CommandInput, capture_write};
use crate::vfs::fuse::FuseFileSystem;
use crate::vfs::real::RealFuse;
use std::os::unix::fs::{MetadataExt, symlink};
use std::path::PathBuf;

struct Tree(PathBuf);

impl Tree {
    fn new() -> Self {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../out/media-real-tests")
            .join(format!(
                "{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            ));
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for Tree {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.0).unwrap();
    }
}

fn args(values: &[&str]) -> Vec<String> {
    values.iter().map(|s| (*s).into()).collect()
}

#[test]
fn real_media_outputs_create_truncate_and_preserve_linked_inode() {
    let tree = Tree::new();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    assert!(
        !fs.getattr(fs.root(), None, &Default::default())
            .unwrap()
            .atomic_publication
    );
    let budget = crate::ExecutionBudget::default();
    write_ffmpeg_output(&fs, &budget, "/output", b"long original output").unwrap();
    let inode = std::fs::metadata(tree.0.join("output")).unwrap().ino();
    std::fs::hard_link(tree.0.join("output"), tree.0.join("hardlink")).unwrap();
    symlink("output", tree.0.join("symlink")).unwrap();
    for (path, bytes) in [
        ("/output", b"short".as_slice()),
        ("/symlink", b"x".as_slice()),
    ] {
        write_ffmpeg_output(&fs, &budget, path, bytes).unwrap();
        assert_eq!(std::fs::read(tree.0.join("output")).unwrap(), bytes);
        assert_eq!(std::fs::read(tree.0.join("hardlink")).unwrap(), bytes);
        assert_eq!(
            std::fs::metadata(tree.0.join("output")).unwrap().ino(),
            inode
        );
    }
    assert!(
        std::fs::symlink_metadata(tree.0.join("symlink"))
            .unwrap()
            .is_symlink()
    );

    let graph = cmd_graphviz(
        "dot",
        &args(&["-Tsvg", "-o", "/graph.svg"]),
        "digraph { a -> b }",
        "/",
        &fs,
        &budget,
    );
    assert_eq!(graph.exit_code, 0, "{}", graph.stderr);
    assert!(
        std::fs::read_to_string(tree.0.join("graph.svg"))
            .unwrap()
            .contains("<svg")
    );
}

#[test]
fn real_pdf_outputs_preserve_inode_and_reject_final_symlinks() {
    let tree = Tree::new();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let budget = crate::ExecutionBudget::default();
    assert!(write_regular_output(
        &fs,
        &budget,
        "/",
        "output.pdf",
        b"long original"
    ));
    let inode = std::fs::metadata(tree.0.join("output.pdf")).unwrap().ino();
    std::fs::hard_link(tree.0.join("output.pdf"), tree.0.join("hardlink.pdf")).unwrap();
    assert!(write_regular_output(
        &fs,
        &budget,
        "/",
        "output.pdf",
        b"pdf"
    ));
    assert_eq!(std::fs::read(tree.0.join("hardlink.pdf")).unwrap(), b"pdf");
    assert_eq!(
        std::fs::metadata(tree.0.join("output.pdf")).unwrap().ino(),
        inode
    );
    symlink("output.pdf", tree.0.join("symlink.pdf")).unwrap();
    assert!(!write_regular_output(
        &fs,
        &budget,
        "/",
        "symlink.pdf",
        b"rejected"
    ));
    assert!(!write_regular_output(
        &fs,
        &budget,
        "/",
        "output.pdf/",
        b"rejected"
    ));
    assert_eq!(std::fs::read(tree.0.join("output.pdf")).unwrap(), b"pdf");
}

#[test]
fn real_magick_outputs_use_ordinary_writes_without_atomic_publication() {
    let tree = Tree::new();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let budget = crate::ExecutionBudget::default();
    let result = cmd_magick(
        "magick",
        &args(&["-size", "1x1", "xc:red", "/image.png"]),
        "",
        "/",
        &fs,
        &budget,
    );
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let original = std::fs::read(tree.0.join("image.png")).unwrap();
    let inode = std::fs::metadata(tree.0.join("image.png")).unwrap().ino();
    std::fs::hard_link(tree.0.join("image.png"), tree.0.join("hardlink.png")).unwrap();
    symlink("image.png", tree.0.join("symlink.png")).unwrap();
    let result = cmd_magick(
        "magick",
        &args(&["-size", "1x1", "xc:blue", "/symlink.png"]),
        "",
        "/",
        &fs,
        &budget,
    );
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let updated = std::fs::read(tree.0.join("image.png")).unwrap();
    assert_ne!(original, updated);
    assert_eq!(std::fs::read(tree.0.join("hardlink.png")).unwrap(), updated);
    assert_eq!(
        std::fs::metadata(tree.0.join("image.png")).unwrap().ino(),
        inode
    );
    assert!(
        std::fs::symlink_metadata(tree.0.join("symlink.png"))
            .unwrap()
            .is_symlink()
    );
}

#[test]
fn real_exiftool_output_is_exclusive_and_guarded_edits_never_fall_back() {
    let tree = Tree::new();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let budget = crate::ExecutionBudget::default();
    let original = PdfDoc::new().serialize();
    std::fs::write(tree.0.join("input.pdf"), &original).unwrap();
    let result = cmd_exiftool(
        &args(&["-Title=updated", "-o", "/output.pdf", "/input.pdf"]),
        "",
        "/",
        &fs,
        &budget,
    );
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let output = std::fs::read(tree.0.join("output.pdf")).unwrap();
    assert_ne!(output, original);
    symlink("output.pdf", tree.0.join("symlink.pdf")).unwrap();
    for path in ["/output.pdf", "/symlink.pdf"] {
        let result = cmd_exiftool(
            &args(&["-Title=refused", "-o", path, "/input.pdf"]),
            "",
            "/",
            &fs,
            &budget,
        );
        assert_ne!(result.exit_code, 0);
        assert!(result.stderr.contains("EEXIST:"), "{}", result.stderr);
        assert_eq!(std::fs::read(tree.0.join("output.pdf")).unwrap(), output);
    }
    let result = cmd_exiftool(
        &args(&["-Title=refused", "/input.pdf"]),
        "",
        "/",
        &fs,
        &budget,
    );
    assert_ne!(result.exit_code, 0);
    assert!(result.stderr.contains("ENOTSUP:"), "{}", result.stderr);
    assert_eq!(std::fs::read(tree.0.join("input.pdf")).unwrap(), original);
    assert!(!tree.0.join("input.pdf_original").exists());
    assert!(publish_media_output(&fs, &budget, "/input.pdf", b"refused", false).is_err());
    assert_eq!(std::fs::read(tree.0.join("input.pdf")).unwrap(), original);
}

#[test]
fn real_media_output_budget_failure_leaves_existing_and_absent_entries_alone() {
    let tree = Tree::new();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    std::fs::write(tree.0.join("output"), b"keep").unwrap();
    for path in ["/output", "/missing"] {
        let budget = crate::ExecutionBudget::new(
            crate::ShellLimits {
                max_output_bytes: 1,
                ..Default::default()
            },
            None,
        );
        assert!(
            write_ffmpeg_output(&fs, &budget, path, b"too long")
                .unwrap_err()
                .contains("maxOutputBytes")
        );
    }
    assert_eq!(std::fs::read(tree.0.join("output")).unwrap(), b"keep");
    assert!(!tree.0.join("missing").exists());
}

#[test]
fn real_tar_retains_regular_and_followed_sources_until_open() {
    let tree = Tree::new();
    std::fs::write(tree.0.join("first"), b"first bytes").unwrap();
    symlink("first", tree.0.join("alias")).unwrap();
    std::fs::create_dir(tree.0.join("nested")).unwrap();
    std::fs::write(tree.0.join("nested/child"), b"nested bytes").unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let budget = crate::ExecutionBudget::default();
    for (flag, operand, member, expected) in [
        ("-cf", "first", "first", "first bytes"),
        ("-hcf", "alias", "alias", "first bytes"),
        ("-cf", "nested", "nested/child", "nested bytes"),
    ] {
        let created = cmd_tar(&args(&[flag, "-", operand]), "", "/", &BTreeMap::new(), &fs, &budget);
        assert_eq!(created.exit_code, 0, "{flag} {operand}: {}", created.stderr);
        let extracted = cmd_tar(&args(&["-xOf", "-", member]), &created.stdout, "/", &BTreeMap::new(), &fs, &budget);
        assert_eq!(extracted.exit_code, 0, "{}", extracted.stderr);
        assert_eq!(extracted.stdout, expected);
    }
}

#[test]
fn real_compression_retains_sources_until_open() {
    let tree = Tree::new();
    std::fs::write(tree.0.join("input"), b"source bytes\n").unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let budget = crate::ExecutionBudget::default();
    for command in ["gzip", "bzip2", "xz", "zstd"] {
        let compressed = cmd_gzip(command, &args(&["-c", "input"]), CommandInput {
            text: &mut String::new(), file: None,
        }, "/", &fs, &budget);
        assert_eq!(compressed.exit_code, 0, "{command}: {}", compressed.stderr);
        std::fs::write(tree.0.join("compressed"), crate::vfs::stream_string_to_bytes(&compressed.stdout)).unwrap();
        let extracted = cmd_gzip(command, &args(&["-dc", "compressed"]), CommandInput {
            text: &mut String::new(), file: None,
        }, "/", &fs, &budget);
        assert_eq!(extracted.exit_code, 0, "{command}: {}", extracted.stderr);
        assert_eq!(extracted.stdout, "source bytes\n");
        assert_eq!(std::fs::read(tree.0.join("input")).unwrap(), b"source bytes\n");
    }
}

#[test]
fn real_zip_retains_sources_and_archive_inputs() {
    let tree = Tree::new();
    std::fs::write(tree.0.join("input"), b"source bytes\n").unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let budget = crate::ExecutionBudget::default();
    let created = cmd_zip(&args(&["-q", "-", "input"]), CommandInput {
        text: &mut String::new(), file: None,
    }, "/", &Default::default(), &fs, &budget, false, &mut capture_write, &mut |_, _, _, _| unreachable!());
    assert_eq!(created.exit_code, 0, "{}", created.stderr);
    std::fs::write(tree.0.join("archive.zip"), crate::vfs::stream_string_to_bytes(&created.stdout)).unwrap();
    let extracted = try_run_archive_command("unzip", &args(&["-p", "archive.zip", "input"]), "", "/", &Default::default(), &fs, &budget).unwrap();
    assert_eq!(extracted.exit_code, 0, "{}", extracted.stderr);
    assert_eq!(extracted.stdout, "source bytes\n");
    let listed = cmd_zip(&args(&["-sf", "archive.zip"]), CommandInput {
        text: &mut String::new(), file: None,
    }, "/", &Default::default(), &fs, &budget, false, &mut capture_write, &mut |_, _, _, _| unreachable!());
    assert_eq!(listed.exit_code, 0, "{}", listed.stderr);
    assert!(listed.stdout.contains("input"));
    let moved = cmd_zip(&args(&["-m", "moved.zip", "input"]), CommandInput {
        text: &mut String::new(), file: None,
    }, "/", &Default::default(), &fs, &budget, false, &mut capture_write, &mut |_, _, _, _| unreachable!());
    assert_ne!(moved.exit_code, 0);
    assert!(moved.stderr.contains("ENOTSUP: file publication unavailable"), "{}", moved.stderr);
    assert_eq!(std::fs::read(tree.0.join("input")).unwrap(), b"source bytes\n");
    assert!(!tree.0.join("moved.zip").exists());
}
