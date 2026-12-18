use std::sync::atomic::{AtomicUsize, Ordering};

use git_rust::http::{GitHttpRequest, GitHttpResponse, HttpClient};
use git_rust::{GitError, MemoryFs, execute_git_cli_with_http};

#[derive(Default)]
struct RefusingTransport(AtomicUsize);

impl HttpClient for RefusingTransport {
    fn request(&self, _request: GitHttpRequest) -> Result<GitHttpResponse, GitError> {
        self.0.fetch_add(1, Ordering::Relaxed);
        Err(GitError::http(403, "Forbidden", "transport refused"))
    }
}

fn repository(fs: &MemoryFs, gitdir: &str, branch: &str, oid: &str) {
    fs.write_str(
        &format!("{gitdir}/HEAD"),
        &format!("ref: refs/heads/{branch}\n"),
    );
    fs.write_str(
        &format!("{gitdir}/refs/heads/{branch}"),
        &format!("{oid}\n"),
    );
}

#[test]
fn missing_remote_fails_without_local_refs_or_transport() {
    let fs = MemoryFs::new();
    repository(&fs, "/repo/.git", "main", &"a".repeat(40));
    fs.mkdir("/repo/not-a-repo").unwrap();
    for target in [
        "missing-remote",
        "origin",
        "./missing",
        "/missing",
        "not-a-repo",
    ] {
        let http = RefusingTransport::default();
        let result = execute_git_cli_with_http(&fs, "/repo", &["ls-remote", target], &http);
        assert_eq!(result.exit_code, 128, "{target}: {result:?}");
        assert!(result.stdout.is_empty(), "{target}: {result:?}");
        assert!(!result.stderr.is_empty());
        assert_eq!(http.0.load(Ordering::Relaxed), 0, "{target}");
    }
}

#[test]
fn explicit_local_targets_return_only_the_selected_repository_refs() {
    let fs = MemoryFs::new();
    let local_oid = "a".repeat(40);
    let remote_oid = "b".repeat(40);
    repository(&fs, "/repo/.git", "main", &local_oid);
    repository(&fs, "/repo/other/.git", "remote", &remote_oid);
    repository(&fs, "/bare", "remote", &remote_oid);
    fs.write_str("/repo/.git/config", "[remote \"origin\"]\nurl = other\n");
    let http = RefusingTransport::default();
    for target in [
        "other",
        "./other",
        "/repo/other",
        "file:///repo/other",
        "origin",
        "/bare",
    ] {
        let result = execute_git_cli_with_http(&fs, "/repo", &["ls-remote", target], &http);
        assert_eq!(result.exit_code, 0, "{target}: {result:?}");
        assert_eq!(
            result.stdout,
            format!("{remote_oid}\tHEAD\n{remote_oid}\trefs/heads/remote\n"),
            "{target}"
        );
    }
    let result = execute_git_cli_with_http(&fs, "/repo", &["ls-remote", "."], &http);
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        result.stdout,
        format!("{local_oid}\tHEAD\n{local_oid}\trefs/heads/main\n")
    );
    assert_eq!(http.0.load(Ordering::Relaxed), 0);
}

#[test]
fn transport_refusal_is_returned_once_without_local_refs() {
    let fs = MemoryFs::new();
    repository(&fs, "/repo/.git", "main", &"a".repeat(40));
    fs.write_str(
        "/repo/.git/config",
        "[remote \"origin\"]\nurl = https://example.invalid/repo.git\n",
    );
    for target in ["origin", "https://example.invalid/repo.git"] {
        let http = RefusingTransport::default();
        let result = execute_git_cli_with_http(&fs, "/repo", &["ls-remote", target], &http);
        assert_eq!(result.exit_code, 128, "{target}: {result:?}");
        assert!(result.stdout.is_empty(), "{result:?}");
        assert!(result.stderr.contains("403"), "{result:?}");
        assert_eq!(http.0.load(Ordering::Relaxed), 1);
    }
}
