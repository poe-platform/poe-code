use git_rust::{MemoryFs, execute_git_cli};
use std::io::Read;

// Repository and results recorded with Git 2.56.1, LC_ALL=C, TZ=UTC.
// No native Git executable is needed by these tests.
fn repo() -> MemoryFs {
    let fs = MemoryFs::new();
    let bytes =
        git_rust::utils::zlib_inflate(include_bytes!("fixtures/tag-format.tar.zlib")).unwrap();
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
    let paths = [
        "alpha.txt",
        "feature.txt",
        ".git/HEAD",
        ".git/refs/heads/main",
        ".git/refs/tags/v1",
    ];
    let before = paths.map(|path| fs.read(&format!("/repo/{path}")));
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, expected, "{args:?}");
    assert_eq!(paths.map(|path| fs.read(&format!("/repo/{path}"))), before);
}

#[test]
fn recorded_tagger_fields_and_subject_type_controls() {
    for (field, expected) in [
        ("taggername", "Audit User\n"),
        ("taggeremail", "<audit@example.invalid>\n"),
        ("taggerdate:iso-strict", "2000-01-01T00:00:01Z\n"),
        ("subject", "Version one\n"),
        ("objecttype", "tag\n"),
    ] {
        check(
            &repo(),
            &[
                "for-each-ref",
                "refs/tags/v1",
                &format!("--format=%({field})"),
            ],
            expected,
        );
    }
}

#[test]
fn tagger_fields_are_empty_for_branches_and_lightweight_tags() {
    check(
        &repo(),
        &[
            "for-each-ref",
            "--sort=refname",
            "--format=%(refname:short)|%(taggername)|%(taggeremail)|%(taggerdate:iso-strict)",
        ],
        "feature|||\nmain|||\nrelease|Audit User|<audit@example.invalid>|2000-01-01T00:00:04Z\nv-café|||\nv0|||\nv1|Audit User|<audit@example.invalid>|2000-01-01T00:00:01Z\nv10|||\nv2|Audit User|<audit@example.invalid>|2000-01-01T00:00:02Z\n",
    );
}

#[test]
fn short_objects_subjects_and_peeled_fields_are_preserved() {
    check(
        &repo(),
        &[
            "for-each-ref",
            "refs/tags/v1",
            "--format=%(objectname:short)|%(subject)|%(contents:subject)|%(objecttype)|%(*objectname)|%(*objecttype)",
        ],
        "c70b7a3|Version one|Version one|tag|1d44b211b94a46986e71ab317ee3cd2a0c985c12|commit\n",
    );
}

#[test]
fn tagger_offsets_and_literal_format_fields_in_identity() {
    for (offset, date) in [
        (-330.0, "2000-01-01T05:30:04+05:30"),
        (420.0, "1999-12-31T17:00:04-07:00"),
    ] {
        let fs = repo();
        let oid = git_rust::commands::plumbing::write_tag(
            &fs,
            "/repo/.git",
            &git_rust::models::TagObject {
                object: "8b5b75e5d7aacee99785a5c1f8510a2019e007fe".into(),
                object_type: "commit".into(),
                tag: "offset".into(),
                tagger: git_rust::utils::Author {
                    name: "Tagger %(taggeremail)".into(),
                    email: "tagger@example.invalid".into(),
                    timestamp: 946684804,
                    timezone_offset: offset,
                },
                message: "Tag subject".into(),
                gpgsig: None,
            },
        )
        .unwrap();
        fs.write_str("/repo/.git/refs/tags/offset", &oid);
        check(
            &fs,
            &[
                "for-each-ref",
                "refs/tags/offset",
                "--format=%(taggername)|%(taggeremail)|%(taggerdate:iso-strict)",
            ],
            &format!("Tagger %(taggeremail)|<tagger@example.invalid>|{date}\n"),
        );
    }
}
