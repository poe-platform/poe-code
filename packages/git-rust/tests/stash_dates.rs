use git_rust::{MemoryFs, execute_git_cli};
use std::io::Read;

fn repository() -> MemoryFs {
    let fs = MemoryFs::new();
    let bytes =
        git_rust::utils::zlib_inflate(include_bytes!("fixtures/stash-native.tar.zlib")).unwrap();
    for entry in tar::Archive::new(bytes.as_slice()).entries().unwrap() {
        let mut entry = entry.unwrap();
        let path = format!("/repo/{}", entry.path().unwrap().display());
        let mut contents = Vec::new();
        entry.read_to_end(&mut contents).unwrap();
        fs.write(&path, &contents);
    }
    fs
}

#[test]
fn stash_dates_preserve_inclusive_boundaries_and_selectors_before_skip_and_count() {
    let fs = repository();
    let log = fs.read("/repo/.git/logs/refs/stash");
    // Recorded native Git results for five stashes at noon UTC, January 1–5, 2000.
    for (options, indices) in [
        (vec![], vec![0, 1, 2, 3, 4]),
        (vec!["--since=2000-01-04T00:00:00+0000"], vec![0, 1]),
        (vec!["--until=2000-01-03T23:59:59+0000"], vec![2, 3, 4]),
        (vec!["--since=2000-01-04T12:00:00+0000"], vec![0, 1]),
        (vec!["--since=2000-01-04T12:00:01+0000"], vec![0]),
        (vec!["--until=2000-01-03T12:00:00+0000"], vec![2, 3, 4]),
        (vec!["--until=2000-01-03T11:59:59+0000"], vec![3, 4]),
        (vec!["--since=2000-01-06T00:00:00+0000"], vec![]),
        (vec!["--until=1999-12-31T23:59:59+0000"], vec![]),
        (
            vec![
                "--since=1999-12-31T00:00:00+0000",
                "--until=2000-01-06T00:00:00+0000",
            ],
            vec![0, 1, 2, 3, 4],
        ),
        (
            vec![
                "--since",
                "2000-01-02T12:00:00Z",
                "--until",
                "2000-01-04T12:00:00Z",
            ],
            vec![1, 2, 3],
        ),
        (
            vec!["--since=2000-01-04T00:00:00+0000", "--skip=1", "-1"],
            vec![1],
        ),
        (
            vec![
                "--until=2000-01-03T23:59:59+0000",
                "--skip=1",
                "--max-count=1",
            ],
            vec![3],
        ),
        (vec!["--since=2000-01-04T00:00:00+0000", "--skip=2"], vec![]),
        (
            vec!["--until=2000-01-03T23:59:59+0000", "--max-count=0"],
            vec![],
        ),
        (vec!["--since=2000-01-04T14:00:00+0200"], vec![0, 1]),
    ] {
        for format in [None, Some("%gd"), Some("format:%gd")] {
            let mut args = vec!["stash", "list"];
            args.extend(&options);
            if let Some(format) = format {
                args.extend(["--format", format]);
            }
            let messages = [
                "fifth beta",
                "fourth café",
                "third alpha",
                "second beta",
                "first alpha",
            ];
            let mut expected: String = indices
                .iter()
                .map(|&i| {
                    if format.is_some() {
                        format!("stash@{{{i}}}\n")
                    } else {
                        format!("stash@{{{i}}}: On main: {}\n", messages[i])
                    }
                })
                .collect();
            if format == Some("format:%gd") {
                expected.pop();
            }
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_eq!(
                (result.exit_code, result.stdout, result.stderr),
                (0, expected, String::new()),
                "{args:?}"
            );
        }
    }
    assert_eq!(fs.read("/repo/.git/logs/refs/stash"), log);
}

#[test]
fn stash_dates_use_reflog_time_and_continue_past_older_entries() {
    let fs = repository();
    let path = "/repo/.git/logs/refs/stash";
    fs.write_str(
        path,
        &fs.read_str(path)
            .unwrap()
            .replace("947073600 +0000", "946728000 +0000"),
    );
    for (option, expected) in [
        ("--since=2000-01-04T00:00:00+0000", "stash@{1}\n"),
        (
            "--until=2000-01-03T23:59:59+0000",
            "stash@{0}\nstash@{2}\nstash@{3}\nstash@{4}\n",
        ),
    ] {
        let result = execute_git_cli(&fs, "/repo", &["stash", "list", "--format=%gd", option]);
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{option}"
        );
    }
}
