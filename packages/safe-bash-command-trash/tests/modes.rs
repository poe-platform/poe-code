use safe_bash_command_trash::run;
use std::cell::Cell;

// Recorded trash-cli 0.26.9.29 behavior, with existing and missing operands.
#[test]
fn last_force_or_interactive_option_selects_the_mode() {
    for (flags, mode) in [
        (vec![], "normal"),
        (vec!["-f"], "force"),
        (vec!["--force"], "force"),
        (vec!["-i"], "interactive"),
        (vec!["--interactive"], "interactive"),
        (vec!["-i", "-f"], "force"),
        (vec!["-f", "-i"], "interactive"),
        (vec!["-if"], "force"),
        (vec!["-fi"], "interactive"),
        (vec!["--interactive", "--force"], "force"),
        (vec!["--force", "--interactive"], "interactive"),
        (vec!["-fif"], "force"),
        (vec!["-ifi"], "interactive"),
    ] {
        for exists in [true, false] {
            let present = Cell::new(exists);
            let mut prompts = 0;
            let args = flags
                .iter()
                .copied()
                .chain(["item"])
                .map(String::from)
                .collect::<Vec<_>>();
            let result = run(
                "trash-put",
                &args,
                "/work",
                |prompt| {
                    assert_eq!(prompt, "trash-put: trash 'item'? ");
                    prompts += 1;
                    Ok(if exists { "n\n" } else { "y\n" }.into())
                },
                |path| {
                    assert_eq!(path, "/work/item");
                    if present.replace(false) {
                        Ok(())
                    } else {
                        Err("ENOENT: missing".into())
                    }
                },
                |_| unreachable!(),
                |_, _| unreachable!(),
            )
            .unwrap();
            let failed = !exists && mode != "force";
            assert_eq!(
                result.exit_code,
                if failed { 74 } else { 0 },
                "{args:?}, exists={exists}"
            );
            assert_eq!(!result.stderr.is_empty(), failed);
            assert!(result.stdout.is_empty());
            assert_eq!(prompts, usize::from(mode == "interactive"), "{args:?}");
            assert_eq!(present.get(), exists && mode == "interactive", "{args:?}");
        }
    }
}
