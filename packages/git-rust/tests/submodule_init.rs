use git_rust::http::{GitHttpRequest, GitHttpResponse, HttpClient};
use git_rust::{
    GitConfigManager, GitError, GitIndexManager, MemoryFs, execute_git_cli_with_http, init,
    set_config,
};

const GITDIR: &str = "/repo/.git";

struct NoTransport;
impl HttpClient for NoTransport {
    fn request(&self, _: GitHttpRequest) -> Result<GitHttpResponse, GitError> {
        panic!("submodule init must not use transport");
    }
}

fn setup() -> MemoryFs {
    let fs = MemoryFs::new();
    init(&fs, Some("/repo"), None, false, None).unwrap();
    fs.write_str(
        "/repo/.gitmodules",
        "[submodule \"library\"]\n\tpath = lib\n\turl = /vendor/lib\n\
         [submodule \"second\"]\n\tpath = deps/second\n\turl = https://example.invalid/second\n\
         [submodule \"untracked\"]\n\tpath = untracked\n\turl = /vendor/untracked\n",
    );
    let mut stat = fs.lstat("/repo").unwrap();
    stat.mode = 0o160000;
    GitIndexManager::acquire(&fs, GITDIR, |index| {
        for path in ["lib", "deps/second"] {
            // No commit objects or submodule directories exist: init only registers URLs.
            index.insert(path, Some(&stat), &"1".repeat(40), 0);
        }
        Ok(())
    })
    .unwrap();
    fs
}

fn snapshot(
    fs: &MemoryFs,
    exclude_config: bool,
) -> Vec<(String, Option<Vec<u8>>, git_rust::fs::FileStat)> {
    fs.list_paths_under("/repo")
        .into_iter()
        .filter(|path| !exclude_config || path != "/repo/.git/config")
        .map(|path| (path.clone(), fs.read(&path), fs.lstat(&path).unwrap()))
        .collect()
}

#[test]
fn init_registers_only_selected_gitlinks_without_transport_or_checkout() {
    let fs = setup();
    let before = snapshot(&fs, true);
    let result =
        execute_git_cli_with_http(&fs, "/repo", &["submodule", "init", "lib"], &NoTransport);
    assert_eq!(result.exit_code, 0, "{result:?}");
    let config = GitConfigManager::get(&fs, GITDIR);
    assert_eq!(
        config.get_str("submodule.library.url").as_deref(),
        Some("/vendor/lib")
    );
    assert_eq!(config.get_str("submodule.second.url"), None);
    assert_eq!(config.get_str("submodule.untracked.url"), None);
    assert_eq!(snapshot(&fs, true), before);

    let initialized = snapshot(&fs, false);
    let result =
        execute_git_cli_with_http(&fs, "/repo", &["submodule", "init", "lib"], &NoTransport);
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(snapshot(&fs, false), initialized);
}

#[test]
fn init_preserves_custom_urls_and_initializes_all_recorded_submodules() {
    let fs = setup();
    set_config(
        &fs,
        GITDIR,
        "submodule.library.url",
        Some("/custom/lib"),
        false,
    )
    .unwrap();
    let before = snapshot(&fs, true);
    let result = execute_git_cli_with_http(&fs, "/repo", &["submodule", "init"], &NoTransport);
    assert_eq!(result.exit_code, 0, "{result:?}");
    let config = GitConfigManager::get(&fs, GITDIR);
    assert_eq!(
        config.get_str("submodule.library.url").as_deref(),
        Some("/custom/lib")
    );
    assert_eq!(
        config.get_str("submodule.second.url").as_deref(),
        Some("https://example.invalid/second")
    );
    assert_eq!(config.get_str("submodule.untracked.url"), None);
    assert_eq!(snapshot(&fs, true), before);
}

#[test]
fn init_selects_paths_relative_to_the_current_directory() {
    let fs = setup();
    fs.mkdir("/repo/deps").unwrap();
    let result = execute_git_cli_with_http(
        &fs,
        "/repo/deps",
        &["submodule", "init", "second"],
        &NoTransport,
    );
    assert_eq!(result.exit_code, 0, "{result:?}");
    let config = GitConfigManager::get(&fs, GITDIR);
    assert_eq!(
        config.get_str("submodule.second.url").as_deref(),
        Some("https://example.invalid/second")
    );
    assert_eq!(config.get_str("submodule.library.url"), None);
}

#[test]
fn init_rejects_invalid_index_without_writing_config() {
    let fs = setup();
    fs.write_str("/repo/.git/index", "invalid index");
    let before = snapshot(&fs, false);
    let result = execute_git_cli_with_http(&fs, "/repo", &["submodule", "init"], &NoTransport);
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert_eq!(snapshot(&fs, false), before);
}

#[test]
fn init_ignores_regular_files_and_unmerged_gitlinks() {
    let fs = setup();
    GitIndexManager::acquire(&fs, GITDIR, |index| {
        index.insert("lib", None, &"2".repeat(40), 0);
        index.delete("deps/second");
        let mut stat = fs.lstat("/repo").unwrap();
        stat.mode = 0o160000;
        index.insert("deps/second", Some(&stat), &"3".repeat(40), 2);
        Ok(())
    })
    .unwrap();
    let before = snapshot(&fs, false);
    let result = execute_git_cli_with_http(&fs, "/repo", &["submodule", "init"], &NoTransport);
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(snapshot(&fs, false), before);
}

#[test]
fn missing_url_fails_before_saving_partial_registration() {
    let fs = setup();
    fs.write_str("/repo/.gitmodules", "[submodule \"library\"]\npath = lib\nurl = /vendor/lib\n[submodule \"second\"]\npath = deps/second\n");
    let before = snapshot(&fs, false);
    let result = execute_git_cli_with_http(&fs, "/repo", &["submodule", "init"], &NoTransport);
    assert_eq!(result.exit_code, 128, "{result:?}");
    assert!(
        result
            .stderr
            .contains("No url found for submodule path 'deps/second'")
    );
    assert_eq!(snapshot(&fs, false), before);
}
