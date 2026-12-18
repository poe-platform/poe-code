use git_rust::{MemoryFs, MockHttpServer, execute_git_cli_with_input, version};

#[test]
fn version_aliases_work_without_a_repository() {
    let fs = MemoryFs::new();
    let http = MockHttpServer::new();
    for arg in ["--version", "version", "-v"] {
        let result = execute_git_cli_with_input(&fs, "/", &[arg], &http, &[]);
        assert_eq!(result.exit_code, 0, "{arg}: {}", result.stderr);
        assert_eq!(
            result.stdout,
            format!("git version {}\n", version()),
            "{arg}"
        );
        assert_eq!(result.stderr, "", "{arg}");
        assert!(!result.needs_stdin, "{arg}");
    }
}

#[test]
fn unknown_command_still_fails() {
    let result = execute_git_cli_with_input(
        &MemoryFs::new(),
        "/",
        &["not-a-command"],
        &MockHttpServer::new(),
        &[],
    );
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "");
    assert_eq!(
        result.stderr,
        "git: 'not-a-command' is not a git command.\n"
    );
}
