use safe_bash_command_trash::{Error, run};
use std::cell::RefCell;

#[test]
fn put_continues_after_independent_operand_failures() {
    let files = RefCell::new(vec!["/work/a", "/work/b", "/work/-dash"]);
    let calls = RefCell::new(Vec::new());
    let result = run(
        "trash-put",
        &[
            "missing".into(),
            "a".into(),
            "missing-again".into(),
            "b".into(),
        ],
        "/work",
        |_| unreachable!(),
        |path| {
            calls.borrow_mut().push(path.to_owned());
            let mut files = files.borrow_mut();
            let index = files
                .iter()
                .position(|file| *file == path)
                .ok_or_else(|| format!("ENOENT: {path}"))?;
            files.remove(index);
            Ok(())
        },
        |_| unreachable!(),
        |_, _| unreachable!(),
    );
    assert_eq!(
        *calls.borrow(),
        ["/work/missing", "/work/a", "/work/missing-again", "/work/b"]
    );
    assert_eq!(*files.borrow(), ["/work/-dash"]);
    let output = result.unwrap();
    assert_eq!(output.exit_code, 74);
    assert!(output.stdout.is_empty());
    assert_eq!(
        output.stderr,
        "trash-put: ENOENT: /work/missing\ntrash-put: ENOENT: /work/missing-again\n"
    );
}

#[test]
fn put_stops_on_cancellation_or_execution_limits_after_an_operand_failure() {
    for failure in [
        "ECANCELED: cancelled",
        "Execution aborted: cancelled",
        "Execution aborted: Shell limit exceeded: maxCommands (1)",
    ] {
        let calls = RefCell::new(Vec::new());
        let result = run(
            "trash-put",
            &["missing".into(), "cancelled".into(), "a".into()],
            "/work",
            |_| unreachable!(),
            |path| {
                calls.borrow_mut().push(path.to_owned());
                match path {
                    "/work/missing" => Err("ENOENT: missing file".into()),
                    "/work/cancelled" => Err(failure.into()),
                    _ => Ok(()),
                }
            },
            |_| unreachable!(),
            |_, _| unreachable!(),
        );
        assert_eq!(*calls.borrow(), ["/work/missing", "/work/cancelled"]);
        assert_eq!(result, Err(Error::Operation(failure.into())));
    }
}
