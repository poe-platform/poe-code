use super::*;
use crate::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn folded_comparison_reads_only_pages_needed_to_decide_order() {
    for spilled in [false, true] {
        for difference in [3, PAGE + 3, PAGE * 3] {
            let fs = MemoryVfs::new().fuse();
            let budget = ExecutionBudget::default();
            let mut a = vec![b'a'; PAGE * 3];
            let b = vec![b'A'; PAGE * 3];
            if difference < a.len() {
                a[difference] = b'b';
            }
            let mut left = Record::default();
            let mut right = Record::default();
            let inline = if spilled { 0 } else { usize::MAX };
            left.append(&a, inline, &fs, &budget, "/").unwrap();
            right.append(&b, inline, &fs, &budget, "/").unwrap();
            let order = KeyOrder {
                collator: None,
                keys: &[],
                flags: &BTreeSet::from(['f']),
                separator: None,
                fs: &fs,
                budget: &budget,
                directory: "/",
                record_limit: PAGE,
            };
            let available = budget.remaining_fs_ops();
            assert_eq!(
                order.compare(&left, &right).unwrap(),
                if difference < a.len() {
                    Ordering::Greater
                } else {
                    Ordering::Equal
                }
            );
            assert_eq!(
                available - budget.remaining_fs_ops(),
                if spilled {
                    2 * (difference / PAGE + 1).min(3)
                } else {
                    0
                },
                "spilled={spilled}, difference={difference}"
            );
        }
    }
}

#[test]
fn folded_comparison_honors_cancellation_and_scratch_read_budget() {
    for spilled in [false, true] {
        let fs = MemoryVfs::new().fuse();
        let budget = ExecutionBudget::default();
        let mut left = Record::default();
        let mut right = Record::default();
        let inline = if spilled { 0 } else { usize::MAX };
        left.append(b"a", inline, &fs, &budget, "/").unwrap();
        right.append(b"B", inline, &fs, &budget, "/").unwrap();
        let order = KeyOrder {
            collator: None,
            keys: &[],
            flags: &BTreeSet::from(['f']),
            separator: None,
            fs: &fs,
            budget: &budget,
            directory: "/",
            record_limit: PAGE,
        };
        budget.cancel_token.cancel();
        assert!(
            order
                .compare(&left, &right)
                .unwrap_err()
                .contains("cancelled")
        );
    }

    let fs = MemoryVfs::new().fuse();
    let budget = ExecutionBudget::default();
    let mut record = Record::default();
    record.append(b"abc", 0, &fs, &budget, "/").unwrap();
    let order = KeyOrder {
        collator: None,
        keys: &[],
        flags: &BTreeSet::from(['f']),
        separator: None,
        fs: &fs,
        budget: &budget,
        directory: "/",
        record_limit: PAGE,
    };
    budget.charge_fs_ops(budget.remaining_fs_ops() - 1).unwrap();
    assert!(
        order
            .compare(&record, &record)
            .unwrap_err()
            .contains("maxFileSystemOperations")
    );
}

#[test]
fn folding_only_changes_ascii_lowercase_bytes() {
    let fs = MemoryVfs::new().fuse();
    let budget = ExecutionBudget::default();
    let order = KeyOrder {
        collator: None,
        keys: &[],
        flags: &BTreeSet::from(['f']),
        separator: None,
        fs: &fs,
        budget: &budget,
        directory: "/",
        record_limit: PAGE,
    };
    for byte in 0..=u8::MAX {
        let folded = if byte.is_ascii_lowercase() {
            byte - 32
        } else {
            byte
        };
        assert_eq!(
            order
                .compare(&Record::Bytes(vec![byte]), &Record::Bytes(vec![folded]))
                .unwrap(),
            Ordering::Equal,
            "byte {byte}"
        );
        assert_eq!(
            order
                .compare(&Record::Bytes(vec![byte]), &Record::Bytes(vec![b'Z']))
                .unwrap(),
            folded.cmp(&b'Z'),
            "byte {byte}"
        );
    }
}

#[test]
fn folding_retains_locale_collation() {
    for (locale, expected) in [
        ("de_DE.UTF-8", "a\nA\nä\nz\n"),
        ("sv_SE.UTF-8", "a\nA\nz\nä\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "printf 'z\\nä\\na\\nA\\n' | LC_ALL={locale} sort -f"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{locale}: {result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, expected, "{locale}");
    }
}

#[test]
fn folding_selects_bounded_keys_from_spilled_records() {
    let fs = MemoryVfs::new().fuse();
    let budget = ExecutionBudget::default();
    let mut left = Record::default();
    let mut right = Record::default();
    left.append(b"first:xAb:tail", 0, &fs, &budget, "/")
        .unwrap();
    right
        .append(b"last:xAA:TAIL", 0, &fs, &budget, "/")
        .unwrap();
    let order = KeyOrder {
        collator: None,
        keys: &[super::super::parse_sort_key("2.2,2.3f").unwrap()],
        flags: &BTreeSet::new(),
        separator: Some(b':'),
        fs: &fs,
        budget: &budget,
        directory: "/",
        record_limit: PAGE,
    };
    assert_eq!(order.compare(&left, &right).unwrap(), Ordering::Greater);
}

#[test]
fn folding_preserves_sort_modes_and_original_byte_ties() {
    for (flags, input, expected) in [
        ("-f", "b\\na\\nA\\nB\\n", "A\na\nB\nb\n"),
        ("-fr", "b\\na\\nA\\nB\\n", "b\nB\na\nA\n"),
        ("-fs", "b\\na\\nA\\nB\\n", "a\nA\nb\nB\n"),
        ("-fu", "b\\na\\nA\\nB\\n", "a\nb\n"),
        ("-f", "ab\\nA\\n\\na\\n", "\nA\na\nab\n"),
        ("-fb", "  b\\n a\\n", " a\n  b\n"),
        ("-f -k2,2", "x b\\ny A\\nz a\\n", "y A\nz a\nx b\n"),
        ("-f -k2,2r", "x b\\ny A\\nz a\\n", "x b\nz a\ny A\n"),
        ("-k1,1f -k2,2nr", "a 1\\nA 2\\nb 3\\n", "A 2\na 1\nb 3\n"),
        ("-t : -k2.2,2.3f", "z:xAb!\\na:xAA?\\n", "a:xAA?\nz:xAb!\n"),
        ("-f", "é\\nZ\\nÄ\\na\\n", "a\nZ\nÄ\né\n"),
        ("-fz", "b\\0a\\0A\\0", "A\0a\0b\0"),
        ("-fd", "a-b\\naA\\n", "aA\na-b\n"),
        ("-fi", "a\\001b\\naA\\n", "aA\na\x01b\n"),
        ("-fn", "10\\n2\\n", "2\n10\n"),
        ("-fg", "1e2\\n2\\n", "2\n1e2\n"),
        ("-fh", "1G\\n2K\\n", "2K\n1G\n"),
        ("-fV", "v10\\nV2\\n", "V2\nv10\n"),
        ("-fM", "Mar\\njan\\n", "jan\nMar\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        let result = shell
            .exec(&format!("printf '{input}' | sort {flags}"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{flags}: {result:?}");
        assert_eq!(result.stderr, "", "{flags}");
        assert_eq!(result.stdout, expected, "{flags}");
        assert!(!result.used_typescript_bridge);
    }
}
