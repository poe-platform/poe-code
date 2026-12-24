use super::*;

#[test]
fn pcre_cancellation_interrupts_the_vm_between_matches() {
    let parsed = parse_rx_branches(
        "(?<=a)b",
        false,
        RxDialect::Grep {
            flags: RxFlags {
                pcre: true,
                ..Default::default()
            },
            dot_nul: false,
        },
    )
    .unwrap();
    let mut rx = ZeroRegex::for_search(vec![parsed], false, false, false, false);
    let budget = ExecutionBudget::default();
    rx.budget = Some(budget.clone());
    let mut matches = Vec::new();
    assert!(!rx.scan(b"ab ab", false, |start, end, _| {
        matches.push((start, end));
        budget.cancel_token.cancel();
        true
    }));
    assert_eq!(matches, [(1, 2)]);
    assert!(budget.check_exceeded().unwrap_err().contains("cancelled"));
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
}

#[test]
fn pcre_assertion_states_respect_memory_limits() {
    let parsed = parse_rx_branches(
        "(?<=a)b",
        false,
        RxDialect::Grep {
            flags: RxFlags {
                pcre: true,
                ..Default::default()
            },
            dot_nul: false,
        },
    )
    .unwrap();
    let mut rx = ZeroRegex::for_search(vec![parsed], false, false, false, false);
    let budget = ExecutionBudget::new(
        ShellLimits {
            max_memory_bytes: 256,
            ..Default::default()
        },
        None,
    );
    rx.budget = Some(budget.clone());
    assert!(!rx.scan(b"ab", false, |_, _, _| panic!("budget exhausted")));
    assert!(
        budget
            .check_exceeded()
            .unwrap_err()
            .contains("Memory budget exceeded")
    );
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
}

#[test]
fn pcre_rejects_unbounded_lookbehind() {
    for pattern in ["(?<=a+)b", "(?<!a*)b"] {
        let error = parse_rx_branches(
            pattern,
            false,
            RxDialect::Grep {
                flags: RxFlags {
                    pcre: true,
                    ..Default::default()
                },
                dot_nul: false,
            },
        )
        .err()
        .expect("unbounded lookbehind must be rejected");
        assert_eq!(
            error.message,
            "PCRE lookbehind requires a fixed-width pattern"
        );
    }
}
