#[path = "support/fresh_fuse.rs"]
mod fresh_fuse;

use fresh_fuse::FreshFs;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn fixture(bytes: &[u8]) -> FreshFs {
    let inner = MemoryVfs::new().fuse();
    run_fuse_future(write_fuse_file(&inner, b"/input", bytes, &Default::default())).unwrap();
    run_fuse_future(write_fuse_file(&inner, b"/output.svg", b"original diagram", &Default::default())).unwrap();
    let input = inner.lookup(inner.root(), b"input", &Default::default()).unwrap();
    FreshFs::new(inner, input.ino)
}

fn read(fs: &FreshFs, path: &[u8]) -> Vec<u8> {
    run_fuse_future(read_fuse_file(&fs.inner, path, &Default::default())).unwrap()
}

#[test]
fn exiftool_uses_the_admitted_receipt_with_fresh_observations() {
    for change in ["none", "guard", "publication"] {
        let document = safe_bash_rust::document::pdf::PdfDocument {
            pages: vec![safe_bash_rust::document::pdf::Page {
                width: 72., height: 72., paints: Vec::new(), links: Vec::new(),
            }],
            ..Default::default()
        };
        let original = safe_bash_rust::document::pdf::serialize_pdf(&document, &Default::default()).unwrap();
        let fs = fixture(&original);
        let mut changed = original.clone();
        changed[0] ^= 1;
        match change {
            "guard" => *fs.mutate_on_guard.lock().unwrap() = Some(changed.clone()),
            "publication" => *fs.mutate_on_publish.lock().unwrap() = Some(changed.clone()),
            _ => {}
        }
        let fs = Arc::new(fs);
        let mut shell = Shell::new(fs.clone(), ShellOptions { mode: BackendMode::NativeOnly, ..Default::default() });
        let result = shell.exec("exiftool -overwrite_original -Title=updated /input").unwrap();
        if change == "none" {
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_ne!(read(&fs, b"/input"), original);
        } else {
            assert_ne!(result.exit_code, 0);
            assert!(result.stderr.contains("EAGAIN:"), "{}", result.stderr);
            if change == "guard" { assert!(result.stderr.contains("image changed during editing"), "{}", result.stderr); }
            assert_eq!(read(&fs, b"/input"), changed);
        }
        let published = fs.published_expected.lock().unwrap();
        if change == "guard" { assert!(published.is_empty()); }
        else { assert_eq!(published.as_slice(), &[fs.admitted_handle.lock().unwrap().clone()]); }
        fs.inner.forget(fs.input, 1).unwrap();
    }
}

#[test]
fn mmdc_uses_fresh_input_receipts_and_preserves_publication_conditions() {
    let original = b"graph LR; A-->B";
    let changed = b"graph LR; C-->D";
    for change in ["none", "guard", "read", "publication"] {
        let fs = fixture(original);
        match change {
            "guard" => *fs.mutate_on_guard.lock().unwrap() = Some(changed.to_vec()),
            "read" => *fs.mutate_on_read.lock().unwrap() = Some(changed.to_vec()),
            "publication" => *fs.mutate_on_publish.lock().unwrap() = Some(changed.to_vec()),
            _ => {}
        }
        let fs = Arc::new(fs);
        let mut shell = Shell::new(fs.clone(), ShellOptions { mode: BackendMode::NativeOnly, ..Default::default() });
        let result = shell.exec("mmdc -i /input -o /output.svg").unwrap();
        if change == "none" {
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert!(String::from_utf8(read(&fs, b"/output.svg")).unwrap().contains("<svg"));
        } else {
            assert_ne!(result.exit_code, 0);
            assert!(result.stderr.contains(if change == "publication" { "EAGAIN:" } else { "ESTALE: diagram input changed before reading" }), "{}", result.stderr);
            assert_eq!(read(&fs, b"/input"), changed);
            assert_eq!(read(&fs, b"/output.svg"), b"original diagram");
        }
        let published = fs.published_bindings.lock().unwrap();
        if change == "guard" || change == "read" { assert!(published.is_empty()); }
        else {
            assert_eq!(published.len(), 1);
            let input = published[0].iter().find(|binding| binding.name == b"input").unwrap();
            assert_eq!(input.expected, *fs.admitted_lookup.lock().unwrap());
        }
        fs.inner.forget(fs.input, 1).unwrap();
    }
}

#[test]
fn mmdc_reads_the_selected_handle_image_without_replacing_the_namespace_receipt() {
    for (selected, label) in [(b"graph LR; A[Private]-->B".as_slice(), "Private"), (b"graph LR; X".as_slice(), ">X<")] {
        let original = b"graph LR; A-->B";
        let mut fs = fixture(original);
        run_fuse_future(write_fuse_file(&fs.inner, b"/selected", selected, &Default::default())).unwrap();
        let image = fs.inner.lookup(fs.inner.root(), b"selected", &Default::default()).unwrap();
        fs.selected = Some(image.ino);
        let fs = Arc::new(fs);
        let mut shell = Shell::new(fs.clone(), ShellOptions { mode: BackendMode::NativeOnly, ..Default::default() });
        let result = shell.exec("mmdc -i /input -o /output.svg").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(String::from_utf8(read(&fs, b"/output.svg")).unwrap().contains(label));
        assert_eq!(read(&fs, b"/input"), original);
        let bindings = fs.published_bindings.lock().unwrap();
        assert_eq!(bindings[0].iter().find(|entry| entry.name == b"input").unwrap().expected, *fs.admitted_lookup.lock().unwrap());
        fs.inner.forget(image.ino, 1).unwrap();
        fs.inner.forget(fs.input, 1).unwrap();
    }
}

#[test]
fn mmdc_stdout_still_accepts_receiptless_input() {
    let mut fs = fixture(b"graph LR; A-->B");
    fs.receiptless = true;
    let fs = Arc::new(fs);
    let mut shell = Shell::new(fs.clone(), ShellOptions { mode: BackendMode::NativeOnly, ..Default::default() });
    let result = shell.exec("mmdc -i /input -o -").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(result.stdout.contains("<svg"));
    assert!(fs.published_expected.lock().unwrap().is_empty());
    fs.inner.forget(fs.input, 1).unwrap();
}
