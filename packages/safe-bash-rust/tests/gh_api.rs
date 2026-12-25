use safe_bash_rust::Shell;
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

struct AllocationSpy;
thread_local! {
    static ALLOCATED: Cell<Option<usize>> = const { Cell::new(None) };
}

fn observe(size: usize) {
    ALLOCATED.with(|bytes| {
        if let Some(total) = bytes.get() {
            bytes.set(Some(total + size));
        }
    });
}

unsafe impl GlobalAlloc for AllocationSpy {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        observe(layout.size());
        unsafe { System.alloc(layout) }
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        observe(layout.size());
        unsafe { System.alloc_zeroed(layout) }
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        observe(size);
        unsafe { System.realloc(ptr, layout, size) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static ALLOCATOR: AllocationSpy = AllocationSpy;

const USER: &str = "{\n  \"login\": \"octocat\",\n  \"id\": 1,\n  \"name\": \"The Octocat\",\n  \"email\": \"octocat@github.com\",\n  \"bio\": \"GitHub mascot\",\n  \"company\": \"@github\",\n  \"type\": \"User\"\n}\n";

#[test]
fn api_preserves_user_repository_and_mutation_responses() {
    let (mut shell, _) = Shell::with_memory_fs();
    for script in [
        "gh repo create acme/api --private --description 'API fixture'",
        "gh issue create -R acme/api --title Bug --body 'issue body'",
        "gh pr create -R acme/api --title Fix --body 'PR body'",
        "gh release create v1 -R acme/api --title First --notes 'release body'",
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{script}"
        );
    }
    for (script, expected) in [
        ("gh api user", USER),
        ("gh api", USER),
        ("gh api /user --jq .login", "octocat\n"),
        (
            "gh api repos/acme/api",
            "{\n  \"id\": 100,\n  \"name\": \"api\",\n  \"full_name\": \"acme/api\",\n  \"private\": true,\n  \"description\": \"API fixture\",\n  \"default_branch\": \"main\",\n  \"owner\": {\n    \"login\": \"acme\"\n  }\n}\n",
        ),
        (
            "gh api repos/acme/api/issues",
            "[\n  {\n    \"number\": 1,\n    \"title\": \"Bug\",\n    \"state\": \"open\"\n  }\n]\n",
        ),
        (
            "gh api repos/acme/api/pulls",
            "[\n  {\n    \"number\": 2,\n    \"title\": \"Fix\",\n    \"state\": \"open\"\n  }\n]\n",
        ),
        (
            "gh api repos/acme/api/releases",
            "[\n  {\n    \"tagName\": \"v1\",\n    \"tag_name\": \"v1\",\n    \"name\": \"First\",\n    \"body\": \"release body\",\n    \"isDraft\": false,\n    \"isPrerelease\": false\n  }\n]\n",
        ),
        ("gh api repos/missing/repo", "{}\n"),
        ("gh api repos/acme", "{}\n"),
        ("gh api unknown", "{\n  \"data\": {}\n}\n"),
        (
            "gh issue close 1 -R acme/api >/dev/null; gh api repos/acme/api/issues --jq '.[0].state'",
            "closed\n",
        ),
        (
            "gh issue view 1 -R acme/api --json body --jq .body",
            "issue body\n",
        ),
        (
            "gh auth login --user alice >/dev/null; gh api user --jq .login",
            "alice\n",
        ),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{script}"
        );
    }
}

#[test]
#[ignore = "on-demand allocation comparison; run with --ignored --nocapture"]
fn api_user_allocations_do_not_depend_on_retained_bodies() {
    let mut measurements = Vec::new();
    for body_bytes in [0, 1024 * 1024] {
        let (mut shell, _) = Shell::with_memory_fs();
        let body = "x".repeat(body_bytes);
        for number in 1..=8 {
            let result = shell.exec(&format!("gh issue create -R octocat/Hello-World --title fixture-{number} --body '{body}'")).unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            let result = shell
                .exec(&format!(
                    "gh issue view {number} -R octocat/Hello-World --json body --jq .body"
                ))
                .unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert_eq!(result.stdout, format!("{body}\n"));
        }
        let warmup = shell.exec("gh api user").unwrap();
        assert_eq!(
            (
                warmup.exit_code,
                warmup.stdout.as_str(),
                warmup.stderr.as_str()
            ),
            (0, USER, "")
        );
        let mut samples = Vec::new();
        for _ in 0..3 {
            ALLOCATED.with(|bytes| bytes.set(Some(0)));
            let result = shell.exec("gh api user");
            samples.push(ALLOCATED.with(|bytes| bytes.replace(None).unwrap()));
            let result = result.unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, USER, "")
            );
        }
        eprintln!(
            "retained body bytes={}: allocated bytes per user read={samples:?}",
            body_bytes * 8
        );
        measurements.push(samples);
    }
    assert_eq!(
        measurements[0], measurements[1],
        "unrelated bodies changed user-read allocations"
    );
}
