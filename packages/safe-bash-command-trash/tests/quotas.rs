use safe_bash_command_trash::{Item, run};

#[test]
fn accepts_more_than_ten_thousand_operands() {
    let args = vec!["a".to_owned(); 10_001];
    assert!(
        run(
            "trash-put",
            &args,
            "/",
            |_| Ok(String::new()),
            |_| Ok(()),
            |_| Ok(vec![]),
            |_, _| Ok(())
        )
        .is_ok()
    );
}

#[test]
fn listing_can_exceed_sixteen_mebibytes() {
    let output = run(
        "trash-list",
        &[],
        "/",
        |_| Ok(String::new()),
        |_| Ok(()),
        |_| {
            Ok(vec![Item {
                name: "id".into(),
                path: "a".repeat(16 * 1024 * 1024),
                deletion_date: String::new(),
            }])
        },
        |_, _| Ok(()),
    )
    .unwrap();
    assert!(output.stdout.len() > 16 * 1024 * 1024);
}
