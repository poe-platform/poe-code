use mcp_protocol_rust::json::{self, Limits};
use tiny_mcp_client_rust::{client::ClientState, retries::RetryState};

#[test]
fn invalid_skill_manifests_and_missing_cache_metadata_are_rejected() {
    let invalid = json::parse(br#"{"skills":[{"uri":"skill://demo/SKILL.md","frontmatter":{"name":"demo","description":"Demo"},"resources":[]}]}"#, Limits::default()).unwrap();
    assert!(
        ClientState::default()
            .validate_result("skills/list", &invalid)
            .is_err()
    );
    let complete = json::parse(
        br#"{"resultType":"complete","skills":[]}"#,
        Limits::default(),
    )
    .unwrap();
    let capabilities = json::parse(b"{}", Limits::default()).unwrap();
    assert!(
        RetryState::new("skills/list".into(), None)
            .process_result(complete, &capabilities, &[], false)
            .is_err()
    );
}
