use git_rust::{MemoryFs, execute_git_cli};
use std::io::Read;

// Repository and outputs recorded with native Git. No native Git runs in tests.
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

fn check(fs: &MemoryFs, args: &[&str], status: i32, expected: &str) {
    let paths = [
        "alpha.txt",
        "feature.txt",
        ".git/HEAD",
        ".git/refs/heads/main",
        ".git/refs/tags/v1",
    ];
    let before = paths.map(|path| fs.read(&format!("/repo/{path}")));
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, status, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "", "{args:?}");
    assert_eq!(result.stdout, expected, "{args:?}");
    assert_eq!(paths.map(|path| fs.read(&format!("/repo/{path}"))), before);
}

#[test]
fn annotated_tags_expand_peeled_names_without_replacing_tag_ids() {
    check(
        &repo(),
        &[
            "for-each-ref",
            "--sort=refname",
            "--format=%(refname)|%(objecttype)|%(objectname)|%(*objectname)",
        ],
        0,
        "refs/heads/feature|commit|0ac99014f511d548a45fd3bee179c83b662992d5|\nrefs/heads/main|commit|8b5b75e5d7aacee99785a5c1f8510a2019e007fe|\nrefs/tags/release|tag|d4909798724d4c4dac6fd3c02aa3e2a705d5e8d8|8b5b75e5d7aacee99785a5c1f8510a2019e007fe\nrefs/tags/v-café|commit|8b5b75e5d7aacee99785a5c1f8510a2019e007fe|\nrefs/tags/v0|commit|4e7386e3ea098b02ea094e946e455cd121e1bc59|\nrefs/tags/v1|tag|c70b7a3871c28d883642bfc919a8d7adc2ea7d27|1d44b211b94a46986e71ab317ee3cd2a0c985c12\nrefs/tags/v10|commit|c73aaa60615131c8a3f3921046142b2161c487c7|\nrefs/tags/v2|tag|2494bdd145abf30804dfbcc03cd78677800eebe6|c73aaa60615131c8a3f3921046142b2161c487c7\n",
    );
}

#[test]
fn annotated_tags_expand_peeled_types_and_other_refs_are_empty() {
    check(
        &repo(),
        &[
            "for-each-ref",
            "--format=%(refname:short)|%(objecttype)|%(*objecttype)",
        ],
        0,
        "feature|commit|\nmain|commit|\nrelease|tag|commit\nv-café|commit|\nv0|commit|\nv1|tag|commit\nv10|commit|\nv2|tag|commit\n",
    );
}

#[test]
fn peeled_name_alone() {
    check(
        &repo(),
        &["for-each-ref", "refs/tags/v1", "--format=%(*objectname)"],
        0,
        "1d44b211b94a46986e71ab317ee3cd2a0c985c12\n",
    );
}

#[test]
fn ordinary_object_names_are_preserved() {
    check(
        &repo(),
        &["for-each-ref", "--format=%(objectname)"],
        0,
        "0ac99014f511d548a45fd3bee179c83b662992d5\n8b5b75e5d7aacee99785a5c1f8510a2019e007fe\nd4909798724d4c4dac6fd3c02aa3e2a705d5e8d8\n8b5b75e5d7aacee99785a5c1f8510a2019e007fe\n4e7386e3ea098b02ea094e946e455cd121e1bc59\nc70b7a3871c28d883642bfc919a8d7adc2ea7d27\nc73aaa60615131c8a3f3921046142b2161c487c7\n2494bdd145abf30804dfbcc03cd78677800eebe6\n",
    );
}

#[test]
fn ordinary_object_types_are_preserved() {
    check(
        &repo(),
        &["for-each-ref", "--format=%(objecttype)"],
        0,
        "commit\ncommit\ntag\ncommit\ncommit\ntag\ncommit\ntag\n",
    );
}
