use safe_bash_command_trash::run;
use std::cell::RefCell;

#[test]
fn interactive_yes_and_no_control_provider_calls() {
    for flag in ["-i", "--interactive"] {
        for answer in ["y\n", "n\n", "", "\n"] {
            let puts = RefCell::new(Vec::new());
            let result = run(
                "trash-put",
                &[flag.into(), "a".into()],
                "/work",
                |prompt| {
                    assert_eq!(prompt, "trash-put: trash 'a'? ");
                    Ok(answer.into())
                },
                |path| {
                    puts.borrow_mut().push(path.to_owned());
                    Ok(())
                },
                |_| unreachable!(),
                |_, _| unreachable!(),
            );
            assert_eq!(result, Ok(safe_bash_command_trash::Output::default()));
            assert_eq!(
                *puts.borrow(),
                if answer == "y\n" {
                    vec!["/work/a"]
                } else {
                    vec![]
                }
            );
        }
    }
}

#[test]
fn interactive_validates_before_prompting_or_mutation() {
    for args in [
        vec!["-i", "a", "--bad"],
        vec!["-i"],
        vec!["-i", "a", ""],
        vec!["-i", "a", "b\0c"],
        std::iter::once("-i")
            .chain(std::iter::repeat_n("a", 10_001))
            .collect(),
    ] {
        assert!(
            run(
                "trash-put",
                &args.into_iter().map(String::from).collect::<Vec<_>>(),
                "/work",
                |_| panic!("unexpected prompt"),
                |_| panic!("unexpected put"),
                |_| unreachable!(),
                |_, _| unreachable!()
            )
            .is_err()
        );
    }
}

#[test]
fn interactive_reads_one_answer_per_operand_and_preserves_cancellation() {
    let puts = RefCell::new(Vec::new());
    let mut answers = [
        Ok("n\n".into()),
        Ok("YES\r\n".into()),
        Err("ECANCELED: cancelled".into()),
    ]
    .into_iter();
    let result = run(
        "trash-put",
        &["-fi", "a", "b", "c", "d"].map(String::from),
        "/work",
        |_| answers.next().unwrap(),
        |path| {
            puts.borrow_mut().push(path.to_owned());
            Ok(())
        },
        |_| unreachable!(),
        |_, _| unreachable!(),
    );
    assert_eq!(
        result,
        Err(safe_bash_command_trash::Error::Operation(
            "ECANCELED: cancelled".into()
        ))
    );
    assert_eq!(*puts.borrow(), ["/work/b"]);
}

#[test]
fn interactive_bounds_prompt_and_answer_before_put() {
    let oversized = "y".repeat(16 * 1024 * 1024 + 1);
    assert!(
        run(
            "trash-put",
            &["-i".into(), oversized.clone()],
            "/work",
            |_| panic!("unexpected prompt"),
            |_| panic!("unexpected put"),
            |_| unreachable!(),
            |_, _| unreachable!()
        )
        .is_err()
    );
    assert!(
        run(
            "trash-put",
            &["-i".into(), "a".into()],
            "/work",
            |_| Ok(oversized.clone()),
            |_| panic!("unexpected put"),
            |_| unreachable!(),
            |_, _| unreachable!()
        )
        .is_err()
    );
}
