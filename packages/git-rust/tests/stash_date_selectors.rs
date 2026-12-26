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
fn stash_date_selectors_use_the_reflog_timestamp_and_zone() {
    let fs = repository();
    let path = "/repo/.git/logs/refs/stash";
    let original = fs.read_str(path).unwrap();
    let latest = format!("{}\n", original.lines().last().unwrap());
    // Recorded native Git results; the commit keeps its original date while
    // the reflog timestamp and non-hour timezone offsets change independently.
    for (time, dates) in [
        (
            "947073600 +0000",
            [
                "2000-01-05T12:00:00Z",
                "947073600 +0000",
                "947073600",
                "2000-01-05",
            ],
        ),
        (
            "946684800 +0545",
            [
                "2000-01-01T05:45:00+05:45",
                "946684800 +0545",
                "946684800",
                "2000-01-01",
            ],
        ),
        (
            "946684800 -0330",
            [
                "1999-12-31T20:30:00-03:30",
                "946684800 -0330",
                "946684800",
                "1999-12-31",
            ],
        ),
    ] {
        fs.write_str(path, &latest.replace("947073600 +0000", time));
        let before = fs.read(path);
        for (mode, date) in ["iso-strict", "raw", "unix", "short"]
            .into_iter()
            .zip(dates)
        {
            for options in [
                vec![format!("--date={mode}")],
                vec!["--date".into(), mode.into()],
            ] {
                for format in [None, Some("%gd"), Some("format:%gd")] {
                    let mut args = vec!["stash", "list"];
                    args.extend(options.iter().map(String::as_str));
                    if let Some(format) = format {
                        args.extend(["--format", format]);
                    }
                    let suffix = match format {
                        None => ": On main: fifth beta\n",
                        Some("format:%gd") => "",
                        _ => "\n",
                    };
                    let result = execute_git_cli(&fs, "/repo", &args);
                    assert_eq!(
                        (result.exit_code, result.stdout, result.stderr),
                        (0, format!("stash@{{{date}}}{suffix}"), String::new()),
                        "{args:?}"
                    );
                }
            }
        }
        let result = execute_git_cli(&fs, "/repo", &["stash", "list", "--format=%gd"]);
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "stash@{0}\n", "")
        );
        assert_eq!(fs.read(path), before);
    }
}

#[test]
fn stash_date_selectors_preserve_order_filtering_and_skip() {
    let fs = repository();
    for (options, expected) in [
        (
            vec![],
            "stash@{0}\nstash@{1}\nstash@{2}\nstash@{3}\nstash@{4}\n",
        ),
        (
            vec!["--date=short"],
            "stash@{2000-01-05}\nstash@{2000-01-04}\nstash@{2000-01-03}\nstash@{2000-01-02}\nstash@{2000-01-01}\n",
        ),
        (
            vec![
                "--date=iso-strict",
                "--until=2000-01-03T23:59:59Z",
                "--skip=1",
                "-1",
            ],
            "stash@{2000-01-02T12:00:00Z}\n",
        ),
    ] {
        let mut args = vec!["stash", "list", "--format=%gd"];
        args.extend(options);
        let result = execute_git_cli(&fs, "/repo", &args);
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{args:?}"
        );
    }
}
