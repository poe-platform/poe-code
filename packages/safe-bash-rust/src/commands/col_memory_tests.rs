use super::*;

fn execute(input: &str, args: &[&str], budget: &ExecutionBudget) -> BuiltinOutcome {
    run(
        &args.iter().map(|arg| (*arg).to_owned()).collect::<Vec<_>>(),
        CommandInput {
            text: &mut input.to_owned(),
            file: None,
        },
        &BTreeMap::new(),
        budget,
        &mut |fd, text, outcome| {
            if fd == 1 {
                outcome.stdout.push_str(text);
            } else {
                outcome.stderr.push_str(text);
            }
            true
        },
    )
}

#[test]
fn admits_short_rows_columns_and_overstrikes_against_shared_memory() {
    for (input, args, expected) in [
        ("a\n".to_owned(), vec!["-bx"], "a\n".to_owned()),
        (
            format!("{}\n", "a".repeat(1024)),
            vec!["-bx"],
            format!("{}\n", "a".repeat(1024)),
        ),
        (
            format!("{}z\n", "a\u{8}".repeat(1024)),
            vec!["-x"],
            format!("{}z\n", "a\u{8}".repeat(1024)),
        ),
    ] {
        for (maximum, held, succeeds) in [
            (0, 0, false),
            (input.len(), 0, false),
            (input.len() * 4 + 1024, 0, false),
            (4 * 1024 * 1024, 17, true),
            (4 * 1024 * 1024, 4 * 1024 * 1024, false),
        ] {
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_memory_bytes: maximum,
                    ..Default::default()
                },
                None,
            );
            budget.alloc_guard.try_reserve(held).unwrap();
            let result = execute(&input, &args, &budget);
            assert_eq!(
                result.exit_code == 0,
                succeeds,
                "max={maximum}, held={held}: {result:?}"
            );
            if succeeds {
                assert_eq!(result.stdout, expected);
                assert_eq!(result.stderr, "");
            } else {
                assert!(result.stdout.is_empty());
                assert!(result.stderr.contains("maxMemoryBytes"), "{result:?}");
                assert!(
                    budget
                        .check_exceeded()
                        .unwrap_err()
                        .contains("maxMemoryBytes")
                );
            }
            assert_eq!(budget.alloc_guard.current_bytes(), held);
        }
    }
}

fn buffer(budget: &ExecutionBudget) -> LineBuffer<'_> {
    LineBuffer {
        rows: BTreeMap::new(),
        memory: WorkingMemory { budget, bytes: 0 },
        retained: 0,
        first_line: 0,
        output_line: None,
        output_alternate: false,
        fine: false,
        tabs: true,
        no_backspaces: false,
    }
}

#[test]
fn denies_map_and_vector_growth_before_allocating() {
    let row_bytes = tree_entry_bytes::<i64, Row<'_>>();
    let column_bytes = tree_entry_bytes::<usize, Vec<(char, i64, bool)>>();
    let cell_bytes = size_of::<(char, i64, bool)>();
    for (maximum, rows, columns) in [
        (0, 0, 0),
        (row_bytes, 1, 0),
        (row_bytes + column_bytes, 1, 1),
    ] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: maximum,
                ..Default::default()
            },
            None,
        );
        let mut buffer = buffer(&budget);
        assert!(buffer.cells(0, 0).is_err());
        assert_eq!(buffer.rows.len(), rows);
        assert_eq!(
            buffer
                .rows
                .values()
                .map(|row| row.columns.len())
                .sum::<usize>(),
            columns
        );
        assert!(
            buffer
                .rows
                .values()
                .flat_map(|row| row.columns.values())
                .all(|cells| cells.capacity() == 0)
        );
        assert_eq!(budget.alloc_guard.current_bytes(), maximum);
        drop(buffer);
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
    // Enough for the final two-cell vector, but not the overlapping old cell.
    let budget = ExecutionBudget::new(
        ShellLimits {
            max_memory_bytes: row_bytes + column_bytes + 2 * cell_bytes,
            ..Default::default()
        },
        None,
    );
    let mut buffer = buffer(&budget);
    buffer.cells(0, 0).unwrap().push(('a', 1, false));
    let before = budget.alloc_guard.current_bytes();
    assert!(buffer.cells(0, 0).is_err());
    assert_eq!(buffer.rows[&0].columns[&0].capacity(), 1);
    assert_eq!(buffer.rows[&0].columns[&0], [('a', 1, false)]);
    assert_eq!(budget.alloc_guard.current_bytes(), before);
    drop(buffer);
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
}

