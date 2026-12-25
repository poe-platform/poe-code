use safe_bash_command_trash::{Error, Output, run};
use std::cell::RefCell;

#[test]
fn verbose_put_reaches_the_provider() {
    for flag in ["-v", "--verbose", "-fv", "-vf"] {
        let calls = RefCell::new(Vec::new());
        let result = run(
            "trash-put",
            &[flag.into(), "a".into(), "--".into(), "-dash".into()],
            "/work",
            |_| unreachable!(),
            |path| {
                calls.borrow_mut().push(path.to_owned());
                Ok(())
            },
            |_| unreachable!(),
            |_, _| unreachable!(),
        );
        assert!(result.is_ok(), "{flag}: {result:?}");
        assert_eq!(
            result.unwrap(),
            Output {
                stdout: String::new(),
                stderr: "trash-put: trashed 'a'\ntrash-put: trashed '-dash'\n".into(),
                exit_code: 0,
            }
        );
        assert_eq!(*calls.borrow(), ["/work/a", "/work/-dash"]);
    }
}

#[test]
fn verbose_force_only_ignores_missing_files() {
    let calls = RefCell::new(Vec::new());
    let output = run(
        "trash-put",
        &["-fv".into(), "missing".into(), "a".into()],
        "/work",
        |_| unreachable!(),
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
    )
    .unwrap();
    assert_eq!(*calls.borrow(), ["/work/missing", "/work/a"]);
    assert!(output.stdout.is_empty());
    assert_eq!(output.stderr, "trash-put: trashed 'a'\n");
    assert_eq!(output.exit_code, 0);
}

#[test]
fn verbose_put_retains_success_diagnostics_when_another_operand_fails() {
    let output = run(
        "trash-put",
        &["-fv".into(), "a".into(), "denied".into(), "b".into()],
        "/work",
        |_| unreachable!(),
        |path| {
            if path == "/work/denied" {
                Err("EACCES: denied".into())
            } else {
                Ok(())
            }
        },
        |_| unreachable!(),
        |_, _| unreachable!(),
    )
    .unwrap();
    assert!(output.stdout.is_empty());
    assert_eq!(
        output.stderr,
        "trash-put: trashed 'a'\ntrash-put: EACCES: denied\ntrash-put: trashed 'b'\n"
    );
    assert_eq!(output.exit_code, 74);
}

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
        (vec!["-v"], Err(Error::Usage("missing operand".into()))),
        (
            vec!["--verbose"],
            Err(Error::Usage("missing operand".into())),
        ),
        (vec!["-fv"], Err(Error::Usage("missing operand".into()))),
        (
            vec!["-v", "file", "--bad"],
            Err(Error::Usage("unrecognized option '--bad'".into())),
        ),
        (
            vec!["file", "-fvx"],
            Err(Error::Usage("unrecognized option '-fvx'".into())),
        ),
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
            |_| unreachable!(),
            |path| {
                calls.borrow_mut().push(path.to_owned());
                Ok(())
            },
            |_| unreachable!(),
            |_, _| unreachable!(),
        );
        assert!(calls.borrow().is_empty(), "provider called for {args:?}");
        match expected {
            Ok(prefix) => {
                let output = result.unwrap();
                assert!(output.stdout.starts_with(prefix));
                assert!(output.stderr.is_empty());
            }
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
            |_| unreachable!(),
            |path| {
                calls.borrow_mut().push(path.to_owned());
                Ok(())
            },
            |_| unreachable!(),
            |_, _| unreachable!(),
        );
        assert_eq!(result, Ok(Output::default()));
        assert_eq!(*calls.borrow(), expected);
    }
}

#[test]
fn put_delimiter_does_not_count_toward_operand_limit() {
    let mut args = vec!["file".into(); 10_000];
    args.insert(0, "--force".into());
    args.insert(1, "--".into());
    let calls = RefCell::new(Vec::new());
    assert_eq!(
        run(
            "trash-put",
            &args,
            "/work",
            |_| unreachable!(),
            |path| {
                calls.borrow_mut().push(path.to_owned());
                Ok(())
            },
            |_| unreachable!(),
            |_, _| unreachable!()
        ),
        Ok(Output::default())
    );
    assert_eq!(calls.borrow().len(), 10_000);
    assert!(calls.borrow().iter().all(|path| path == "/work/file"));
}

#[test]
fn verbose_output_is_bounded() {
    let path = "a".repeat(1024 * 1024);
    let mut args = vec![path; 20];
    args.insert(0, "-v".into());
    let calls = RefCell::new(0);
    let result = run(
        "trash-put",
        &args,
        "/work",
        |_| unreachable!(),
        |_| {
            *calls.borrow_mut() += 1;
            Ok(())
        },
        |_| unreachable!(),
        |_, _| unreachable!(),
    );
    assert_eq!(
        result,
        Err(Error::Operation("trash output exceeds output limit".into()))
    );
    assert_eq!(*calls.borrow(), 16);
}

#[test]
fn put_continues_after_an_operand_io_failure() {
    let calls = RefCell::new(Vec::new());
    let result = run(
        "trash-put",
        &["missing".into(), "file".into()],
        "/work",
        |_| unreachable!(),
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
    let output = result.unwrap();
    assert_eq!(output.exit_code, 74);
    assert_eq!(output.stderr, "trash-put: ENOENT: missing file\n");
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
            |_| unreachable!(),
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
        let output = result.unwrap();
        assert!(output.stdout.is_empty());
        match expected {
            Ok(_) => {
                assert_eq!(output.exit_code, 0, "{args:?}");
                assert!(output.stderr.is_empty());
            }
            Err(error) => {
                assert_eq!(output.exit_code, 74, "{args:?}");
                assert!(output.stderr.starts_with(&format!("trash-put: {error}\n")));
            }
        }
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
