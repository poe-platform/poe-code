use super::*;
use crate::commands::{FileCommandInput, InputSource};
use std::cell::RefCell;
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

#[test]
fn conflicting_spacing_options_reject_before_reading_or_writing() {
    for args in [
        vec!["-h", "-x"],
        vec!["-x", "-h"],
        vec!["-hx"],
        vec!["-xh"],
        vec!["--tabs", "--spaces"],
        vec!["--spaces", "--tabs"],
        vec!["--ta", "--sp"],
        vec!["--sp", "--ta"],
        vec!["-h", "--spaces"],
        vec!["--spaces", "-h"],
        vec!["-x", "--tabs"],
        vec!["--tabs", "-x"],
    ] {
        let budget = ExecutionBudget::new(ShellLimits::default(), None);
        let pulls = Arc::new(AtomicUsize::new(0));
        let observed = pulls.clone();
        let chunks = RefCell::new(move |_: &ExecutionBudget| {
            if observed.fetch_add(1, Ordering::SeqCst) == 0 {
                Some(Ok(b"a\tb\n".to_vec()))
            } else {
                None
            }
        });
        let mut writes = 0;
        let result = run(
            &args.iter().map(|arg| (*arg).to_owned()).collect::<Vec<_>>(),
            CommandInput {
                text: &mut String::new(),
                file: Some(FileCommandInput {
                    position: &RefCell::new(Default::default()),
                    unread: &RefCell::new(String::new()),
                    source: InputSource::Chunks(&chunks),
                    budget: &budget,
                }),
            },
            &BTreeMap::new(),
            &budget,
            &mut |_, _, _| {
                writes += 1;
                true
            },
        );
        assert_eq!(pulls.load(Ordering::SeqCst), 0, "{args:?}: {result:?}");
        assert_eq!(writes, 0, "{args:?}");
        assert_eq!(result.exit_code, 1, "{args:?}");
        assert_eq!(result.stdout, "", "{args:?}");
        assert_eq!(
            result.stderr, "col: mutually exclusive arguments: --tabs --spaces\n",
            "{args:?}"
        );
        assert!(budget.check_exceeded().is_ok(), "{args:?}");
        assert_eq!(budget.alloc_guard.current_bytes(), 0, "{args:?}");
    }
}

#[test]
fn single_and_repeated_spacing_options_remain_valid() {
    for (args, expected) in [
        (vec![], "a\tb\n"),
        (vec!["-h"], "a\tb\n"),
        (vec!["--tabs"], "a\tb\n"),
        (vec!["-hh"], "a\tb\n"),
        (vec!["--tabs", "--tabs", "-h"], "a\tb\n"),
        (vec!["-x"], "a       b\n"),
        (vec!["--spaces"], "a       b\n"),
        (vec!["-xx"], "a       b\n"),
        (vec!["--spaces", "--spaces", "-x"], "a       b\n"),
    ] {
        let budget = ExecutionBudget::new(ShellLimits::default(), None);
        let result = run(
            &args.iter().map(|arg| (*arg).to_owned()).collect::<Vec<_>>(),
            CommandInput {
                text: &mut "a\tb\n".to_owned(),
                file: None,
            },
            &BTreeMap::new(),
            &budget,
            &mut |fd, text, outcome| {
                assert_eq!(fd, 1);
                outcome.stdout.push_str(text);
                true
            },
        );
        assert_eq!(result.exit_code, 0, "{args:?}: {result:?}");
        assert_eq!(result.stdout, expected, "{args:?}");
        assert_eq!(result.stderr, "", "{args:?}");
    }
}

#[test]
fn unknown_short_options_include_help_without_reading_input() {
    for character in ['?', 'é', '😀', '𐐀'] {
        for argument in [
            format!("-{character}"),
            format!("-{character}z"),
            format!("-bx{character}z"),
        ] {
            let budget = ExecutionBudget::new(ShellLimits::default(), None);
            let chunks =
                RefCell::new(|_: &ExecutionBudget| panic!("invalid options must not read stdin"));
            let result = run(
                std::slice::from_ref(&argument),
                CommandInput {
                    text: &mut String::new(),
                    file: Some(FileCommandInput {
                        position: &RefCell::new(Default::default()),
                        unread: &RefCell::new(String::new()),
                        source: InputSource::Chunks(&chunks),
                        budget: &budget,
                    }),
                },
                &BTreeMap::new(),
                &budget,
                &mut |_, _, _| panic!("invalid options must return before streaming output"),
            );
            assert_eq!(result.exit_code, 1, "{argument}");
            assert_eq!(result.stdout, "", "{argument}");
            assert_eq!(
                result.stderr,
                format!(
                    "col: invalid option -- '{character}'\nTry 'col --help' for more information.\n"
                ),
                "{argument}"
            );
        }
    }
}
