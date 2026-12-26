use git_rust::{MemoryFs, execute_git_cli};
use std::io::Read;

const COMMIT: &str = "1d44b211b94a46986e71ab317ee3cd2a0c985c12";
const IDENTITY: &str = "Audit User <audit@example.invalid>";
const DATE: &str = "Sat Jan 1 00:00:01 2000 +0000";

fn repo() -> MemoryFs {
    let fs = MemoryFs::new();
    let bytes =
        git_rust::utils::zlib_inflate(include_bytes!("fixtures/tag-ancestry.tar.zlib")).unwrap();
    for entry in tar::Archive::new(bytes.as_slice()).entries().unwrap() {
        let mut entry = entry.unwrap();
        let path = format!("/repo/{}", entry.path().unwrap().display());
        let mut contents = Vec::new();
        entry.read_to_end(&mut contents).unwrap();
        fs.write(&path, &contents);
    }
    fs
}

fn check(fs: &MemoryFs, args: &[&str], expected: &str) {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "", "{args:?}");
    assert_eq!(result.stdout, expected, "{args:?}");
}

fn check_preset(format: &str, expected: &str) {
    let fs = repo();
    for command in ["log", "show"] {
        for option in ["--format", "--pretty"] {
            check(
                &fs,
                &[
                    command,
                    "-1",
                    "--no-patch",
                    &format!("{option}={format}"),
                    "HEAD~2",
                ],
                expected,
            );
        }
    }
}

// Exact outputs recorded with native Git 2.56.1, LC_ALL=C, TZ=UTC.
#[test]
fn raw_preset_matches_native_headers() {
    check_preset(
        "raw",
        &format!(
            "commit {COMMIT}\ntree 84825162924c725d8e571ecdf7d2b7fdf3738a14\nparent 4e7386e3ea098b02ea094e946e455cd121e1bc59\nauthor {IDENTITY} 946684801 +0000\ncommitter {IDENTITY} 946684801 +0000\n\n    second subject\n"
        ),
    );
}

#[test]
fn fuller_preset_matches_native_headers() {
    check_preset(
        "fuller",
        &format!(
            "commit {COMMIT}\nAuthor:     {IDENTITY}\nAuthorDate: {DATE}\nCommit:     {IDENTITY}\nCommitDate: {DATE}\n\n    second subject\n"
        ),
    );
}

#[test]
fn medium_and_explicit_literal_templates_are_unchanged() {
    check_preset(
        "medium",
        &format!("commit {COMMIT}\nAuthor: {IDENTITY}\nDate:   {DATE}\n\n    second subject\n"),
    );
    for name in ["raw", "fuller"] {
        check_preset(&format!("format:{name}"), name);
        check_preset(&format!("tformat:{name}"), &format!("{name}\n"));
    }
}

#[test]
fn raw_merge() {
    check(
        &repo(),
        &["log", "-1", "--format=raw"],
        "commit 8b5b75e5d7aacee99785a5c1f8510a2019e007fe\ntree 21a3c9e7a0921beea333578cb77ecef1ea01fe21\nparent c73aaa60615131c8a3f3921046142b2161c487c7\nparent 0ac99014f511d548a45fd3bee179c83b662992d5\nauthor Audit User <audit@example.invalid> 946684804 +0000\ncommitter Audit User <audit@example.invalid> 946684804 +0000\n\n    merge subject\n",
    );
}

#[test]
fn fuller_merge() {
    check(
        &repo(),
        &["log", "-1", "--format=fuller"],
        "commit 8b5b75e5d7aacee99785a5c1f8510a2019e007fe\nMerge: c73aaa6 0ac9901\nAuthor:     Audit User <audit@example.invalid>\nAuthorDate: Sat Jan 1 00:00:04 2000 +0000\nCommit:     Audit User <audit@example.invalid>\nCommitDate: Sat Jan 1 00:00:04 2000 +0000\n\n    merge subject\n",
    );
}

#[test]
fn raw_multiple_commits() {
    check(
        &repo(),
        &["log", "-2", "--format=raw", "HEAD~2"],
        "commit 1d44b211b94a46986e71ab317ee3cd2a0c985c12\ntree 84825162924c725d8e571ecdf7d2b7fdf3738a14\nparent 4e7386e3ea098b02ea094e946e455cd121e1bc59\nauthor Audit User <audit@example.invalid> 946684801 +0000\ncommitter Audit User <audit@example.invalid> 946684801 +0000\n\n    second subject\n\ncommit 4e7386e3ea098b02ea094e946e455cd121e1bc59\ntree f72514077c9dfe49c73050f12e42373fd0f3762f\nauthor Audit User <audit@example.invalid> 946684800 +0000\ncommitter Audit User <audit@example.invalid> 946684800 +0000\n\n    initial subject\n",
    );
}

#[test]
fn fuller_multiple_commits() {
    check(
        &repo(),
        &["log", "-2", "--format=fuller", "HEAD~2"],
        "commit 1d44b211b94a46986e71ab317ee3cd2a0c985c12\nAuthor:     Audit User <audit@example.invalid>\nAuthorDate: Sat Jan 1 00:00:01 2000 +0000\nCommit:     Audit User <audit@example.invalid>\nCommitDate: Sat Jan 1 00:00:01 2000 +0000\n\n    second subject\n\ncommit 4e7386e3ea098b02ea094e946e455cd121e1bc59\nAuthor:     Audit User <audit@example.invalid>\nAuthorDate: Sat Jan 1 00:00:00 2000 +0000\nCommit:     Audit User <audit@example.invalid>\nCommitDate: Sat Jan 1 00:00:00 2000 +0000\n\n    initial subject\n",
    );
}

#[test]
fn separate_dates_timezones_and_multiline_message() {
    let fs = repo();
    let body = "tree f72514077c9dfe49c73050f12e42373fd0f3762f\nauthor Writer <writer@example.invalid> 946684801 +0530\ncommitter Reviewer <reviewer@example.invalid> 946771262 -0330\n\nsubject\n\nbody line\nnext line\n";
    let oid = git_rust::_write_object(
        &fs,
        "/repo/.git",
        "commit",
        body.as_bytes(),
        "content",
        None,
        false,
    )
    .unwrap();
    check(
        &fs,
        &["show", "--no-patch", "--format=raw", &oid],
        "commit 09cda3eda54e1a63204dcf787bb874974475a149\ntree f72514077c9dfe49c73050f12e42373fd0f3762f\nauthor Writer <writer@example.invalid> 946684801 +0530\ncommitter Reviewer <reviewer@example.invalid> 946771262 -0330\n\n    subject\n    \n    body line\n    next line\n",
    );
    check(
        &fs,
        &["show", "--no-patch", "--format=fuller", &oid],
        "commit 09cda3eda54e1a63204dcf787bb874974475a149\nAuthor:     Writer <writer@example.invalid>\nAuthorDate: Sat Jan 1 05:30:01 2000 +0530\nCommit:     Reviewer <reviewer@example.invalid>\nCommitDate: Sat Jan 1 20:31:02 2000 -0330\n\n    subject\n    \n    body line\n    next line\n",
    );
}
