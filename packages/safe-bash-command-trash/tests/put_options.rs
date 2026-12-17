use safe_bash_command_trash::run;
use std::cell::RefCell;

#[test]
fn put_options_are_parsed_before_provider_calls() {
    for (args, expected) in [
        (vec!["--help"], Ok("Usage:")),
        (vec!["file", "-h"], Ok("Usage:")),
        (vec!["file", "--version"], Ok("trash-put (safe-bash)\n")),
        (vec!["--help", "--version"], Ok("trash-put (safe-bash)\n")),
        (vec!["--version", "--help"], Ok("Usage:")),
        (vec!["file", "--bad"], Err("unrecognized option '--bad'")),
        (
            vec!["--help", "file", "--bad"],
            Err("unrecognized option '--bad'"),
        ),
        (vec!["file", "-x"], Err("unrecognized option '-x'")),
        (vec!["file", ""], Err("invalid path")),
        (vec!["file", "a\0b"], Err("invalid path")),
        (vec![], Err("missing operand")),
        (vec!["--"], Err("missing operand")),
        (vec!["file"; 10_001], Err("too many operands")),
    ] {
        let calls = RefCell::new(Vec::new());
        let result = run(
            "trash-put",
            &args.iter().map(|arg| (*arg).into()).collect::<Vec<_>>(),
            "/work",
            || unreachable!(),
            |path| {
                calls.borrow_mut().push(path.to_owned());
                Ok(())
            },
            |_| unreachable!(),
            |_, _| unreachable!(),
        );
        assert!(calls.borrow().is_empty(), "provider called for {args:?}");
        match expected {
            Ok(prefix) => assert!(result.unwrap().starts_with(prefix)),
            Err(error) => assert_eq!(result, Err(error.into())),
        }
    }
}

#[test]
fn put_preserves_literal_paths_and_only_consumes_the_first_delimiter() {
    for (args, expected) in [
        (vec!["--", "--help"], vec!["/work/--help"]),
        (vec!["a", "--", "-x"], vec!["/work/a", "/work/-x"]),
        (vec!["--", "--"], vec!["/work/--"]),
        (
            vec!["-", "/absolute", "--", "--version", "--"],
            vec!["/work/-", "/absolute", "/work/--version", "/work/--"],
        ),
    ] {
        let calls = RefCell::new(Vec::new());
        let result = run(
            "trash-put",
            &args.iter().map(|arg| (*arg).into()).collect::<Vec<_>>(),
            "/work",
            || unreachable!(),
            |path| {
                calls.borrow_mut().push(path.to_owned());
                Ok(())
            },
            |_| unreachable!(),
            |_, _| unreachable!(),
        );
        assert_eq!(result, Ok(String::new()));
        assert_eq!(*calls.borrow(), expected);
    }
}

#[test]
fn put_delimiter_does_not_count_toward_operand_limit() {
    let mut args = vec!["file".into(); 10_000];
    args.insert(1, "--".into());
    let calls = RefCell::new(Vec::new());
    assert_eq!(
        run(
            "trash-put",
            &args,
            "/work",
            || unreachable!(),
            |path| {
                calls.borrow_mut().push(path.to_owned());
                Ok(())
            },
            |_| unreachable!(),
            |_, _| unreachable!()
        ),
        Ok(String::new())
    );
    assert_eq!(calls.borrow().len(), 10_000);
    assert!(calls.borrow().iter().all(|path| path == "/work/file"));
}
