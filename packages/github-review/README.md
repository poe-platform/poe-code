# GitHub Review

Build a pull-request review workflow without scattering GitHub CLI invocations and response parsing throughout it. GitHub Review provides SDK operations for reading review context and publishing feedback through an authenticated `gh` installation.

Use it beneath a human review tool or agent reviewer. Your application decides what to say and when to publish; the SDK handles the GitHub operations and validates their inputs.

```mermaid
flowchart LR
    Need["Your review workflow requests PR context"] --> Work["Read or publish through authenticated gh"]
    Work --> Result["Pull-request data or posted review feedback"]
```

## GitHub CLI authentication

Every live operation shells out to `gh`; authenticate the GitHub CLI before calling the SDK:

```sh
gh auth login
gh auth status
```

For non-interactive CI, provide a token for `gh`, for example `GH_TOKEN`, with access to the repository and the review operations being performed. The SDK does not parse token environment variables itself: authentication remains the responsibility of `gh` and its configured environment.

In a managed agent session, check the effective network and approval policy before
starting PR work. Authentication and workspace write access do not guarantee
GitHub connectivity. Run a fresh `gh pr view PR_URL --json headRefOid,mergeable,statusCheckRollup`
query to verify access to the current head, conflicts, and CI. If sandbox network
access is blocked, request approval for that exact read-only query only when the
active policy permits it; a reviewer denial leaves verification blocked. Preserve
the transport error and denial instead of reporting cached data as current.
The SDK cannot change the host policy or grant escalation. For the supported
Codex approval path and host-policy recovery, see the
[agent-spawn guidance](../agent-spawn/README.md#spawn-modes).

## Exports

- `parseGitHubPullRequestRef(prUrl)` and `canonicalPullRequestUrl(prUrl)` parse pull request URLs.
- `filesystemSafeNamePart(value)` normalizes GitHub-derived names for local artifact paths.
- `defaultCommandRunner`, `ghPrView`, `ghPrDiff`, `ghApiJson`, and `ghApiPaginatedJsonArray` are the injectable `gh` execution primitives.
- `fetchPullRequestMetadata`, `fetchPullRequestDetails`, `fetchPullRequestDiff`, `fetchPullRequestComments`, and `fetchPullRequestReviews` read pull request data through `gh pr view` and `gh pr diff`.
- `fetchPullRequestReviewComments` reads inline review comments through paginated `gh api`; `fetchPullRequestReviewActivity` combines these with conversation comments, submitted reviews, and review-thread data when supported by the installed `gh` version.
- `fetchReviewHistory({ username, repos, since, maxComments, onRateLimit })` asynchronously yields normalized authored inline comments, submitted review bodies, and pull request conversation comments for profile ingest.
- `parseReviewDiff(diff)` exposes right-side `reviewableLines` and `validateInlineComments(comments, context)` rejects invalid inline targets.
- `submitPullRequestReview`, `editPullRequestReviewComment`, and `deletePullRequestReviewComment` write live GitHub review data through `gh api`.
- `GitHubRateLimitError` and `parseGitHubApiResponse` support rate-aware callers handling GitHub API responses.

## Configuration Options

This package reads no config files. Live calls accept injectable runner and pagination/rate-limit options documented below.

## Testing and embedding

All functions that invoke `gh` accept a `runner` option, enabling tests and hosts to inject command execution without invoking a real CLI:

```ts
import { fetchPullRequestMetadata, type CommandRunner } from "github-review";

const runner: CommandRunner = (_command, _args) => ({
  code: 0,
  stdout: JSON.stringify({ number: 123, title: "Review me" }),
  stderr: ""
});

const pullRequest = fetchPullRequestMetadata("https://github.com/acme/widgets/pull/123", {
  runner
});
```

Review-history ingest uses `gh api --include` to parse GitHub pagination and rate-limit headers. When remaining API requests fall to ten or fewer, it calls `onRateLimit` when provided and throws `GitHubRateLimitError` with a resumable endpoint and partial-result count so callers can stop and resume cleanly.

## Validation

- PR references are normalized to canonical GitHub PR URLs before `gh` commands run.
- Inline comments are validated against parsed reviewable lines; ambiguous deleted-line targets require an explicit right-side selection.
- Valid whitespace in diff paths is preserved when comments are submitted or edited.
- Review-history ingest deduplicates repositories case-insensitively and rejects malformed GitHub timestamps.
- Review comment bodies are normalized and validated before submission or edit API calls.
