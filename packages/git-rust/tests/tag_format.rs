use git_rust::{MemoryFs, execute_git_cli};
use std::io::Read;

// Repository and expected results recorded with Git 2.56.1, LC_ALL=C, TZ=UTC.
// These tests need no native Git executable.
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

fn check(args: &[&str], expected: &str) {
    let fs = repo();
    let before = fs.read("/repo/.git/refs/tags/v1").unwrap();
    let result = execute_git_cli(&fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, expected);
    assert_eq!(fs.read("/repo/.git/refs/tags/v1").unwrap(), before);
}

#[test]
fn tags() {
    check(&["tag", "-l"], "release\nv-café\nv0\nv1\nv10\nv2\n");
}

#[test]
fn tag_format_types() {
    check(
        &[
            "tag",
            "-l",
            "--format=%(refname:short)|%(objecttype)|%(*objecttype)",
        ],
        "release|tag|commit\nv-café|commit|\nv0|commit|\nv1|tag|commit\nv10|commit|\nv2|tag|commit\n",
    );
}

#[test]
fn tag_format_names() {
    check(
        &[
            "tag",
            "-l",
            "--format=%(refname)|%(objectname)|%(*objectname)",
        ],
        "refs/tags/release|d4909798724d4c4dac6fd3c02aa3e2a705d5e8d8|8b5b75e5d7aacee99785a5c1f8510a2019e007fe\nrefs/tags/v-café|8b5b75e5d7aacee99785a5c1f8510a2019e007fe|\nrefs/tags/v0|4e7386e3ea098b02ea094e946e455cd121e1bc59|\nrefs/tags/v1|c70b7a3871c28d883642bfc919a8d7adc2ea7d27|1d44b211b94a46986e71ab317ee3cd2a0c985c12\nrefs/tags/v10|c73aaa60615131c8a3f3921046142b2161c487c7|\nrefs/tags/v2|2494bdd145abf30804dfbcc03cd78677800eebe6|c73aaa60615131c8a3f3921046142b2161c487c7\n",
    );
}

#[test]
fn tag_format_subjects() {
    check(
        &["tag", "-l", "--format=%(refname:short)|%(contents:subject)"],
        "release|Release subject\nv-café|merge subject\nv0|initial subject\nv1|Version one\nv10|third subject\nv2|Version two\n",
    );
}

#[test]
fn tag_format_tagger() {
    check(
        &[
            "tag",
            "-l",
            "--format=%(refname:short)|%(taggername)|%(taggeremail)|%(taggerdate:iso-strict)",
        ],
        "release|Audit User|<audit@example.invalid>|2000-01-01T00:00:04Z\nv-café|||\nv0|||\nv1|Audit User|<audit@example.invalid>|2000-01-01T00:00:01Z\nv10|||\nv2|Audit User|<audit@example.invalid>|2000-01-01T00:00:02Z\n",
    );
}

#[test]
fn tag_format_contents() {
    check(
        &["tag", "-l", "--format=%(refname:short)%00%(contents)%00"],
        "release\0Release subject\n\0\nv-café\0merge subject\n\0\nv0\0initial subject\n\0\nv1\0Version one\n\nDetails line one\nDetails line two\n\0\nv10\0third subject\n\0\nv2\0Version two\n\0\n",
    );
}

#[test]
fn tag_pattern() {
    check(&["tag", "-l", "v*"], "v-café\nv0\nv1\nv10\nv2\n");
}

#[test]
fn format_alone_separate_and_empty() {
    check(
        &["tag", "-l", "--format", "%(subject)", "v1"],
        "Version one\n",
    );
    check(&["tag", "-l", "--format=", "v1"], "\n");
    check(
        &["tag", "--format=%(refname:short)"],
        "release\nv-café\nv0\nv1\nv10\nv2\n",
    );
    check(
        &[
            "tag",
            "-l",
            "--format=%%|%09|%0a|café|%(refname:short)",
            "v1",
        ],
        "%|\t|\n|café|v1\n",
    );
}

#[test]
fn format_does_not_turn_tag_creation_into_listing() {
    for options in [vec!["--format=%(subject)"], vec!["--format", "%(subject)"]] {
        let fs = repo();
        let mut args = vec!["tag"];
        args.extend(options);
        args.push("new-tag");
        let result = execute_git_cli(&fs, "/repo", &args);
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, "");
        assert_eq!(
            fs.read_str("/repo/.git/refs/tags/new-tag").unwrap().trim(),
            "8b5b75e5d7aacee99785a5c1f8510a2019e007fe"
        );
    }
}

#[test]
fn invalid_formats_fail_even_without_matching_tags() {
    for format in ["%(no-such-field)", "%(refname", "%(contents:unsupported)"] {
        let result = execute_git_cli(
            &repo(),
            "/repo",
            &["tag", "-l", &format!("--format={format}"), "absent*"],
        );
        assert_eq!(result.exit_code, 128, "{format}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty());
    }
    let result = execute_git_cli(&repo(), "/repo", &["tag", "-l", "--format"]);
    assert_eq!(result.exit_code, 129);
}

#[test]
fn hexadecimal_separators_preserve_non_utf8_bytes() {
    let result = execute_git_cli(
        &repo(),
        "/repo",
        &["tag", "-l", "--format=%(refname:short)%ff%00", "v1"],
    );
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stdout_bytes.unwrap(), b"v1\xff\0\n");
}

#[test]
fn tagger_date_uses_the_recorded_offset_and_contents_are_not_reinterpreted() {
    let fs = repo();
    let oid = git_rust::commands::plumbing::write_tag(
        &fs,
        "/repo/.git",
        &git_rust::models::TagObject {
            object: "8b5b75e5d7aacee99785a5c1f8510a2019e007fe".into(),
            object_type: "commit".into(),
            tag: "offset".into(),
            tagger: git_rust::utils::Author {
                name: "Tagger".into(),
                email: "tagger@example.invalid".into(),
                timestamp: 946684804,
                timezone_offset: -330.0,
            },
            message: "First %(objectname)\nsecond %00\n\nBody\n\n".into(),
            gpgsig: None,
        },
    )
    .unwrap();
    fs.write_str("/repo/.git/refs/tags/offset", &oid);
    let result = execute_git_cli(
        &fs,
        "/repo",
        &[
            "tag",
            "-l",
            "--format=%(taggerdate:iso-strict)|%(subject)|%(contents)",
            "offset",
        ],
    );
    assert_eq!(result.exit_code, 0);
    assert_eq!(
        result.stdout,
        "2000-01-01T05:30:04+05:30|First %(objectname) second %00|First %(objectname)\nsecond %00\n\nBody\n\n\n"
    );
}
