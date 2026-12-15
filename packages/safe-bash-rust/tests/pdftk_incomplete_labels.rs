use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn incomplete_labels_preserve_navigation_and_other_metadata_updates() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-pdftk/src/fixtures/incomplete-labels.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("expected cases")
    };
    let source = include_bytes!("../../safe-bash-command-pdftk/src/fixtures/label-metadata.pdf");
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        source,
        &Default::default(),
    ))
    .unwrap();
    for operation in ["update_info", "update_info_utf8"] {
        for case in &cases {
            let string = |value: &Value| {
                let Value::String(value) = value else {
                    panic!("expected string")
                };
                String::from_utf16(value).unwrap()
            };
            let name = string(case.get("name").unwrap());
            let data = format!(
                "{}{}",
                if name == "empty" {
                    ""
                } else {
                    "InfoBegin\nInfoKey: Title\nInfoValue: NEW\n"
                },
                string(case.get("records").unwrap())
            );
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/info",
                data.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let result = shell
                .exec(&format!("pdftk /in {operation} /info output /out"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{operation} {name}: {}", result.stderr);
            let output =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap();
            let text = String::from_utf8_lossy(&output);
            // Read the serialized fixture's number tree independently of dump_data.
            let nums = text
                .rsplit_once("/Nums")
                .unwrap()
                .1
                .split_once('[')
                .unwrap()
                .1
                .split_once(']')
                .unwrap()
                .0;
            let mut remaining = nums;
            let mut ranges = Vec::new();
            while let Some((index, rest)) = remaining.split_once("<<") {
                let (dict, rest) = rest.split_once(">>").unwrap();
                let start = dict
                    .split_once("/St")
                    .map(|(_, s)| s.split_whitespace().next().unwrap().parse::<u64>().unwrap())
                    .unwrap_or(1);
                let prefix = dict
                    .split_once("/P")
                    .map(|(_, s)| {
                        s.split_once('(')
                            .unwrap()
                            .1
                            .split_once(')')
                            .unwrap()
                            .0
                            .replace("\\055", "-")
                    })
                    .unwrap_or_default();
                let style = dict
                    .split_once("/S ")
                    .map(|(_, s)| s.split_whitespace().next().unwrap());
                ranges.push((index.trim().parse::<u64>().unwrap(), start, prefix, style));
                remaining = rest;
            }
            let labels: Vec<_> = (0..3)
                .map(|page| {
                    let (index, start, prefix, style) =
                        ranges.iter().rev().find(|r| r.0 <= page).unwrap();
                    let number = start + page - index;
                    let suffix = match style {
                        Some("/D") => number.to_string(),
                        Some("/r") => {
                            assert_eq!(number, 9);
                            "ix".to_string()
                        }
                        None => String::new(),
                        _ => panic!("unexpected style"),
                    };
                    format!("{prefix}{suffix}")
                })
                .collect();
            let Value::Array(expected) = case.get("labels").unwrap() else {
                panic!("expected labels")
            };
            assert_eq!(
                labels,
                expected.iter().map(string).collect::<Vec<_>>(),
                "{operation} {name}: {nums}"
            );
            let report = shell.exec("pdftk /out dump_data_utf8").unwrap();
            for expected in [
                if name == "empty" {
                    "InfoKey: Title\nInfoValue: BASE\n"
                } else {
                    "InfoKey: Title\nInfoValue: NEW\n"
                },
                "InfoKey: Author\nInfoValue: OLD\n",
                "BookmarkTitle: BASE ROOT\nBookmarkLevel: 1\nBookmarkPageNumber: 1\n",
                "BookmarkTitle: BASE CHILD\nBookmarkLevel: 2\nBookmarkPageNumber: 2\n",
            ] {
                assert!(
                    report.stdout.contains(expected),
                    "{operation} {name}: {}",
                    report.stdout
                );
            }
            for entry in [
                "/AuditInteger 7",
                "/Trapped /False",
                "KEEP-META",
                "D:20261215010203+05'30'",
            ] {
                assert!(text.contains(entry), "{operation} {name}: missing {entry}");
            }
            for page in 1..=3 {
                assert!(text.contains(&format!("BT /F1 20 Tf 40 100 Td (PAGE {page}) Tj ET")));
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
                source
            );
        }
    }
}
