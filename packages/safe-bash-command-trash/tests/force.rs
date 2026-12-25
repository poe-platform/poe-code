use safe_bash_command_trash::{Error, run};
use std::cell::RefCell;

#[test]
fn force_ignores_missing_files_and_keeps_processing_operands() {
    for flag in ["-f", "--force", "-ff"] {
        let calls = RefCell::new(Vec::new());
        let result = run(
            "trash-put",
            &["missing".into(), flag.into(), "file".into()],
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
        assert_eq!(result, Ok(String::new()), "{flag}");
        assert_eq!(*calls.borrow(), ["/work/missing", "/work/file"]);
    }
}

#[test]
fn force_does_not_hide_other_provider_failures() {
    for error in [
        "EACCES: permission denied",
        "ENOTSUP: atomic trash unavailable",
        "ENOTDIR: not a directory",
        "EIO: ENOENT: in diagnostic text",
        "ENOENTish: not the missing-file code",
    ] {
        let calls = RefCell::new(Vec::new());
        let result = run(
            "trash-put",
            &["-f".into(), "file".into()],
            "/work",
            || unreachable!(),
            |path| {
                calls.borrow_mut().push(path.to_owned());
                Err(error.into())
            },
            |_| unreachable!(),
            |_, _| unreachable!(),
        );
        assert_eq!(
            result,
            Err(if error.starts_with("ECANCELED:") {
                Error::Operation(error.into())
            } else {
                Error::Io(error.into())
            })
        );
        assert_eq!(*calls.borrow(), ["/work/file"]);
    }
}

#[test]
fn force_preserves_cancellation_and_stops_provider_calls() {
    for error in [
        "ECANCELED: cancelled",
        "Execution aborted: budget exhausted",
    ] {
        let calls = RefCell::new(Vec::new());
        let result = run(
            "trash-put",
            &["-ff".into(), "first".into(), "later".into()],
            "/work",
            || unreachable!(),
            |path| {
                calls.borrow_mut().push(path.to_owned());
                Err(error.into())
            },
            |_| unreachable!(),
            |_, _| unreachable!(),
        );
        assert_eq!(result, Err(Error::Operation(error.into())));
        assert_eq!(*calls.borrow(), ["/work/first"]);
    }
}

#[test]
fn force_validates_all_options_and_paths_before_provider_calls() {
    for (args, expected) in [
        (vec!["-f"], Err("missing operand")),
        (vec!["--force", "--"], Err("missing operand")),
        (vec!["-fh", "file"], Ok("Usage:")),
        (vec!["file", "-hf"], Ok("Usage:")),
        (
            vec!["-f", "file", "--bad"],
            Err("unrecognized option '--bad'"),
        ),
        (vec!["file", "-fx"], Err("unrecognized option '-fx'")),
        (vec!["file", "-hfx"], Err("unrecognized option '-hfx'")),
        (vec!["-f", "file", ""], Err("invalid path")),
        (vec!["-f", "file", "a\0b"], Err("invalid path")),
    ] {
        let result = run(
            "trash-put",
            &args.iter().map(|arg| (*arg).into()).collect::<Vec<_>>(),
            "/work",
            || unreachable!(),
            |_| panic!("provider called for {args:?}"),
            |_| unreachable!(),
            |_, _| unreachable!(),
        );
        match expected {
            Ok(prefix) => assert!(result.unwrap().starts_with(prefix)),
            Err(error) => assert_eq!(
                result,
                Err(if error == "invalid path" {
                    Error::Operation(error.into())
                } else {
                    Error::Usage(error.into())
                })
            ),
        }
    }
}

#[test]
fn force_flags_after_delimiter_are_literal_paths() {
    let calls = RefCell::new(Vec::new());
    let result = run(
        "trash-put",
        &["--".into(), "-f".into(), "--force".into(), "-ff".into()],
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
    assert_eq!(*calls.borrow(), ["/work/-f", "/work/--force", "/work/-ff"]);
}

#[test]
fn force_options_do_not_count_toward_the_operand_limit() {
    let mut args = vec!["file".into(); 10_000];
    args.insert(1, "-f".into());
    let calls = RefCell::new(0);
    let result = run(
        "trash-put",
        &args,
        "/work",
        || unreachable!(),
        |_| {
            *calls.borrow_mut() += 1;
            Ok(())
        },
        |_| unreachable!(),
        |_, _| unreachable!(),
    );
    assert_eq!(result, Ok(String::new()));
    assert_eq!(*calls.borrow(), 10_000);
}
