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
fn refs_head() {
    check(
        &repo(),
        &["show-ref", "--head"],
        0,
        "8b5b75e5d7aacee99785a5c1f8510a2019e007fe HEAD\n0ac99014f511d548a45fd3bee179c83b662992d5 refs/heads/feature\n8b5b75e5d7aacee99785a5c1f8510a2019e007fe refs/heads/main\nd4909798724d4c4dac6fd3c02aa3e2a705d5e8d8 refs/tags/release\n8b5b75e5d7aacee99785a5c1f8510a2019e007fe refs/tags/v-café\n4e7386e3ea098b02ea094e946e455cd121e1bc59 refs/tags/v0\nc70b7a3871c28d883642bfc919a8d7adc2ea7d27 refs/tags/v1\nc73aaa60615131c8a3f3921046142b2161c487c7 refs/tags/v10\n2494bdd145abf30804dfbcc03cd78677800eebe6 refs/tags/v2\n",
    );
}

#[test]
fn show_ref_head_heads() {
    check(
        &repo(),
        &["show-ref", "--head", "--heads"],
        0,
        "8b5b75e5d7aacee99785a5c1f8510a2019e007fe HEAD\n0ac99014f511d548a45fd3bee179c83b662992d5 refs/heads/feature\n8b5b75e5d7aacee99785a5c1f8510a2019e007fe refs/heads/main\n",
    );
}

#[test]
fn show_ref_head_tags() {
    check(
        &repo(),
        &["show-ref", "--head", "--tags"],
        0,
        "8b5b75e5d7aacee99785a5c1f8510a2019e007fe HEAD\nd4909798724d4c4dac6fd3c02aa3e2a705d5e8d8 refs/tags/release\n8b5b75e5d7aacee99785a5c1f8510a2019e007fe refs/tags/v-café\n4e7386e3ea098b02ea094e946e455cd121e1bc59 refs/tags/v0\nc70b7a3871c28d883642bfc919a8d7adc2ea7d27 refs/tags/v1\nc73aaa60615131c8a3f3921046142b2161c487c7 refs/tags/v10\n2494bdd145abf30804dfbcc03cd78677800eebe6 refs/tags/v2\n",
    );
}

#[test]
fn show_ref_head_hash() {
    check(
        &repo(),
        &["show-ref", "--head", "--hash"],
        0,
        "8b5b75e5d7aacee99785a5c1f8510a2019e007fe\n0ac99014f511d548a45fd3bee179c83b662992d5\n8b5b75e5d7aacee99785a5c1f8510a2019e007fe\nd4909798724d4c4dac6fd3c02aa3e2a705d5e8d8\n8b5b75e5d7aacee99785a5c1f8510a2019e007fe\n4e7386e3ea098b02ea094e946e455cd121e1bc59\nc70b7a3871c28d883642bfc919a8d7adc2ea7d27\nc73aaa60615131c8a3f3921046142b2161c487c7\n2494bdd145abf30804dfbcc03cd78677800eebe6\n",
    );
}

#[test]
fn show_ref_head_dereference() {
    check(
        &repo(),
        &["show-ref", "--head", "--dereference"],
        0,
        "8b5b75e5d7aacee99785a5c1f8510a2019e007fe HEAD\n0ac99014f511d548a45fd3bee179c83b662992d5 refs/heads/feature\n8b5b75e5d7aacee99785a5c1f8510a2019e007fe refs/heads/main\nd4909798724d4c4dac6fd3c02aa3e2a705d5e8d8 refs/tags/release\n8b5b75e5d7aacee99785a5c1f8510a2019e007fe refs/tags/release^{}\n8b5b75e5d7aacee99785a5c1f8510a2019e007fe refs/tags/v-café\n4e7386e3ea098b02ea094e946e455cd121e1bc59 refs/tags/v0\nc70b7a3871c28d883642bfc919a8d7adc2ea7d27 refs/tags/v1\n1d44b211b94a46986e71ab317ee3cd2a0c985c12 refs/tags/v1^{}\nc73aaa60615131c8a3f3921046142b2161c487c7 refs/tags/v10\n2494bdd145abf30804dfbcc03cd78677800eebe6 refs/tags/v2\nc73aaa60615131c8a3f3921046142b2161c487c7 refs/tags/v2^{}\n",
    );
}

