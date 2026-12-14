use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};

const INPUT: &[u8] = include_bytes!("../../../tests/fixtures/media/article-duplicates.pdf");

fn shell(input: &[u8]) -> (Shell, Arc<MemoryVfs>) {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        input,
        &Default::default(),
    ))
    .unwrap();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs)
}

fn array(value: &Value) -> &[Value] {
    let Value::Array(items) = value else {
        panic!("expected array: {value:?}")
    };
    items
}

fn resolve<'a>(objects: &'a Value, value: &'a Value) -> &'a Value {
    if let Value::String(reference) = value {
        objects
            .get(&format!("obj:{}", String::from_utf16(reference).unwrap()))
            .unwrap()
            .get("value")
            .unwrap()
    } else {
        value
    }
}

fn report(shell: &mut Shell, file: &str) -> Value {
    let result = shell.exec(&format!("qpdf {file} --json")).unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert!(!result.used_typescript_bridge);
    json::parse(result.stdout.as_bytes(), Default::default()).unwrap()
}

#[test]
fn duplicated_pages_own_independent_article_occurrences() {
    for (selection, indices) in [
        ("1,3,1", vec![0, 2, 0]),
        ("1-3,1-3", vec![0, 1, 2, 0, 1, 2]),
        ("3-1,3-1", vec![2, 1, 0, 2, 1, 0]),
        ("3,1,3", vec![2, 0, 2]),
        ("3-1", vec![2, 1, 0]),
        ("1-3", vec![0, 1, 2]),
    ] {
        let (mut shell, fs) = shell(INPUT);
        let result = shell
            .exec(&format!("qpdf in.pdf --pages . {selection} -- out.pdf"))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert!(!result.used_typescript_bridge);
        for (index, source) in indices.iter().enumerate() {
            for (file, page, prefix) in [
                ("in.pdf", source + 1, "before"),
                ("out.pdf", index + 1, "after"),
            ] {
                let result = shell
                    .exec(&format!(
                        "pdftoppm -r 18 -png -singlefile -f {page} -l {page} {file} {prefix}"
                    ))
                    .unwrap();
                assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            }
            let before = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/before.png",
                &Default::default(),
            ))
            .unwrap();
            let after = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/after.png",
                &Default::default(),
            ))
            .unwrap();
            assert_eq!(before, after, "pixels {selection}/{index}");
        }
        let report = report(&mut shell, "out.pdf");
        let objects = &array(report.get("qpdf").unwrap())[1];
        let pages = array(report.get("pages").unwrap());
        let mut owners = BTreeMap::new();
        for (i, page) in pages.iter().enumerate() {
            let page_ref = page.get("object").unwrap();
            let page = resolve(objects, page_ref);
            for bead_ref in array(resolve(objects, page.get("/B").unwrap())) {
                let Value::String(id) = bead_ref else {
                    panic!("bead reference")
                };
                assert!(
                    owners.insert(id.clone(), i).is_none(),
                    "shared bead: {selection}"
                );
                assert_eq!(
                    resolve(objects, bead_ref).get("/P"),
                    Some(page_ref),
                    "{selection}"
                );
            }
        }
        let catalog = resolve(
            objects,
            objects
                .get("trailer")
                .unwrap()
                .get("value")
                .unwrap()
                .get("/Root")
                .unwrap(),
        );
        let mut reached = BTreeSet::new();
        let mut occurrences: BTreeMap<String, Vec<Vec<usize>>> = BTreeMap::new();
        for thread_ref in array(resolve(objects, catalog.get("/Threads").unwrap())) {
            let thread = resolve(objects, thread_ref);
            let Value::String(title) = resolve(objects, thread.get("/I").unwrap())
                .get("/Title")
                .unwrap()
            else {
                panic!("title")
            };
            let title = String::from_utf16(title).unwrap();
            let first = thread.get("/F").unwrap();
            let mut reference = first;
            let mut selected = Vec::new();
            loop {
                let Value::String(id) = reference else {
                    panic!("bead reference")
                };
                assert!(reached.insert(id.clone()));
                if let Some(&page) = owners.get(id) {
                    selected.push(page);
                }
                let bead = resolve(objects, reference);
                let next = bead.get("/N").unwrap();
                let previous = bead.get("/V").unwrap();
                assert_eq!(resolve(objects, next).get("/V"), Some(reference));
                assert_eq!(resolve(objects, previous).get("/N"), Some(reference));
                if reference == first || bead.get("/T").is_some() {
                    assert_eq!(bead.get("/T"), Some(thread_ref));
                }
                reference = next;
                if reference == first {
                    break;
                }
            }
            occurrences.entry(title).or_default().push(selected);
        }
        assert!(owners.keys().all(|id| reached.contains(id)));
        for (title, source_pages) in [("u:Main", vec![0, 2]), ("u:Middle", vec![1])] {
            let mut expected = Vec::new();
            for occurrence in 0..indices.len() {
                let pages: Vec<_> = source_pages
                    .iter()
                    .filter_map(|source| {
                        indices
                            .iter()
                            .enumerate()
                            .filter(|(_, value)| *value == source)
                            .nth(occurrence)
                            .map(|(i, _)| i)
                    })
                    .collect();
                if pages.is_empty() {
                    break;
                }
                expected.push(pages);
            }
            let actual: Vec<_> = occurrences
                .get(title)
                .into_iter()
                .flatten()
                .filter(|pages| !pages.is_empty())
                .cloned()
                .collect();
            assert_eq!(actual, expected, "{selection}/{title}");
        }
    }
}

#[test]
fn article_selection_limits_and_cancellation_preserve_output() {
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command,
    };
    let input = INPUT;
    let (_, fs) = shell(input);
    for path in [b"/out.pdf".as_slice(), b"/out-1.pdf"] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
    }
    for split in [false, true] {
        let mut args = vec!["in.pdf", "--pages", ".", "1,3,1", "--"];
        if split {
            args.push("--split-pages");
        }
        args.push("out.pdf");
        let args = args.into_iter().map(str::to_owned).collect::<Vec<_>>();
        for (memory, output, cancelled) in [
            (1024, 1024 * 1024, false),
            (1024 * 1024, 100, false),
            (1024 * 1024, 1024 * 1024, true),
        ] {
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_memory_bytes: memory,
                    max_output_bytes: output,
                    ..Default::default()
                },
                None,
            );
            if cancelled {
                budget.cancel_token.cancel();
            }
            let result = try_run_archive_command(
                "qpdf",
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &budget,
            )
            .unwrap();
            assert_ne!(result.exit_code, 0, "{memory}/{output}/{cancelled}/{split}");
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            for path in [b"/out.pdf".as_slice(), b"/out-1.pdf"] {
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                    b"KEEP"
                );
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                input
            );
        }
    }
}
