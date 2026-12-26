use git_rust::{MemoryFs, execute_git_cli};

fn git(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "", "{args:?}");
    result.stdout
}

fn repository() -> MemoryFs {
    let fs = MemoryFs::new();
    git(&fs, &["init", "-b", "main"]);
    let tree = git_rust::commands::plumbing::write_tree(&fs, "/repo/.git", &[]).unwrap();
    for (name, time, annotated) in [
        ("v0", 0, false),
        ("v1", 1, true),
        ("v10", 2, false),
        ("v2", 2, true),
        ("release", 4, true),
        ("v-café", 4, false),
    ] {
        let author = git_rust::utils::Author {
            name: "Tag Test".into(),
            email: "tag@example.invalid".into(),
            timestamp: 946684800 + time,
            timezone_offset: 0.0,
        };
        let mut oid = git_rust::commands::plumbing::write_commit(
            &fs,
            "/repo/.git",
            &git_rust::models::CommitObject {
                tree: tree.clone(),
                parent: vec![],
                message: name.into(),
                author: author.clone(),
                committer: git_rust::utils::Author {
                    // Annotated tags must sort by tagger date, not target date.
                    timestamp: if annotated {
                        946684900
                    } else {
                        author.timestamp
                    },
                    ..author.clone()
                },
                gpgsig: None,
            },
        )
        .unwrap();
        if annotated {
            oid = git_rust::commands::plumbing::write_tag(
                &fs,
                "/repo/.git",
                &git_rust::models::TagObject {
                    object: oid,
                    object_type: "commit".into(),
                    tag: name.into(),
                    tagger: author,
                    message: name.into(),
                    gpgsig: None,
                },
            )
            .unwrap();
        }
        git(&fs, &["update-ref", &format!("refs/tags/{name}"), &oid]);
    }
    fs
}

// Recorded Git 2.56.1 ordering, with matching names and creator dates.
const BY_NAME: &str = "release\nv-café\nv0\nv1\nv10\nv2\n";
const BY_VERSION: &str = "release\nv-café\nv0\nv1\nv2\nv10\n";
const BY_DATE: &str = "v0\nv1\nv10\nv2\nrelease\nv-café\n";

#[test]
fn tag_sort_accepts_equals_and_separate_keys_in_both_directions() {
    let fs = repository();
    for (key, expected, reverse) in [
        ("refname", BY_NAME, "v2\nv10\nv1\nv0\nv-café\nrelease\n"),
        (
            "version:refname",
            BY_VERSION,
            "v10\nv2\nv1\nv0\nv-café\nrelease\n",
        ),
        (
            "v:refname",
            BY_VERSION,
            "v10\nv2\nv1\nv0\nv-café\nrelease\n",
        ),
        ("creatordate", BY_DATE, "release\nv-café\nv10\nv2\nv1\nv0\n"),
    ] {
        for (key, output) in [(key.to_string(), expected), (format!("-{key}"), reverse)] {
            assert_eq!(
                git(&fs, &["tag", "-l", &format!("--sort={key}")]),
                output,
                "{key}"
            );
            assert_eq!(
                git(&fs, &["tag", "--list", "--sort", &key]),
                output,
                "{key}"
            );
        }
    }
}

#[test]
fn tag_sort_preserves_default_order_and_glob_filters() {
    let fs = repository();
    assert_eq!(git(&fs, &["tag"]), BY_NAME);
    assert_eq!(git(&fs, &["tag", "-l"]), BY_NAME);
    assert_eq!(git(&fs, &["tag", "-l", "--sort=refname"]), BY_NAME);
    assert_eq!(
        git(&fs, &["tag", "-l", "v[0-9]*", "--sort", "v:refname"]),
        "v0\nv1\nv2\nv10\n"
    );
    assert_eq!(
        git(
            &fs,
            &["tag", "-l", "--sort=-version:refname", "v[12]", "release"]
        ),
        "v2\nv1\nrelease\n"
    );
    assert_eq!(
        git(&fs, &["tag", "-l", "--sort=creatordate", "missing*"]),
        ""
    );
    assert_eq!(
        git(&fs, &["tag", "-l", "--sort=-refname", "--sort=creatordate"]),
        "v0\nv1\nv2\nv10\nv-café\nrelease\n"
    );
}
