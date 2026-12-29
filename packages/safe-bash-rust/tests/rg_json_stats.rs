use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use serde_json::{Value, json};
use std::sync::Arc;

#[test]
fn json_summaries_count_only_searches_with_end_events() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("printf 'x\\ny\\n' >m; printf 'z\\n' >n")
            .unwrap()
            .exit_code,
        0
    );
    // Columns: searches, bytes searched, matched lines, occurrences.
    for (args, status, expected) in [
        ("x m n", 0, [1, 4, 1, 1]),
        ("x n m", 0, [1, 4, 1, 1]),
        ("missing m n", 1, [0, 0, 0, 0]),
        ("-q x m n", 0, [0, 0, 0, 0]),
        ("--stats -q x m missing", 0, [0, 0, 0, 0]),
        ("-U 'x\\ny' m n", 0, [1, 4, 2, 1]),
        ("-U 'a\\nb' m n", 1, [0, 0, 0, 0]),
        ("-Uq 'x\\ny' m n", 0, [0, 0, 0, 0]),
    ] {
        let command = format!("rg --json {args}");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, status, "{command}");
        if args.ends_with("m missing") {
            assert!(result.stderr.contains("ENOENT"), "{command}");
        } else {
            assert_eq!(result.stderr, "", "{command}");
        }
        assert!(!result.used_typescript_bridge);
        let events: Vec<Value> = result
            .stdout
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        let summary = events.last().unwrap();
        assert_eq!(summary["type"], "summary");
        let stats = &summary["data"]["stats"];
        assert_eq!(
            [
                stats["searches"].as_u64().unwrap(),
                stats["bytes_searched"].as_u64().unwrap(),
                stats["matched_lines"].as_u64().unwrap(),
                stats["matches"].as_u64().unwrap()
            ],
            expected,
            "{command}"
        );
        for key in [
            "searches",
            "searches_with_match",
            "bytes_searched",
            "bytes_printed",
            "matched_lines",
            "matches",
        ] {
            let total: u64 = events
                .iter()
                .filter(|event| event["type"] == "end")
                .map(|event| event["data"]["stats"][key].as_u64().unwrap())
                .sum();
            assert_eq!(stats[key].as_u64(), Some(total), "{command}: {key}");
        }
    }
    for args in ["missing m n", "-U 'a\\nb' m n"] {
        let result = shell.exec(&format!("rg --stats {args}")).unwrap();
        assert_eq!(result.exit_code, 1);
        assert!(
            result
                .stdout
                .contains("2 files searched\n0 bytes printed\n6 bytes searched\n")
        );
        assert_eq!(result.stderr, "");
    }
}

#[test]
fn multiline_json_keeps_complete_matches_and_adjacent_blocks_in_one_event() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (input, text, line, offset, spans) in [
        ("éx\na\nb\nx", "a\nb\n", 2, 4, vec![(0, 3)]),
        ("a\nb\na\nb\n", "a\nb\na\nb\n", 1, 0, vec![(0, 3), (4, 7)]),
        ("xa\nba\nby\n", "xa\nba\nby\n", 1, 0, vec![(1, 4), (4, 7)]),
    ] {
        let result = shell
            .exec_with_options(
                "rg --json -Ua -C1 'a\\nb'",
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        let events: Vec<Value> = result
            .stdout
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        let matches: Vec<_> = events
            .iter()
            .filter(|event| event["type"] == "match")
            .collect();
        assert_eq!(matches.len(), 1, "{input:?}");
        assert_eq!(
            matches[0]["data"],
            json!({
                "path": {"text": "<stdin>"}, "lines": {"text": text},
                "line_number": line, "absolute_offset": offset,
                "submatches": spans.iter().map(|&(start, end)| json!({
                    "match": {"text": "a\nb"}, "start": start, "end": end
                })).collect::<Vec<_>>()
            })
        );
        let printed: usize = result
            .stdout
            .lines()
            .zip(&events)
            .filter(|(_, event)| {
                matches!(event["type"].as_str(), Some("begin" | "match" | "context"))
            })
            .map(|(line, _)| line.len() + 1)
            .sum();
        assert_eq!(
            events.last().unwrap()["data"]["stats"]["bytes_printed"],
            printed
        );
    }
}

#[test]
fn multiline_json_limits_complete_blocks_before_trailing_context() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Published .1109 results: each matching block retains every source line.
    for (input, args, records, expected) in [
        (
            "a\nb\nx\n",
            "-Um1",
            vec![("match", "a\nb\n")],
            [4, 2, 1, 225],
        ),
        (
            "a\nb\nx\n",
            "-Um1 -A1",
            vec![("match", "a\nb\n"), ("context", "x\n")],
            [4, 2, 1, 354],
        ),
        (
            "a\nb\na\nb\nx\n",
            "-Um1",
            vec![("match", "a\nb\n")],
            [4, 2, 1, 225],
        ),
        (
            "a\nb\na\nb\nx\n",
            "-Um1 -A1",
            vec![("match", "a\nb\n"), ("match", "a\nb\n")],
            [8, 4, 2, 398],
        ),
        (
            "a\nb\na\nb\nx\n",
            "-Um2",
            vec![("match", "a\nb\na\nb\n")],
            [8, 4, 2, 275],
        ),
        (
            "xa\nba\nby\nz\n",
            "-Um1 -A1",
            vec![("match", "xa\nba\nby\n"), ("context", "z\n")],
            [9, 3, 2, 404],
        ),
    ] {
        let command = format!("rg --json {args} 'a\\nb'");
        let result = shell
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{command}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        let events: Vec<Value> = result
            .stdout
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        let actual: Vec<_> = events
            .iter()
            .filter_map(|event| {
                let kind = event["type"].as_str().unwrap();
                matches!(kind, "match" | "context")
                    .then(|| (kind, event["data"]["lines"]["text"].as_str().unwrap()))
            })
            .collect();
        assert_eq!(actual, records, "{command} on {input:?}");
        let stats = &events.last().unwrap()["data"]["stats"];
        assert_eq!(
            [
                stats["bytes_searched"].as_u64().unwrap(),
                stats["matched_lines"].as_u64().unwrap(),
                stats["matches"].as_u64().unwrap(),
                stats["bytes_printed"].as_u64().unwrap()
            ],
            expected,
            "{command} on {input:?}"
        );
    }
}
