use super::*;
use crate::shell::fixtures::seed_file;
use crate::{MemoryVfs, ShellLimits};
use std::cell::Cell;

thread_local! {
    pub(super) static BYTE_VISITS: Cell<usize> = const { Cell::new(0) };
}

fn run(args: &[&str], input: &[u8], budget: &ExecutionBudget) -> BuiltinOutcome {
    let fs = MemoryVfs::new();
    seed_file(&fs, "/input", input).unwrap();
    BYTE_VISITS.set(0);
    cmd_cut(
        &args
            .iter()
            .copied()
            .chain(["/input"])
            .map(str::to_string)
            .collect::<Vec<_>>(),
        CommandInput {
            text: &mut String::new(),
            file: None,
        },
        "/",
        &BTreeMap::from([("LC_ALL".into(), "C".into())]),
        &fs.fuse(),
        budget,
    )
}

fn assert_output(result: BuiltinOutcome, expected: &[u8]) {
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(stream_string_to_bytes(&result.stdout), expected);
}

#[test]
fn cut_byte_output_matches_recorded_gnu_controls() {
    // Literal GNU cut outputs: CI needs neither a reference executable nor timings.
    let cases: &[(&[&str], &[u8], &[u8])] = &[
        (&["-b1"], b"abcdefg\n", b"a\n"),
        (&["-b1-4"], b"abcdefg\n", b"abcd\n"),
        (&["-b2,4-6"], b"abcdefg\n", b"bdef\n"),
        (
            &["-b1-2,3-4", "--output-delimiter=:"],
            b"abcdefg\n",
            b"ab:cd\n",
        ),
        (
            &["-b1-3,2-4", "--output-delimiter=:"],
            b"abcdefg\n",
            b"abcd\n",
        ),
        (&["-b2-"], b"abcdefg\n", b"bcdefg\n"),
        (&["-b-3"], b"abcdefg\n", b"abc\n"),
        (&["-b999999"], b"abcdefg\n", b"\n"),
        (&["-b1", "--complement"], b"abcdefg\n", b"bcdefg\n"),
        (
            &["-b2,4-6", "--complement", "--output-delimiter=:"],
            b"abcdefg\n",
            b"a:c:g\n",
        ),
        (&["-b1,3", "--output-delimiter="], b"abcdefg\n", b"a\0c\n"),
        (&["-b1-3"], b"\xff\x80a\0bc\n", b"\xff\x80a\n"),
        (&["-b1"], b"\nabc\n\n", b"\na\n\n"),
        (&["-b1"], b"", b""),
        (&["-b1"], b"abc", b"a\n"),
        (&["-z", "-b1"], b"abc\0def\0", b"a\0d\0"),
        (&["-c1-3"], b"\xff\x80a\0bc\n", b"\xff\x80a\n"),
        (&["-b2"], b"\xc3\xa9xyz\n", b"\xa9\n"),
    ];
    for &(args, input, expected) in cases {
        assert_output(run(args, input, &ExecutionBudget::default()), expected);
    }
}

#[test]
fn cut_finite_selection_stops_visiting_each_record_suffix() {
    for size in [1024, 1_048_576] {
        let mut input = vec![b'x'; size];
        input.extend_from_slice(b"\nabc\n\ndef");
        for mode in ["-b1", "-c1"] {
            assert_output(
                run(&[mode], &input, &ExecutionBudget::default()),
                b"x\na\n\nd\n",
            );
            assert!(
                BYTE_VISITS.get() <= 6,
                "visited {} bytes for {mode}, size {size}",
                BYTE_VISITS.get()
            );
        }
        assert_output(
            run(
                &["-b1,3", "--output-delimiter=:"],
                &input,
                &ExecutionBudget::default(),
            ),
            b"x:x\na:c\n\nd:f\n",
        );
        assert!(
            BYTE_VISITS.get() <= 10,
            "visited {} bytes",
            BYTE_VISITS.get()
        );
    }
}

#[test]
fn cut_complement_and_open_ranges_retain_the_suffix() {
    let input = vec![b'x'; 1024];
    for args in [&["-b2-"][..], &["-b1", "--complement"]] {
        let mut expected = vec![b'x'; input.len() - 1];
        expected.push(b'\n');
        assert_output(run(args, &input, &ExecutionBudget::default()), &expected);
        assert_eq!(BYTE_VISITS.get(), input.len());
    }
}

#[test]
fn cut_finite_selection_still_enforces_input_budget_and_cancellation() {
    let mut input = vec![b'x'; 1_048_576];
    input[1] = b'\n';
    let budget = ExecutionBudget::new(
        ShellLimits {
            max_input_bytes: 65536,
            ..Default::default()
        },
        None,
    );
    let result = run(&["-b1"], &input, &budget);
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "x\n");
    assert!(result.stderr.contains("maxInputBytes"), "{}", result.stderr);

    let budget = ExecutionBudget::default();
    budget.cancel_token.cancel();
    let result = run(&["-b1"], &input, &budget);
    assert_eq!(result.exit_code, 1);
    assert!(result.stderr.contains("cancel"), "{}", result.stderr);
}

#[test]
fn cut_finite_selection_drains_stdin_and_continues_through_files() {
    let fs = MemoryVfs::new();
    seed_file(&fs, "/first", b"abc\ndef\n").unwrap();
    seed_file(&fs, "/last", b"ghi\njkl").unwrap();
    let mut stdin = "mno\npqr\n".to_string();
    assert_output(
        cmd_cut(
            &["-b1", "/first", "-", "/last", "-"].map(str::to_string),
            CommandInput {
                text: &mut stdin,
                file: None,
            },
            "/",
            &BTreeMap::new(),
            &fs.fuse(),
            &ExecutionBudget::default(),
        ),
        b"a\nd\nm\np\ng\nj\n",
    );
    assert_eq!(stdin, "");
}