#[test]
fn pending_growth_charges_overlapping_buffers() {
    let budget = ExecutionBudget::new(
        ShellLimits {
            max_memory_bytes: 5,
            ..Default::default()
        },
        None,
    );
    let mut memory = WorkingMemory {
        budget: &budget,
        bytes: 0,
    };
    let mut pending = Vec::<u8>::new();
    memory.grow(&mut pending, 2).unwrap();
    pending.extend_from_slice(&[0xe7, 0x95]);
    assert_eq!(budget.alloc_guard.current_bytes(), 2);
    assert!(memory.grow(&mut pending, 3).is_err());
    assert_eq!(pending.capacity(), 2);
    assert_eq!(pending, [0xe7, 0x95]);
    assert_eq!(budget.alloc_guard.current_bytes(), 2);
    drop(pending);
    drop(memory);
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
}

#[test]
fn flush_releases_rows_after_writing_and_cleans_up_on_output_failure() {
    for fail in [false, true] {
        let budget = ExecutionBudget::new(ShellLimits::default(), None);
        budget.alloc_guard.try_reserve(17).unwrap();
        let mut charges = Vec::new();
        let result = run(
            &[],
            CommandInput {
                text: &mut "a\nb\nc\n".to_owned(),
                file: None,
            },
            &BTreeMap::new(),
            &budget,
            &mut |_, text, outcome| {
                if text == "a" || text == "b" || text == "c" {
                    charges.push(budget.alloc_guard.current_bytes());
                    if fail {
                        outcome.exit_code = 1;
                        outcome.stderr.push_str("write failure");
                        return false;
                    }
                }
                true
            },
        );
        assert_eq!(result.exit_code, i32::from(fail));
        assert_eq!(budget.alloc_guard.current_bytes(), 17);
        if fail {
            assert_eq!(charges.len(), 1);
            assert_eq!(result.stderr, "write failure");
        } else {
            assert_eq!(charges.len(), 3);
            assert!(charges.windows(2).all(|pair| pair[0] > pair[1]));
        }
    }
}

#[test]
fn streaming_locales_and_input_failures_release_all_admissions() {
    use super::super::{FileCommandInput, InputSource};
    use std::cell::RefCell;
    for (locale, expected, fail) in [
        ("C.UTF-8", "aé\n", false),
        ("C.UTF-8", "", true),
        ("C", "a\\xc3\\xa9\n", false),
        ("C", "", true),
    ] {
        let budget = ExecutionBudget::new(ShellLimits::default(), None);
        budget.alloc_guard.try_reserve(17).unwrap();
        let mut chunks = vec![
            Ok(vec![b'a', 0xc3]),
            Ok(vec![0xa9, b'\n']),
            if fail {
                Err("read failure".to_owned())
            } else {
                Ok(vec![])
            },
        ]
        .into_iter();
        let source = RefCell::new(move |budget: &ExecutionBudget| {
            let chunk = chunks.next();
            if chunk.as_ref().is_some_and(|chunk| {
                chunk
                    .as_ref()
                    .is_ok_and(|chunk| chunk.first() == Some(&0xa9))
            }) {
                assert!(budget.alloc_guard.current_bytes() > 17 + 2);
            }
            chunk
        });
        let position = RefCell::default();
        let unread = RefCell::default();
        let result = run(
            &[],
            CommandInput {
                text: &mut String::new(),
                file: Some(FileCommandInput {
                    position: &position,
                    unread: &unread,
                    source: InputSource::Chunks(&source),
                    budget: &budget,
                }),
            },
            &BTreeMap::from([("LC_ALL".into(), locale.into())]),
            &budget,
            &mut |_, text, outcome| {
                outcome.stdout.push_str(text);
                true
            },
        );
        assert_eq!(result.exit_code, i32::from(fail), "{result:?}");
        assert_eq!(result.stdout, expected);
        assert_eq!(result.stderr, if fail { "col: read failure\n" } else { "" });
        assert_eq!(budget.alloc_guard.current_bytes(), 17);
    }
}

#[test]
fn streaming_rows_and_replaced_overstrikes_reuse_memory() {
    for (input, args, expected) in [
        ("a\n".repeat(2048), vec!["-l1"], "a\n".repeat(2048)),
        (
            format!("{}z\n", "a\u{8}".repeat(8192)),
            vec!["-bx"],
            "z\n".to_owned(),
        ),
    ] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: 32 * 1024,
                ..Default::default()
            },
            None,
        );
        let result = execute(&input, &args, &budget);
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected);
        assert_eq!(result.stderr, "");
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
