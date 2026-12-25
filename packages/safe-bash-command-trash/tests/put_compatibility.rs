use safe_bash_command_trash::{Error, run};
use std::cell::RefCell;

#[test]
fn directory_and_recursive_options_leave_atomic_put_unchanged() {
    for flag in ["-d", "--directory", "-r", "-R", "--recursive", "-drR"] {
        let calls = RefCell::new(Vec::new());
        let result = run(
            "trash-put",
            &[
                flag.into(),
                "a".into(),
                flag.into(),
                "folder".into(),
                "--".into(),
                flag.into(),
            ],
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
            *calls.borrow(),
            ["/work/a", "/work/folder", &format!("/work/{flag}")]
        );

        let result = run(
            "trash-put",
            &[flag.into()],
            "/work",
            |_| unreachable!(),
            |_| panic!("flags are not operands"),
            |_| unreachable!(),
            |_, _| unreachable!(),
        );
        assert!(matches!(result, Err(Error::Usage(_))), "{flag}: {result:?}");
    }
}
