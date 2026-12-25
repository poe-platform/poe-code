use safe_bash_command_trash::{Error, run};
use std::cell::RefCell;

#[test]
fn put_options_are_parsed_before_provider_calls() {
    for (args, expected) in [
        (vec!["--help"], Ok("Usage:")),
        (vec!["file", "-h"], Ok("Usage:")),
        (vec!["file", "--version"], Ok("trash-put (safe-bash)\n")),
        (vec!["--help", "--version"], Ok("trash-put (safe-bash)\n")),
        (vec!["--version", "--help"], Ok("Usage:")),
        (
            vec!["file", "--bad"],
            Err(Error::Usage("unrecognized option '--bad'".into())),
        ),
        (
            vec!["--help", "file", "--bad"],
            Err(Error::Usage("unrecognized option '--bad'".into())),
        ),
        (
            vec!["file", "-x"],
            Err(Error::Usage("unrecognized option '-x'".into())),
        ),
        (
            vec!["file", "--for"],
            Err(Error::Usage("unrecognized option '--for'".into())),
        ),
        (vec!["-f"], Err(Error::Usage("missing operand".into()))),
        (
            vec!["file", ""],
            Err(Error::Operation("invalid path".into())),
        ),
        (
            vec!["file", "a\0b"],
            Err(Error::Operation("invalid path".into())),
        ),
        (vec![], Err(Error::Usage("missing operand".into()))),
        (vec!["--"], Err(Error::Usage("missing operand".into()))),
        (
            vec!["file"; 10_001],
            Err(Error::Operation("too many operands".into())),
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
        assert!(calls.borrow().is_empty(), "provider called for {args:?}");
        match expected {
            Ok(prefix) => assert!(result.unwrap().starts_with(prefix)),
            Err(error) => assert_eq!(result, Err(error)),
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

#[test]
fn put_continues_after_an_operand_io_failure() {
    let calls = RefCell::new(Vec::new());
    let result = run(
        "trash-put",
        &["missing".into(), "file".into()],
        "/work",
        || unreachable!(),
        |path| {
            calls.borrow_mut().push(path.to_owned());
            if path == "/work/missing" {
                Err("ENOENT: missing file".into())
            } else {
                Ok(())
            }
        },
        |_| unreachable!(),
        |_, _| unreachable!(),
    );
    assert_eq!(result, Err(Error::Io("ENOENT: missing file".into())));
    assert_eq!(*calls.borrow(), ["/work/missing", "/work/file"]);
}

#[test]
fn force_suppresses_only_missing_files_and_keeps_later_operands() {
    for (args, expected) in [
        (vec!["--force", "missing", "file"], Ok("")),
        (vec!["missing", "-f", "file"], Ok("")),
        (
            vec!["-f", "denied", "missing", "file"],
            Err("EACCES: denied"),
        ),
        (vec!["-f", "empty", "file"], Err("")),
        (
            vec!["-f", "misleading", "file"],
            Err("EACCES: ENOENT: denied"),
        ),
        (
            vec!["missing", "denied", "file"],
            Err("ENOENT: missing file"),
        ),
    ] {
        let moved = RefCell::new(Vec::new());
        let result = run(
            "trash-put",
            &args.iter().map(|arg| (*arg).into()).collect::<Vec<_>>(),
            "/work",
            || unreachable!(),
            |path| match path {
                "/work/missing" => Err("ENOENT: missing file".into()),
                "/work/denied" => Err("EACCES: denied".into()),
                "/work/empty" => Err(String::new()),
                "/work/misleading" => Err("EACCES: ENOENT: denied".into()),
                _ => {
                    moved.borrow_mut().push(path.to_owned());
                    Ok(())
                }
            },
            |_| unreachable!(),
            |_, _| unreachable!(),
        );
        assert_eq!(
            result,
            expected
                .map(String::from)
                .map_err(|error| Error::Io(error.into())),
            "{args:?}"
        );
        assert_eq!(
            *moved.borrow(),
            if args.contains(&"file") {
                vec!["/work/file"]
            } else {
                vec![]
            }
        );
    }
}