#[test]
fn refs() {
    check(
        &repo(),
        &["show-ref"],
        0,
        "0ac99014f511d548a45fd3bee179c83b662992d5 refs/heads/feature\n8b5b75e5d7aacee99785a5c1f8510a2019e007fe refs/heads/main\nd4909798724d4c4dac6fd3c02aa3e2a705d5e8d8 refs/tags/release\n8b5b75e5d7aacee99785a5c1f8510a2019e007fe refs/tags/v-café\n4e7386e3ea098b02ea094e946e455cd121e1bc59 refs/tags/v0\nc70b7a3871c28d883642bfc919a8d7adc2ea7d27 refs/tags/v1\nc73aaa60615131c8a3f3921046142b2161c487c7 refs/tags/v10\n2494bdd145abf30804dfbcc03cd78677800eebe6 refs/tags/v2\n",
    );
}

#[test]
fn refs_tags() {
    check(
        &repo(),
        &["show-ref", "--tags", "-d"],
        0,
        "d4909798724d4c4dac6fd3c02aa3e2a705d5e8d8 refs/tags/release\n8b5b75e5d7aacee99785a5c1f8510a2019e007fe refs/tags/release^{}\n8b5b75e5d7aacee99785a5c1f8510a2019e007fe refs/tags/v-café\n4e7386e3ea098b02ea094e946e455cd121e1bc59 refs/tags/v0\nc70b7a3871c28d883642bfc919a8d7adc2ea7d27 refs/tags/v1\n1d44b211b94a46986e71ab317ee3cd2a0c985c12 refs/tags/v1^{}\nc73aaa60615131c8a3f3921046142b2161c487c7 refs/tags/v10\n2494bdd145abf30804dfbcc03cd78677800eebe6 refs/tags/v2\nc73aaa60615131c8a3f3921046142b2161c487c7 refs/tags/v2^{}\n",
    );
}

#[test]
fn show_ref_head_quiet() {
    check(&repo(), &["show-ref", "--head", "--quiet"], 0, "");
}

#[test]
fn show_ref_verify_head() {
    check(
        &repo(),
        &["show-ref", "--verify", "HEAD"],
        0,
        "8b5b75e5d7aacee99785a5c1f8510a2019e007fe HEAD\n",
    );
}

#[test]
fn pattern_filters_normal_refs() {
    let fs = repo();
    fs.write_str("/repo/.git/HEAD", "ref: refs/heads/main\n");
    check(
        &fs,
        &["show-ref", "--head", "main"],
        0,
        "8b5b75e5d7aacee99785a5c1f8510a2019e007fe HEAD\n8b5b75e5d7aacee99785a5c1f8510a2019e007fe refs/heads/main\n",
    );
}

#[test]
fn head_counts_as_a_match() {
    let fs = repo();
    fs.write_str("/repo/.git/HEAD", "ref: refs/heads/main\n");
    check(
        &fs,
        &["show-ref", "--head", "absent"],
        0,
        "8b5b75e5d7aacee99785a5c1f8510a2019e007fe HEAD\n",
    );
}

#[test]
fn quiet_head_counts_as_a_match() {
    let fs = repo();
    fs.write_str("/repo/.git/HEAD", "ref: refs/heads/main\n");
    check(&fs, &["show-ref", "--head", "-q", "absent"], 0, "");
}

#[test]
fn without_head_no_matches_fail() {
    let fs = repo();
    fs.write_str("/repo/.git/HEAD", "ref: refs/heads/main\n");
    check(&fs, &["show-ref", "absent"], 1, "");
}

#[test]
fn detached_head() {
    let fs = repo();
    fs.write_str(
        "/repo/.git/HEAD",
        "4e7386e3ea098b02ea094e946e455cd121e1bc59\n",
    );
    check(
        &fs,
        &["show-ref", "--head", "--heads"],
        0,
        "4e7386e3ea098b02ea094e946e455cd121e1bc59 HEAD\n0ac99014f511d548a45fd3bee179c83b662992d5 refs/heads/feature\n8b5b75e5d7aacee99785a5c1f8510a2019e007fe refs/heads/main\n",
    );
}

#[test]
fn detached_head_hash() {
    let fs = repo();
    fs.write_str(
        "/repo/.git/HEAD",
        "4e7386e3ea098b02ea094e946e455cd121e1bc59\n",
    );
    check(
        &fs,
        &["show-ref", "--head", "-s", "absent"],
        0,
        "4e7386e3ea098b02ea094e946e455cd121e1bc59\n",
    );
}

#[test]
fn unborn_head_preserves_refs() {
    let fs = repo();
    fs.write_str("/repo/.git/HEAD", "ref: refs/heads/unborn\n");
    check(
        &fs,
        &["show-ref", "--head", "main"],
        0,
        "8b5b75e5d7aacee99785a5c1f8510a2019e007fe refs/heads/main\n",
    );
}

#[test]
fn unborn_head_no_matches_fail() {
    let fs = repo();
    fs.write_str("/repo/.git/HEAD", "ref: refs/heads/unborn\n");
    check(&fs, &["show-ref", "--head", "-q", "absent"], 1, "");
}
