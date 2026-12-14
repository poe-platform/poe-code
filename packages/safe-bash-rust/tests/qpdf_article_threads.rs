use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, ShellLimits};
use std::collections::BTreeMap;

const INPUT: &[u8] = include_bytes!("../../pdf-ast/src/edit/fixtures/article-threads.pdf");

fn run(
    fs: &MemoryVfs,
    command: &str,
    budget: &ExecutionBudget,
) -> safe_bash_rust::shell::builtins::BuiltinOutcome {
    let mut words = command.split_whitespace();
    try_run_archive_command(
        words.next().unwrap(),
        &words.map(String::from).collect::<Vec<_>>(),
        "",
        "/",
        &BTreeMap::new(),
        &fs.fuse(),
        budget,
    )
    .unwrap()
}
fn array(value: &Value) -> &[Value] {
    let Value::Array(items) = value else {
        panic!("expected array: {value:?}")
    };
    items
}
fn text(value: &Value) -> String {
    let Value::String(value) = value else {
        panic!("expected string: {value:?}")
    };
    String::from_utf16(value).unwrap()
}
fn resolve<'a>(objects: &'a Value, value: &'a Value) -> &'a Value {
    if let Value::String(_) = value {
        objects
            .get(&format!("obj:{}", text(value)))
            .unwrap()
            .get("value")
            .unwrap()
    } else {
        value
    }
}
fn validate(fs: &MemoryVfs, selected: &[usize]) {
    let budget = ExecutionBudget::default();
    let result = run(fs, "qpdf out.pdf --check", &budget);
    assert_eq!(
        result.exit_code,
        if selected.is_empty() { 2 } else { 0 },
        "{}",
        result.stderr
    );
    let result = run(fs, "qpdf out.pdf --json", &budget);
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let report = json::parse(result.stdout.as_bytes(), Default::default()).unwrap();
    let objects = &array(report.get("qpdf").unwrap())[1];
    let pages = array(report.get("pages").unwrap());
    assert_eq!(pages.len(), selected.len());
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
    let threads = catalog
        .get("/Threads")
        .map(|value| array(resolve(objects, value)))
        .unwrap_or_default();
    let expected: Vec<_> = [("Main", vec![1, 3]), ("Middle", vec![2])]
        .into_iter()
        .map(|(title, order)| {
            (
                title,
                order
                    .into_iter()
                    .filter(|page| selected.contains(page))
                    .collect::<Vec<_>>(),
            )
        })
        .filter(|(_, order)| !order.is_empty())
        .collect();
    assert_eq!(
        threads.len(),
        expected.len(),
        "empty threads must be removed"
    );
    let mut owners = BTreeMap::new();
    for (thread_ref, (title, order)) in threads.iter().zip(expected) {
        let thread = resolve(objects, thread_ref);
        assert_eq!(
            text(
                resolve(objects, thread.get("/I").unwrap())
                    .get("/Title")
                    .unwrap()
            ),
            format!("u:{title}")
        );
        let first = thread.get("/F").unwrap();
        let mut current = first;
        let mut beads = Vec::new();
        for page in order {
            let bead = resolve(objects, current);
            let at = selected.iter().position(|&item| item == page).unwrap();
            assert!(owners.insert(text(current), at).is_none());
            assert_eq!(bead.get("/P"), pages[at].get("object"));
            if beads.is_empty() || bead.get("/T").is_some() {
                assert_eq!(bead.get("/T"), Some(thread_ref));
            }
            assert_eq!(
                bead.get("/R"),
                Some(&json::parse(b"[10,40,155,75]", Default::default()).unwrap())
            );
            beads.push(current);
            current = bead.get("/N").unwrap();
        }
        assert_eq!(current, first);
        for (at, bead) in beads.iter().enumerate() {
            assert_eq!(
                resolve(objects, bead).get("/V"),
                Some(beads[(at + beads.len() - 1) % beads.len()])
            );
        }
    }
    for (at, page) in pages.iter().enumerate() {
        let dict = resolve(objects, page.get("object").unwrap());
        let beads = array(resolve(objects, dict.get("/B").unwrap()));
        assert_eq!(
            beads.iter().map(text).collect::<Vec<_>>(),
            owners
                .iter()
                .filter(|(_, owner)| **owner == at)
                .map(|(id, _)| id.clone())
                .collect::<Vec<_>>()
        );
        assert_eq!(
            dict.get("/MediaBox"),
            Some(&json::parse(b"[0,0,160,100]", Default::default()).unwrap())
        );
        let id = text(&array(page.get("contents").unwrap())[0]);
        let content = run(
            fs,
            &format!(
                "qpdf out.pdf --show-object={} --filtered-stream-data",
                id.split_whitespace().next().unwrap()
            ),
            &budget,
        );
        assert_eq!(content.exit_code, 0, "{}", content.stderr);
        assert_eq!(
            content.stdout,
            format!(
                "BT /F1 16 Tf 20 50 Td (ARTICLE PAGE {}) Tj ET",
                selected[at]
            )
        );
    }
}

#[test]
fn selection_prunes_articles_and_preserves_reading_order() {
    for (selection, pages) in [
        ("", vec![1, 2, 3]),
        ("1,2,3", vec![1, 2, 3]),
        ("3,2,1", vec![3, 2, 1]),
        ("3,1", vec![3, 1]),
        ("2", vec![2]),
        ("1", vec![1]),
        ("3", vec![3]),
        ("1-z,x1-z", vec![]),
    ] {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            INPUT,
            &Default::default(),
        ))
        .unwrap();
        let command = if selection.is_empty() {
            "qpdf in.pdf out.pdf".to_owned()
        } else {
            format!("qpdf in.pdf --pages . {selection} -- out.pdf")
        };
        let budget = ExecutionBudget::default();
        let result = run(&fs, &command, &budget);
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        validate(&fs, &pages);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            INPUT
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}

#[test]
fn article_selection_preserves_seeded_destination_on_limits() {
    for (memory, input, output, success) in [
        (0, usize::MAX, usize::MAX, false),
        (2048, usize::MAX, usize::MAX, false),
        (16 << 20, INPUT.len() - 1, usize::MAX, false),
        (16 << 20, usize::MAX, 1, false),
        (16 << 20, INPUT.len(), 1 << 20, true),
    ] {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            INPUT,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.pdf",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: memory,
                max_input_bytes: input,
                max_output_bytes: output,
                ..Default::default()
            },
            None,
        );
        let result = run(&fs, "qpdf in.pdf --pages . 3 -- out.pdf", &budget);
        assert_eq!(result.exit_code == 0, success, "{}", result.stderr);
        if success {
            validate(&fs, &[3]);
        } else {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                    .unwrap(),
                b"KEEP"
            );
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            INPUT
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
