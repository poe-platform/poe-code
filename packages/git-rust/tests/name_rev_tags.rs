use git_rust::{MemoryFs, execute_git_cli};
use std::io::Read;

fn repository() -> MemoryFs {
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

fn run(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "", "{args:?}");
    result.stdout
}

#[test]
fn recorded_tag_names_exclude_branches_and_resolve_to_the_input() {
    let fs = repository();
    // Recorded with native Git 2.56.1 on this fixture.
    for (rev, expected) in [
        ("HEAD", "release^0"),
        ("HEAD^2", "release^2"),
        ("HEAD~3", "v0"),
    ] {
        assert_eq!(
            run(&fs, &["name-rev", "--name-only", "--tags", rev]),
            format!("{expected}\n")
        );
        assert_eq!(
            run(&fs, &["name-rev", "--tags", rev]),
            format!("{rev} tags/{expected}\n")
        );
        assert_eq!(
            run(&fs, &["rev-parse", expected]),
            run(&fs, &["rev-parse", rev])
        );
    }
    assert_eq!(run(&fs, &["cat-file", "-t", "v1"]), "tag\n");
    assert_eq!(
        run(&fs, &["cat-file", "-p", "v1"]),
        "object 1d44b211b94a46986e71ab317ee3cd2a0c985c12\ntype commit\ntag v1\ntagger Audit User <audit@example.invalid> 946684801 +0000\n\nVersion one\n\nDetails line one\nDetails line two\n"
    );
}

#[test]
fn no_tags_does_not_fall_back_to_branches() {
    let fs = repository();
    for tag in ["release", "v-café", "v0", "v1", "v10", "v2"] {
        run(&fs, &["tag", "-d", tag]);
    }
    assert_eq!(
        run(&fs, &["name-rev", "--tags", "--name-only", "HEAD"]),
        "undefined\n"
    );
    assert_eq!(run(&fs, &["name-rev", "--name-only", "HEAD"]), "main\n");
}

#[test]
fn annotated_tag_objects_and_tag_only_ancestors_roundtrip() {
    let fs = repository();
    for tag in ["v-café", "v0", "v1", "v10", "v2"] {
        run(&fs, &["tag", "-d", tag]);
    }
    for (rev, expected) in [
        ("release", "release"),
        ("HEAD^", "release~1"),
        ("HEAD^2~1", "release~3"),
    ] {
        assert_eq!(
            run(&fs, &["name-rev", "--tags", "--name-only", rev]),
            format!("{expected}\n")
        );
        assert_eq!(
            run(&fs, &["rev-parse", expected]),
            run(&fs, &["rev-parse", rev])
        );
    }
}
