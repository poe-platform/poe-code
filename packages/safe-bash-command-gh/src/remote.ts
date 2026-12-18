import { handleRemoteCreateMetadataCommand, prepareRemoteProjectChanges } from "./remote-metadata.js";
import { loadGraphqlFields, needsGraphqlField } from "./graphql.js";
import { handleRemoteAdmin } from "./remote-admin.js";
import { handleRemoteProjectCommand } from "./remote-project.js";
import { handleRemoteCryptoCommand } from "./remote-crypto.js";
import { handleRemoteMiscCommand } from "./remote-misc.js";
import { nextHttpPage } from "./http.js";
import { handleRemoteArtifactCommand } from "./remote-assets.js";
import { readFuseFile } from "safe-bash-contracts/filesystem";
import { resolvePath } from "@poe-code/safe-fs/core";
import { getBoolFlag, getIntFlag, getRawStringArrayFlag, getStringArrayFlag, getStringFlag, parseCommandArgs, type FlagSchema } from "./args.js";
import { decodeUtf8, encodeUtf8 } from "./crypto-ssh.js";
import { findGitRoot, parseRepoSpec, readCurrentBranch, resolveRepoFromContext } from "./git-vfs.js";
import { formatCommandOutput } from "./template.js";
import type { ApiHandlerEnv } from "./commands/api.js";
import type { GhBrowserOpener, GhHttpTransport, GhOpenSslProvider } from "./types.js";
import { PR_JSON_FIELDS, CHECK_JSON_FIELDS } from "./commands/pr.js";
import { ISSUE_JSON_FIELDS } from "./commands/issue.js";
import { REPO_JSON_FIELDS } from "./commands/repo.js";
import { RELEASE_JSON_FIELDS, RUN_JSON_FIELDS, WORKFLOW_JSON_FIELDS } from "./commands/release-run-workflow.js";

type Data = Record<string, unknown>;
function object(value: unknown): Data {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid GitHub API object response");
  return value as Data;
}
function records(value: unknown): Data[] {
  if (!Array.isArray(value)) throw new Error("invalid GitHub API list response");
  return value.map(object);
}
function optionalObject(value: unknown): Data { return value == null ? {} : object(value); }
function rename(data: Data, fields: Record<string, string>): Data {
  const result = { ...data };
  for (const [target, source] of Object.entries(fields)) if (source in data) result[target] = data[source];
  return result;
}
function repository(data: Data): Data {
  return { ...rename(data, { id: "node_id", nameWithOwner: "full_name", url: "html_url", isPrivate: "private", isFork: "fork", isArchived: "archived", isTemplate: "is_template", createdAt: "created_at", updatedAt: "updated_at", pushedAt: "pushed_at", homepageUrl: "homepage", diskUsage: "size", forkCount: "forks_count", stargazerCount: "stargazers_count", sshUrl: "ssh_url", hasIssuesEnabled: "has_issues", hasProjectsEnabled: "has_projects", hasWikiEnabled: "has_wiki", hasDiscussionsEnabled: "has_discussions", deleteBranchOnMerge: "delete_branch_on_merge", mergeCommitAllowed: "allow_merge_commit", squashMergeAllowed: "allow_squash_merge", rebaseMergeAllowed: "allow_rebase_merge", licenseInfo: "license" }),
    ...(data.default_branch !== undefined ? { defaultBranchRef: data.default_branch ? { name: data.default_branch } : null } : {}),
    ...(data.visibility !== undefined ? { visibility: String(data.visibility).toUpperCase() } : {}),
    ...(data.language !== undefined ? { primaryLanguage: data.language ? { name: data.language } : null } : {}),
  };
}
function discussion(data: Data): Data {
  const head = optionalObject(data.head);
  const base = optionalObject(data.base);
  return { ...rename(data, { id: "node_id", url: "html_url", author: "user", isDraft: "draft", createdAt: "created_at", updatedAt: "updated_at", closedAt: "closed_at", mergedAt: "merged_at", mergedBy: "merged_by", changedFiles: "changed_files", maintainerCanModify: "maintainer_can_modify", stateReason: "state_reason", reviewRequests: "requested_reviewers" }),
    state: data.merged || data.merged_at || optionalObject(data.pull_request).merged_at ? "MERGED" : String(data.state).toUpperCase(),
    closed: data.state === "closed",
    ...(data.head ? { headRefName: head.ref, headRefOid: head.sha, headRepository: head.repo, headRepositoryOwner: optionalObject(head.repo).owner, baseRefName: base.ref, baseRefOid: base.sha } : {}),
    ...(data.mergeable !== undefined ? { mergeable: data.mergeable === null ? "UNKNOWN" : data.mergeable ? "MERGEABLE" : "CONFLICTING" } : {}),
    ...(data.mergeable_state !== undefined ? { mergeStateStatus: String(data.mergeable_state).toUpperCase() } : {}),
    ...(data.merge_commit_sha !== undefined ? { mergeCommit: data.merge_commit_sha ? { oid: data.merge_commit_sha } : null } : {}),
  };
}

function release(data: Data): Data {
  return { ...rename(data, { id: "node_id", databaseId: "id", tagName: "tag_name", isDraft: "draft", isPrerelease: "prerelease", isImmutable: "immutable", targetCommitish: "target_commitish", createdAt: "created_at", publishedAt: "published_at", apiUrl: "url", url: "html_url", tarballUrl: "tarball_url", zipballUrl: "zipball_url", uploadUrl: "upload_url" }),
    author: data.author ? { id: object(data.author).node_id, login: object(data.author).login } : undefined,
    assets: records(data.assets ?? []).map(asset => ({ id: asset.node_id, name: asset.name, label: asset.label ?? "", size: asset.size, digest: asset.digest ?? null, state: asset.state, contentType: asset.content_type, downloadCount: asset.download_count, createdAt: asset.created_at, updatedAt: asset.updated_at, url: asset.browser_download_url, apiUrl: asset.url })),
  };
}
function run(data: Data): Data {
  return { ...rename(data, { databaseId: "id", displayTitle: "display_title", workflowName: "name", workflowDatabaseId: "workflow_id", headBranch: "head_branch", headSha: "head_sha", attempt: "run_attempt", number: "run_number", createdAt: "created_at", updatedAt: "updated_at", startedAt: "run_started_at", url: "html_url" }), conclusion: data.conclusion ?? "" };
}

const CODESPACE_JSON_FIELDS = ["name", "displayName", "state", "owner", "billableOwner", "location", "repository", "gitStatus", "branch", "devcontainerPath", "machineName", "machineDisplayName", "prebuild", "createdAt", "lastUsedAt", "idleTimeoutMinutes", "retentionPeriodDays", "retentionExpiresAt", "recentFolders", "vscsTarget", "environmentId"];
function codespace(data: Data): Data {
  const git = optionalObject(data.git_status);
  return { ...rename(data, { displayName: "display_name", billableOwner: "billable_owner", devcontainerPath: "devcontainer_path", createdAt: "created_at", lastUsedAt: "last_used_at", idleTimeoutMinutes: "idle_timeout_minutes", retentionExpiresAt: "retention_expires_at", recentFolders: "recent_folders", vscsTarget: "vscs_target", environmentId: "environment_id" }),
    owner: optionalObject(data.owner).login, repository: optionalObject(data.repository).full_name,
    machineName: optionalObject(data.machine).name, machineDisplayName: optionalObject(data.machine).display_name,
    branch: git.ref, gitStatus: { ref: git.ref, hasUnpushedChanges: git.has_unpushed_changes, hasUncommittedChanges: git.has_uncommitted_changes, ahead: git.ahead, behind: git.behind },
    retentionPeriodDays: Number(data.retention_period_minutes ?? 0) / 1440,
  };
}


const SEARCH_JSON_FIELDS: Record<string, readonly string[]> = {
  code: ["path", "repository", "sha", "textMatches", "url"],
  commits: ["author", "commit", "committer", "sha", "id", "parents", "repository", "url"],
  repos: ["createdAt", "defaultBranch", "description", "forksCount", "fullName", "hasDownloads", "hasIssues", "hasPages", "hasProjects", "hasWiki", "homepage", "id", "isArchived", "isDisabled", "isFork", "isPrivate", "language", "license", "name", "openIssuesCount", "owner", "pushedAt", "size", "stargazersCount", "updatedAt", "url", "visibility", "watchersCount"],
  issues: ["assignees", "author", "authorAssociation", "body", "closedAt", "commentsCount", "createdAt", "id", "isLocked", "isPullRequest", "labels", "number", "repository", "state", "title", "updatedAt", "url"],
};
SEARCH_JSON_FIELDS.prs = [...SEARCH_JSON_FIELDS.issues!, "isDraft"];

export async function handleRemoteCommand(
  env: ApiHandlerEnv & { readonly http: GhHttpTransport; readonly openBrowser?: GhBrowserOpener | undefined; readonly openssl?: Partial<GhOpenSslProvider> | undefined },
  command: string,
  rawArgs: readonly string[],
): Promise<number> {
  if (command === "ext") command = "extension";
  const createResult = await handleRemoteCreateMetadataCommand(env, command, rawArgs);
  if (createResult !== undefined) return createResult;
  const cryptoResult = await handleRemoteCryptoCommand(env, command, rawArgs);
  if (cryptoResult !== undefined) return cryptoResult;
  const miscResult = await handleRemoteMiscCommand(env, command, rawArgs);
  if (miscResult !== undefined) return miscResult;
  if (command === "project") return handleRemoteProjectCommand(env, rawArgs);
  const adminResult = await handleRemoteAdmin(env, command, rawArgs);
  if (adminResult !== undefined) return adminResult;
  const artifactResult = await handleRemoteArtifactCommand(env, command, rawArgs);
  if (artifactResult !== undefined) return artifactResult;
  const { context, backend, limits, http, writeOut } = env;
  let sub = rawArgs[0] ?? "";
  if (sub === "ls") sub = "list";
  if (sub === "new" && (command === "pr" || command === "issue")) sub = "create";
  const unsupported = (detail = `${command} ${sub}`): never => { throw new Error(`${detail} is not supported with injected HTTP; use gh api for this operation`); };
  const schemas: FlagSchema[] = [
    ...["visibility", "default-branch", "match-head-commit", "owner", "extension", "match", "updated", "created", "sort", "order", "target", "tag", "commit", "key", "type"].map(long => ({ long, type: "string" as const })),
    { long: "failed", type: "boolean" },
    { short: "L", long: "limit", type: "string" }, { short: "s", long: "state", type: "string" },
    { short: "S", long: "search", type: "string" }, { short: "A", long: "author", type: "string" },
    { short: "a", long: "assignee", type: "string" }, { short: "l", long: "label", type: "string[]" },
    { short: "B", long: "base", type: "string" }, { short: "H", long: "head", type: "string" },
    { short: "d", long: "draft", type: "boolean" }, { short: "c", long: "comments", type: "boolean" },
    ...["merged", "name-only", "patch", "required", "watch", "log", "log-failed", "exit-status", "verbose", "all", "exclude-drafts", "exclude-pre-releases", "yaml", "edit-last", "delete-last", "create-if-none", "force", "public", "private", "approve", "request-changes", "comment", "squash", "rebase", "merge", "auto", "delete-branch", "clobber"].map(long => ({ long, type: "boolean" as const })),
    { short: "b", long: command === "run" ? "branch" : "body", type: "string" },
    { short: "F", long: "body-file", type: "string" },
    ...(["pr", "issue"].includes(command) && ["create", "edit"].includes(sub) ? [
      { short: "a", long: "assignee", type: "string[]" as const }, { short: "r", long: "reviewer", type: "string[]" as const }, { short: "m", long: "milestone", type: "string" as const },
      { long: "remove-milestone", type: "boolean" as const }, ...["add-label", "remove-label", "add-assignee", "remove-assignee", "add-reviewer", "remove-reviewer", "add-project", "remove-project"].map(long => ({ long, type: "string[]" as const })),
    ] : []),
    ...(["pr", "issue"].includes(command) && ["close", "reopen"].includes(sub) ? [{ short: "c", long: "comment", type: "string" as const }, { short: "r", long: "reason", type: "string" as const }] : []),
    ...(command === "pr" && ["merge", "close"].includes(sub) ? [{ short: "d", long: "delete-branch", type: "boolean" as const }] : []),
    ...(["pr", "issue"].includes(command) && sub === "lock" ? [{ short: "r", long: "reason", type: "string" as const }] : []),
    ...(command === "pr" && sub === "merge" ? [
      { short: "m", long: "merge", type: "boolean" as const }, { short: "s", long: "squash", type: "boolean" as const }, { short: "r", long: "rebase", type: "boolean" as const }, { short: "t", long: "subject", type: "string" as const },
      { long: "disable-auto", type: "boolean" as const },
    ] : []),
    ...(command === "pr" && sub === "review" ? [{ short: "a", long: "approve", type: "boolean" as const }, { short: "r", long: "request-changes", type: "boolean" as const }, { short: "c", long: "comment", type: "boolean" as const }] : []),
    ...(command === "pr" && sub === "checks" ? [{ short: "i", long: "interval", type: "string" as const }, { long: "fail-fast", type: "boolean" as const }] : []),
    ...(command === "run" ? [{ short: "w", long: "workflow", type: "string" as const }, { short: "s", long: "status", type: "string" as const }, { short: "u", long: "user", type: "string" as const }, { short: "e", long: "event", type: "string" as const }, { short: "j", long: "job", type: "string" as const }] : []),
    ...(command === "run" && sub === "rerun" ? [{ short: "d", long: "debug", type: "boolean" as const }] : []),
    ...(["create", "edit"].includes(sub) ? [{ short: "t", long: "title", type: "string" as const }] : []),
    ...(command === "workflow" ? [...(sub === "run" ? [{ long: "json", type: "boolean" as const }] : []), { short: "r", long: "ref", type: "string" as const }, { short: "f", long: "raw-field", type: "string[]" as const }, { short: "F", long: "field", type: "string[]" as const }, { short: "y", long: "yaml", type: "boolean" as const }] : []),
    ...(command === "release" ? [{ short: "n", long: "notes", type: "string" as const }, { short: "p", long: "prerelease", type: "boolean" as const }, { long: "latest", type: "boolean" as const }] : []),
    ...(command === "repo" ? [
      ...["internal", "fork", "source", "archived", "no-archived", "enable-issues", "enable-wiki", "enable-projects", "enable-discussions", "enable-auto-merge", "enable-merge-commit", "enable-squash-merge", "enable-rebase-merge", "delete-branch-on-merge", "allow-squash-merge", "allow-rebase-merge", "allow-merge-commit"].map(long => ({ long, type: "boolean" as const })),
      { short: "l", long: "language", type: "string" as const }, { long: "topic", type: "string[]" as const },
      ...(sub === "edit" ? [{ short: "d", long: "description", type: "string" as const }, { short: "h", long: "homepage", type: "string" as const }, { long: "template", type: "boolean" as const }, { long: "add-topic", type: "string[]" as const }, { long: "remove-topic", type: "string[]" as const }] : []),
    ] : []),
    ...(command === "ruleset" ? [{ short: "o", long: "org", type: "string" as const }, { long: "parents", type: "boolean" as const }] : []),
    ...(["codespace", "cs"].includes(command) ? [{ short: "c", long: "codespace", type: "string" as const }] : []),
    ...(command === "gist" ? [{ short: "f", long: "filename", type: "string" as const }, { short: "r", long: "raw", type: "boolean" as const }, { long: "files", type: "boolean" as const }, { long: "secret", type: "boolean" as const }] : []),
    ...(command === "label" ? [{ short: "f", long: "force", type: "boolean" as const },{ short: "c", long: "color", type: "string" as const }, { short: "d", long: "description", type: "string" as const }, { short: "n", long: "name", type: "string" as const }] : []),
    ...(["secret", "variable"].includes(command) ? [{ short: "o", long: "org", type: "string" as const }, { short: "e", long: "env", type: "string" as const }, { short: "a", long: "app", type: "string" as const }] : []),
  ];
  const parsed = parseCommandArgs(rawArgs.slice(1), schemas);
  const flag = (name: string) => getStringFlag(parsed, name);
  const bool = (name: string) => getBoolFlag(parsed, name);
  const operations: Record<string, Record<string, string>> = {
    repo: { view: "", list: "limit visibility public private internal fork source archived no-archived language topic", edit: "description homepage default-branch enable-issues enable-wiki enable-projects enable-discussions delete-branch-on-merge allow-squash-merge allow-rebase-merge allow-merge-commit visibility enable-auto-merge enable-merge-commit enable-squash-merge enable-rebase-merge template add-topic remove-topic", delete: "", archive: "", unarchive: "", rename: "" },
    pr: { create: "title body body-file head base draft", view: "comments", list: "limit state base head label author assignee search draft app", diff: "name-only patch color", checks: "required watch fail-fast interval", comment: "body body-file edit-last delete-last create-if-none", close: "comment delete-branch", reopen: "comment", lock: "reason", unlock: "", review: "approve request-changes comment body body-file", merge: "squash rebase merge auto disable-auto match-head-commit subject body body-file delete-branch", edit: "title body body-file base add-label remove-label add-assignee remove-assignee add-reviewer remove-reviewer milestone remove-milestone add-project remove-project" },
    issue: { view: "comments", list: "limit state label author assignee search", comment: "body body-file edit-last delete-last create-if-none", create: "title body body-file label assignee", edit: "title body body-file add-label remove-label add-assignee remove-assignee milestone remove-milestone add-project remove-project", close: "reason comment", reopen: "comment", lock: "reason", unlock: "" },
    search: { code: "limit owner language filename extension match", issues: "limit state author assignee label owner match visibility updated created sort order", prs: "limit state author assignee label owner match visibility updated created sort order draft merged base head", repos: "limit owner language visibility updated created sort order", commits: "limit author owner sort order" },
    release: { view: "", list: "limit exclude-drafts exclude-pre-releases", create: "title notes body body-file draft prerelease target", edit: "title notes target tag draft prerelease latest", delete: "" },
    run: { view: "log log-failed job verbose exit-status", list: "limit branch status user event workflow commit created", cancel: "", rerun: "failed job debug", delete: "" },
    workflow: { view: "yaml ref", list: "limit all", enable: "", disable: "", run: "ref raw-field field json" },
    gist: { view: "filename raw files", list: "limit public secret", delete: "" }, label: { list: "limit", create: "color description force", edit: "name color description", delete: "" },
    secret: { list: "limit org env app", delete: "org env app", remove: "org env app" },
    variable: { list: "limit org env", get: "org env", set: "body body-file org env visibility", delete: "org env" },
    cache: { list: "limit key ref sort order", delete: "ref all" }, "ssh-key": { list: "limit type", delete: "type" }, "gpg-key": { list: "limit", delete: "" },
    org: { list: "limit" }, ruleset: { list: "limit org parents", view: "org parents" }, codespace: { list: "limit", view: "codespace", delete: "codespace", stop: "codespace" }, cs: { list: "limit", view: "codespace", delete: "codespace", stop: "codespace" },
  };
  if (!(command in operations)) unsupported();
  if (!sub || sub === "help" || sub === "--help" || sub === "-h" || parsed.help) {
    await writeOut(`Usage: gh ${command} <command> [flags]\nRemote commands use the injected GitHub HTTP transport.\n`);
    return 0;
  }
  const operation = operations[command]?.[sub];
  if (operation === undefined) unsupported();
  const outputFlags = ["view", "list", "checks", "get"].includes(sub) || command === "search" ? ["json", "jq", "template"] : [];
  const allowed = new Set(["repo", "help", "yes", ...outputFlags, ...(sub === "view" ? ["web"] : []), ...operation!.split(" ")]);
  for (const name of parsed.flags.keys()) if (!allowed.has(name)) unsupported(`${command} ${sub} --${name}`);
  const jsonFields = command === "search" ? SEARCH_JSON_FIELDS[sub] : command === "pr" ? sub === "checks" ? CHECK_JSON_FIELDS : PR_JSON_FIELDS : command === "issue" ? ISSUE_JSON_FIELDS : command === "repo" ? REPO_JSON_FIELDS : command === "release" ? RELEASE_JSON_FIELDS : command === "run" ? RUN_JSON_FIELDS : command === "workflow" ? WORKFLOW_JSON_FIELDS : undefined;
  if (jsonFields && !(command === "workflow" && sub === "run")) for (const field of flag("json")?.split(",").map(value => value.trim()).filter(Boolean) ?? []) {
    if (!jsonFields.includes(field)) throw new Error(`Unknown JSON field: ${field}`);
  }
  if (command === "ssh-key" && flag("type") !== undefined && !["authentication", "signing"].includes(flag("type")!)) throw new Error("key type must be authentication or signing");
  if (command !== "search" && parsed.positionals.length > 1) throw new Error("too many positional arguments");
  if (parsed.passthrough.length && command !== "search") unsupported(`${command} ${sub} --`);
  let selector = ["codespace", "cs"].includes(command) ? flag("codespace") ?? parsed.positionals[0] : parsed.positionals[0];
  let repoFlag = parsed.repoFlag;
  let host = context.env.GH_HOST ?? backend.defaultHost;
  if ((command === "pr" || command === "issue") && selector?.startsWith("https://")) {
    const url = new URL(selector);
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length !== 4 || !["pull", "issues"].includes(parts[2]!)) throw new Error("invalid issue or pull request URL");
    repoFlag ??= `${url.host}/${parts[0]}/${parts[1]}`;
    selector = parts[3];
  }
  const global = ["search", "gist", "ssh-key", "gpg-key", "org", "codespace", "cs"].includes(command) || command === "repo" && sub === "list" || ["secret", "variable", "ruleset"].includes(command) && Boolean(flag("org"));
  let repoPath = "";
  let repoName = "";
  if (!global) {
    const explicit = (command === "repo" && sub !== "rename" ? selector ?? repoFlag : repoFlag) ?? context.env.GH_REPO;
    if (explicit && !explicit.includes("/")) throw new Error("repository must include OWNER/REPO");
    const coords = await resolveRepoFromContext(context, explicit, host, backend.getActiveUser());
    host = coords.host;
    repoName = `${coords.owner}/${coords.name}`;
    repoPath = `repos/${encodeURIComponent(coords.owner)}/${encodeURIComponent(coords.name)}`;
  } else if (repoFlag) {
    host = parseRepoSpec(repoFlag, host, backend.getActiveUser()).host;
  }
  const baseUrl = host === "github.com" ? "https://api.github.com/" : `https://${host}/api/v3/`;
  let requests = 0;
  const request = async (path: string, method = "GET", body?: unknown, accept = command === "search" && sub === "code" ? "application/vnd.github.text-match+json" : "application/vnd.github+json") => {
    context.signal.throwIfAborted();
    requests++;
    const response = await backend.dispatchHttp({ url: new URL(path, baseUrl).href, method,
      headers: { accept, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body === undefined ? new Uint8Array() : encodeUtf8(JSON.stringify(body)), signal: context.signal,
    }, http, limits);
    context.signal.throwIfAborted();
    if (response.status < 200 || response.status >= 300) throw new Error(`HTTP ${response.status}: ${decodeUtf8(response.body)}`);
    return response;
  };
  const get = async (path: string): Promise<Data> => object(JSON.parse(decodeUtf8((await request(path)).body)));
  const list = async (path: string, key?: string, count = Math.min(getIntFlag(parsed, "limit", command === "run" ? 20 : 30), limits.maxItems), keep?: (item: Data) => boolean): Promise<Data[]> => {
    if (count === 0) return [];
    const first = new URL(path, baseUrl);
    first.searchParams.set("per_page", String(Math.min(count, 100)));
    let next: string | undefined = first.href;
    const seen = new Set<string>();
    const items: Data[] = [];
    while (next && items.length < count) {
      if (seen.has(next)) throw new Error("GitHub pagination repeated a page");
      seen.add(next);
      const response = await request(next);
      const data: unknown = JSON.parse(decodeUtf8(response.body));
      const page = records(key ? object(data)[key] : data);
      items.push(...(keep ? page.filter(keep) : page).slice(0, count - items.length));
      next = nextHttpPage(response.headers, next);
    }
    return items;
  };
  const workflowSelector = async (value: string): Promise<string> => {
    const lower = value.toLowerCase();
    if ([...value].every(char => char >= "0" && char <= "9") || lower.endsWith(".yml") || lower.endsWith(".yaml")) return value;
    let next: string | undefined = `${repoPath}/actions/workflows?per_page=${Math.min(limits.maxItems, 100)}`;
    const seen = new Set<string>();
    const matches: Data[] = [];
    let count = 0;
    while (next) {
      if (seen.has(next)) throw new Error("GitHub pagination repeated a page");
      seen.add(next);
      const response = await request(next);
      const workflows = records(object(JSON.parse(decodeUtf8(response.body))).workflows);
      count += workflows.length;
      next = nextHttpPage(response.headers, new URL(next, baseUrl).href);
      if (count > limits.maxItems || next && count >= limits.maxItems) throw new Error("workflow selection exceeds maxItems");
      matches.push(...workflows.filter(item => String(item.name).toLowerCase() === lower
        && (command === "workflow" && ["enable", "disable"].includes(sub) || item.state === "active")));
    }
    if (!matches.length) throw new Error(`could not find any workflows named ${value}`);
    if (matches.length > 1) throw new Error(`could not resolve to a unique workflow: ${value}`);
    return String(matches[0]!.id);
  };
  const query = (path: string, values: Record<string, string | undefined>) => {
    const url = new URL(path, baseUrl);
    for (const [key, value] of Object.entries(values)) if (value !== undefined) url.searchParams.set(key, value);
    return url.href;
  };
  const emit = async (data: Data | Data[], fields: readonly string[] | undefined, plain: () => string) => {
    if (bool("web")) {
      const url = String(object(data).html_url ?? object(data).url);
      if (!url.startsWith("https://")) throw new Error("GitHub response has no browser URL");
      if (!env.openBrowser) throw new Error("browser opening requires an explicit openBrowser callback");
      await env.openBrowser(url);
      await writeOut(`Opening ${url} in your browser.\n`);
      return;
    }
    await writeOut(await formatCommandOutput({ data, availableFields: fields ?? (Array.isArray(data) ? [...new Set(data.flatMap(item => Object.keys(item)))] : Object.keys(data)),
      jsonFlag: flag("json"), jqFlag: flag("jq"), templateFlag: flag("template"), signal: context.signal, maxOutputBytes: limits.maxOutputBytes }) ?? plain());
  };
  const lines = (items: Data[], render: (item: Data) => string) => items.length ? items.map(render).join("\n") + "\n" : "";
  const bodyText = async () => flag("body-file") === "-" ? env.readStdinText() : flag("body-file") !== undefined ? decodeUtf8(await readFuseFile(context.fs, resolvePath(context.cwd, flag("body-file")!), { signal: context.signal })) : flag("body");
  let reviewBody: string | undefined;
  if (command === "pr" && sub === "review") {
    const modes = ["approve", "request-changes", "comment"].filter(bool);
    if (!modes.length) throw new Error("one of --approve, --request-changes, or --comment is required");
    if (modes.length > 1) throw new Error("--approve, --request-changes, and --comment cannot be combined");
    reviewBody = await bodyText();
    if (!bool("approve") && !reviewBody?.trim()) throw new Error("body cannot be blank for --request-changes or --comment review");
  }
  const mutate = async (path: string, method: string, body?: unknown) => {
    const response = await request(path, method, body);
    if (response.body.length) {
      const value: unknown = JSON.parse(decodeUtf8(response.body));
      const data = Array.isArray(value) || value === null ? {} : object(value);
      if (data.merged === false) throw new Error(String(data.message ?? "pull request was not merged"));
      if (data.html_url) await writeOut(`${data.html_url}\n`);
    }
    return 0;
  };

  if (command === "search") {
    const terms = [...parsed.positionals, ...parsed.passthrough];
    if (sub === "prs" || sub === "issues") terms.push(`is:${sub === "prs" ? "pr" : "issue"}`);
    if (repoFlag) {
      const coords = parseRepoSpec(repoFlag, host, backend.getActiveUser());
      terms.push(`repo:${coords.owner}/${coords.name}`);
    }
    for (const name of ["owner", "author", "assignee", "state", "language", "filename", "extension", "match", "visibility", "updated", "created", "base", "head"]) if (flag(name)) terms.push(`${name === "match" ? "in" : name}:${flag(name)}`);
    for (const value of getStringArrayFlag(parsed, "label")) terms.push(`label:${JSON.stringify(value)}`);
    for (const name of ["draft", "merged"]) if (parsed.flags.has(name)) terms.push(`${bool(name) ? "" : "-"}is:${name}`);
    const endpoint = sub === "repos" ? "repositories" : sub === "prs" ? "issues" : sub;
    const data = await list(query(`search/${endpoint}`, { q: terms.join(" "), sort: flag("sort"), order: flag("order") }), "items");
    const searchUser = (value: unknown) => {
      const user = optionalObject(value);
      return { id: user.node_id ?? "", login: user.node_id ? user.login : `app/${user.login ?? ""}`, type: user.type ?? "", url: user.html_url ?? "", is_bot: !user.node_id };
    };
    const items = data.map(item => {
      if (sub === "issues" || sub === "prs") {
        const parts = String(item.repository_url ?? "").split("/");
        return { ...rename(item, { id: "node_id", url: "html_url", authorAssociation: "author_association", commentsCount: "comments", createdAt: "created_at", updatedAt: "updated_at", closedAt: "closed_at", isLocked: "locked", isDraft: "draft" }),
          author: searchUser(item.user), assignees: records(item.assignees ?? []).map(searchUser),
          state: optionalObject(item.pull_request).merged_at ? "merged" : item.state, isPullRequest: Boolean(item.pull_request),
          closedAt: item.closed_at ?? "0001-01-01T00:00:00Z",
          labels: records(item.labels ?? []).map(label => ({ id: label.node_id, name: label.name, description: label.description ?? "", color: label.color })),
          repository: { name: parts.at(-1), nameWithOwner: parts.slice(-2).join("/") } };
      }
      if (sub === "repos") return { ...rename(item, { id: "node_id", url: "html_url", createdAt: "created_at", updatedAt: "updated_at", pushedAt: "pushed_at", defaultBranch: "default_branch", fullName: "full_name", forksCount: "forks_count", hasDownloads: "has_downloads", hasIssues: "has_issues", hasPages: "has_pages", hasProjects: "has_projects", hasWiki: "has_wiki", isArchived: "archived", isDisabled: "disabled", isFork: "fork", isPrivate: "private", openIssuesCount: "open_issues_count", stargazersCount: "stargazers_count", watchersCount: "watchers_count" }), owner: searchUser(item.owner), description: item.description ?? "", homepage: item.homepage ?? "", language: item.language ?? "", license: { key: optionalObject(item.license).key ?? "", name: optionalObject(item.license).name ?? "", url: optionalObject(item.license).url ?? "" } };
      const repo = optionalObject(item.repository);
      if (sub === "commits") return { ...item, id: item.node_id, url: item.html_url, author: searchUser(item.author), committer: searchUser(item.committer),
        commit: { author: optionalObject(item.commit).author, committer: optionalObject(item.commit).committer, comment_count: optionalObject(item.commit).comment_count, message: optionalObject(item.commit).message, tree: { sha: optionalObject(optionalObject(item.commit).tree).sha } },
        parents: records(item.parents ?? []).map(parent => ({ sha: parent.sha, url: parent.html_url })),
        repository: { description: repo.description ?? "", fullName: repo.full_name, name: repo.name, id: repo.node_id, isFork: repo.fork, isPrivate: repo.private, owner: searchUser(repo.owner), url: repo.html_url } };
      return { path: item.path, sha: item.sha, url: item.html_url,
        repository: { id: repo.node_id, nameWithOwner: repo.full_name, url: repo.html_url, isPrivate: repo.private, isFork: repo.fork },
        textMatches: records(item.text_matches ?? []).map(match => ({ fragment: match.fragment, matches: match.matches, type: match.object_type, property: match.property })) };
    });
    await emit(items, SEARCH_JSON_FIELDS[sub], () => lines(items, item => sub === "code" ? `${optionalObject(item.repository).nameWithOwner ?? ""}:${item.path}` : sub === "repos" ? `${item.fullName}\t${item.description ?? ""}` : sub === "commits" ? `${item.sha}\t${optionalObject(item.commit).message}` : `${item.number}\t${item.state}\t${item.title}`));
    return 0;
  }
  if (command === "repo") {
    if (sub === "view") {
      const data = repository(await get(repoPath));
      const wanted = (flag("json")?.split(",").map(field => field.trim()) ?? []).filter(field => REPO_JSON_FIELDS.includes(field) && needsGraphqlField(field, data));
      Object.assign(data, await loadGraphqlFields(request, host === "github.com" ? "https://api.github.com/graphql" : `https://${host}/api/graphql`, repoName, "repo", undefined, wanted, limits.maxItems));
      await emit(data, REPO_JSON_FIELDS, () => `${data.nameWithOwner}\n${data.description ?? ""}\n${data.url}\n`);
      return 0;
    }
    if (sub === "list") {
      const path = selector ? `users/${encodeURIComponent(selector)}/repos` : "user/repos";
      const data = (await list(query(path, { sort: "updated" }), undefined, undefined, item => {
        const visibility = flag("visibility") ?? ["public", "private", "internal"].find(bool);
        if (visibility && (item.visibility ?? (item.private ? "private" : "public")) !== visibility) return false;
        if (bool("fork") && !item.fork || bool("source") && item.fork) return false;
        if (bool("archived") && !item.archived || bool("no-archived") && item.archived) return false;
        if (flag("language") && String(item.language).toLowerCase() !== flag("language")!.toLowerCase()) return false;
        const topics = Array.isArray(item.topics) ? item.topics : [];
        return getStringArrayFlag(parsed, "topic").every(topic => topics.includes(topic.toLowerCase()));
      })).map(repository);
      for (const item of data) {
        const wanted = (flag("json")?.split(",").map(field => field.trim()) ?? []).filter(field => REPO_JSON_FIELDS.includes(field) && needsGraphqlField(field, item));
        Object.assign(item, await loadGraphqlFields(request, host === "github.com" ? "https://api.github.com/graphql" : `https://${host}/api/graphql`, String(item.nameWithOwner), "repo", undefined, wanted, limits.maxItems));
      }
      await emit(data, REPO_JSON_FIELDS, () => lines(data, item => `${item.nameWithOwner}\t${item.description ?? ""}\t${item.visibility ?? ""}`));
      return 0;
    }
    if (sub === "delete") return mutate(repoPath, "DELETE");
    const patch: Data = {};
    if (sub === "archive" || sub === "unarchive") patch.archived = sub === "archive";
    else if (sub === "rename") { if (!selector) throw new Error("new repository name required"); patch.name = selector; }
    else {
      for (const [name, key] of Object.entries({ description: "description", homepage: "homepage", "default-branch": "default_branch", "enable-issues": "has_issues", "enable-wiki": "has_wiki", "enable-projects": "has_projects", "enable-discussions": "has_discussions", "delete-branch-on-merge": "delete_branch_on_merge", "allow-squash-merge": "allow_squash_merge", "allow-rebase-merge": "allow_rebase_merge", "allow-merge-commit": "allow_merge_commit", "enable-auto-merge": "allow_auto_merge", "enable-merge-commit": "allow_merge_commit", "enable-squash-merge": "allow_squash_merge", "enable-rebase-merge": "allow_rebase_merge", template: "is_template" })) if (parsed.flags.has(name)) patch[key] = name === "description" || name === "homepage" || name === "default-branch" ? flag(name) : bool(name);
      if (flag("visibility")) {
        if (!["public", "private", "internal"].includes(flag("visibility")!)) throw new Error("invalid repository visibility");
        patch.visibility = flag("visibility");
      }
    }
    if (!Object.keys(patch).length && !parsed.flags.has("add-topic") && !parsed.flags.has("remove-topic")) throw new Error("at least one edit flag is required");
    if (Object.keys(patch).length) await mutate(repoPath, "PATCH", patch);
    if (parsed.flags.has("add-topic") || parsed.flags.has("remove-topic")) {
      const data = await get(`${repoPath}/topics`);
      if (!Array.isArray(data.names) || data.names.some(name => typeof name !== "string")) throw new Error("invalid repository topics response");
      const remove = getStringArrayFlag(parsed, "remove-topic").map(topic => topic.toLowerCase());
      const names = [...new Set([...data.names as string[], ...getStringArrayFlag(parsed, "add-topic")].map(topic => topic.toLowerCase()))].filter(topic => !remove.includes(topic));
      await mutate(`${repoPath}/topics`, "PUT", { names });
    }
    return 0;
  }
  if (command === "pr" || command === "issue") {
    const isPr = command === "pr";
    const path = `${repoPath}/${isPr ? "pulls" : "issues"}`;
    const fields = isPr ? PR_JSON_FIELDS : ISSUE_JSON_FIELDS;
    const requested = new Set(flag("json")?.split(",").map(field => field.trim()) ?? []);
    if (bool("comments")) requested.add("comments");
    const enrich = async (raw: Data): Promise<Data> => {
      const data = discussion(raw);
      const wanted = [...requested].filter(field => fields.includes(field) && needsGraphqlField(field, data));
      Object.assign(data, await loadGraphqlFields(request, host === "github.com" ? "https://api.github.com/graphql" : `https://${host}/api/graphql`, repoName, isPr ? "pr" : "issue", Number(raw.number), wanted, limits.maxItems));
      return data;
    };
    if (sub === "list") {
      const useSearch = ["search", "author", "assignee", "label", "draft", "app"].some(name => parsed.flags.has(name)) || flag("state") === "merged";
      let rows: Data[];
      if (useSearch) {
        const terms = [`repo:${repoName}`, `is:${isPr ? "pr" : "issue"}`];
        if (flag("search")) terms.push(flag("search")!);
        if (flag("state") !== "all" && (!flag("search") || flag("state"))) terms.push(`is:${flag("state") ?? "open"}`);
        for (const name of ["author", "assignee", "base", "head", "app"]) if (flag(name)) terms.push(`${name}:${flag(name)}`);
        for (const label of getStringArrayFlag(parsed, "label")) terms.push(`label:${JSON.stringify(label)}`);
        if (parsed.flags.has("draft")) terms.push(`${bool("draft") ? "" : "-"}is:draft`);
        rows = await list(query("search/issues", { q: terms.join(" "), sort: "created", order: "desc" }), "items");
        if (isPr) { const full: Data[] = []; for (const row of rows) full.push(await get(`${path}/${row.number}`)); rows = full; }
      } else {
        rows = await list(query(path, { state: flag("state") ?? "open", base: flag("base"), head: flag("head"), sort: "created", direction: "desc" }), undefined, undefined, isPr ? undefined : row => !row.pull_request);
      }
      const data: Data[] = [];
      for (const row of rows) data.push(await enrich(row));
      await emit(data, fields, () => lines(data, item => `${item.number}\t${item.title}\t${isPr ? `${item.headRefName}\t` : ""}${item.isDraft ? "DRAFT" : item.state}`));
      return 0;
    }
    if (sub === "create") {
      if (!flag("title")) throw new Error("title required");
      if (isPr) {
        if (!flag("head")) throw new Error("head branch required with injected HTTP");
        return mutate(path, "POST", { title: flag("title"), body: await bodyText(), head: flag("head"), base: flag("base") ?? (await get(repoPath)).default_branch, draft: bool("draft") });
      }
      return mutate(path, "POST", { title: flag("title"), body: await bodyText(), labels: getStringArrayFlag(parsed, "label"), assignees: getStringArrayFlag(parsed, "assignee") });
    }
    if (!selector && isPr) { const root = await findGitRoot(context.fs, context.cwd, context.signal); if (root) selector = await readCurrentBranch(context, root, env.git); }
    if (!selector) throw new Error(`${command} number or URL required`);
    let raw: Data | undefined;
    if (isPr && !Number.isSafeInteger(Number(selector))) {
      const matches = await list(query(path, { head: selector.includes(":") ? selector : `${repoName.split("/")[0]}:${selector}`, state: "open" }), undefined, 1);
      raw = matches[0];
      if (!raw) throw new Error(`no pull request found for branch ${selector}`);
      selector = String(raw.number);
    }
    const itemPath = `${path}/${encodeURIComponent(selector)}`;
    const issuePath = `${repoPath}/issues/${encodeURIComponent(selector)}`;
    if (sub === "view") {
      const data = await enrich(raw ?? await get(itemPath));
      await emit(data, fields, () => `${data.title} #${data.number}\n${data.isDraft ? "DRAFT" : data.state}\n\n${data.body || "No description provided."}\n${bool("comments") ? lines(records(data.comments ?? []), item => `${optionalObject(item.author).login} (${item.createdAt}):\n${item.body}\n`) : ""}\n${data.url}\n`);
      return 0;
    }
    if (sub === "diff") {
      if (bool("name-only")) await writeOut(lines(await list(`${itemPath}/files`, undefined, limits.maxItems), item => String(item.filename)));
      else await writeOut(decodeUtf8((await request(itemPath, "GET", undefined, `application/vnd.github.${bool("patch") ? "patch" : "diff"}`)).body));
      return 0;
    }
    if (sub === "checks") {
      raw ??= await get(itemPath);
      const interval = getIntFlag(parsed, "interval", 10);
      if (bool("watch") && (interval < 1 || interval > 2147483)) throw new Error("interval must be between 1 and 2147483 seconds");
      for (;;) {
        const result = await loadGraphqlFields(request, host === "github.com" ? "https://api.github.com/graphql" : `https://${host}/api/graphql`, repoName, "pr", Number(raw.number), ["checks"], limits.maxItems, String(raw.node_id));
        let checks = records(result.checks);
        if (checks.length === 0) throw new Error(`no checks reported on the '${optionalObject(raw.head).ref}' branch`);
        if (bool("required")) {
          checks = checks.filter(check => check.isRequired);
          if (checks.length === 0) throw new Error(`no required checks reported on the '${optionalObject(raw.head).ref}' branch`);
        }
        const rows = checks.map(check => {
          const state = String(check.conclusion || check.status || check.state);
          const workflowRun = optionalObject(optionalObject(check.checkSuite).workflowRun);
          return { name: check.name ?? check.context, state,
            bucket: state === "SUCCESS" ? "pass" : ["NEUTRAL", "SKIPPED"].includes(state) ? "skipping" : state === "CANCELLED" ? "cancel" : ["FAILURE", "ERROR", "TIMED_OUT", "ACTION_REQUIRED"].includes(state) ? "fail" : "pending",
            link: check.detailsUrl ?? check.targetUrl ?? "", startedAt: check.startedAt ?? check.createdAt ?? "", completedAt: check.completedAt ?? "", description: check.description ?? "", event: workflowRun.event ?? "", workflow: optionalObject(workflowRun.workflow).name ?? "" };
        });
        await emit(rows, CHECK_JSON_FIELDS, () => lines(rows, item => `${item.name}\t${item.bucket}\t${item.link}`));
        const failed = rows.some(row => row.bucket === "fail" || row.bucket === "cancel");
        const pending = rows.some(row => row.bucket === "pending");
        if (!bool("watch") || !pending || bool("fail-fast") && failed) return failed ? 1 : pending ? 8 : 0;
        if (requests >= limits.maxHttpRequests) throw new Error("gh HTTP request limit exceeded");
        await new Promise<void>((resolve, reject) => {
          context.signal.throwIfAborted();
          const abort = () => { clearTimeout(timer); reject(context.signal.reason); };
          const timer = setTimeout(() => { context.signal.removeEventListener("abort", abort); resolve(); }, interval * 1000);
          context.signal.addEventListener("abort", abort, { once: true });
        });
      }
    }
    if (sub === "comment") {
      if (bool("edit-last") && bool("delete-last")) throw new Error("--edit-last and --delete-last cannot be combined");
      if (bool("create-if-none") && !bool("edit-last")) throw new Error("--create-if-none requires --edit-last");
      const body = await bodyText();
      if (!bool("delete-last") && body === undefined) throw new Error("comment body required");
      if (bool("edit-last") || bool("delete-last")) {
        const viewer = await get("user");
        const comments = await list(`${issuePath}/comments`, undefined, limits.maxItems + 1);
        if (comments.length > limits.maxItems) throw new Error("comment selection exceeds maxItems");
        const own = comments.filter(comment => optionalObject(comment.user).login === viewer.login).at(-1);
        if (own) return mutate(`${repoPath}/issues/comments/${own.id}`, bool("delete-last") ? "DELETE" : "PATCH", bool("delete-last") ? undefined : { body });
        if (!bool("create-if-none")) throw new Error("no comment by the authenticated user was found");
      }
      return mutate(`${issuePath}/comments`, "POST", { body });
    }
    let deleteBranchPath: string | undefined;
    if (bool("delete-branch")) {
      if (bool("auto") || bool("disable-auto")) throw new Error("branch cleanup requires an immediate merge or close");
      raw ??= await get(itemPath);
      const head = object(raw.head);
      const headRepo = object(head.repo);
      if (headRepo.full_name !== repoName) throw new Error("cannot delete a fork branch through this repository");
      if (head.ref === headRepo.default_branch) throw new Error("cannot delete the default branch");
      if (typeof head.ref !== "string" || !head.ref) throw new Error("head branch missing");
      deleteBranchPath = `${repoPath}/git/refs/heads/${encodeURIComponent(head.ref)}`;
    }
    if (sub === "close" || sub === "reopen") {
      const reason = !isPr && sub === "close" ? flag("reason") : undefined;
      if (reason !== undefined && reason !== "completed" && reason !== "not planned") throw new Error('--reason must be "completed" or "not planned"');
      if (flag("comment") !== undefined) await mutate(`${issuePath}/comments`, "POST", { body: flag("comment") });
      await mutate(itemPath, "PATCH", { state: sub === "close" ? "closed" : "open", ...(reason !== undefined ? { state_reason: reason === "not planned" ? "not_planned" : reason } : {}) });
      if (deleteBranchPath) await mutate(deleteBranchPath, "DELETE");
      return 0;
    }
    if (sub === "lock" || sub === "unlock") return mutate(`${issuePath}/lock`, sub === "lock" ? "PUT" : "DELETE", sub === "lock" && flag("reason") ? { lock_reason: flag("reason") } : undefined);
    if (sub === "review") return mutate(`${itemPath}/reviews`, "POST", { event: bool("approve") ? "APPROVE" : bool("request-changes") ? "REQUEST_CHANGES" : "COMMENT", body: reviewBody });
    if (sub === "merge") {
      if (["squash", "rebase", "merge"].filter(bool).length > 1 || bool("auto") && bool("disable-auto")) throw new Error("conflicting merge options");
      const method = bool("squash") ? "squash" : bool("rebase") ? "rebase" : "merge";
      const body = await bodyText();
      if (bool("auto") || bool("disable-auto")) {
        raw ??= await get(itemPath);
        if (flag("match-head-commit") && optionalObject(raw.head).sha !== flag("match-head-commit")) throw new Error("head commit does not match --match-head-commit");
        if (typeof raw.node_id !== "string") throw new Error("pull request node ID missing");
        const name = bool("auto") ? "enablePullRequestAutoMerge" : "disablePullRequestAutoMerge";
        const input = { pullRequestId: raw.node_id, ...(bool("auto") ? { mergeMethod: method.toUpperCase(), commitHeadline: flag("subject"), commitBody: body } : {}) };
        const result = object(JSON.parse(decodeUtf8((await request(host === "github.com" ? "https://api.github.com/graphql" : `https://${host}/api/graphql`, "POST", { query: `mutation($input:${name[0]!.toUpperCase()}${name.slice(1)}Input!){${name}(input:$input){pullRequest{id}}}`, variables: { input } })).body)));
        if (Array.isArray(result.errors) && result.errors.length) throw new Error(`GraphQL: ${result.errors.map(error => object(error).message).join("; ")}`);
        if (!optionalObject(optionalObject(optionalObject(result.data)[name]).pullRequest).id) throw new Error("GitHub response omitted the merged pull request");
        return 0;
      }
      await mutate(`${itemPath}/merge`, "PUT", { merge_method: method, sha: flag("match-head-commit"), commit_title: flag("subject"), commit_message: body });
      if (deleteBranchPath) await mutate(deleteBranchPath, "DELETE");
      return 0;
    }
    const patch: Data = {};
    if (flag("title") !== undefined) patch.title = flag("title");
    const body = await bodyText(); if (body !== undefined) patch.body = body;
    if (flag("base") !== undefined && isPr) patch.base = flag("base");
    if (flag("milestone") && bool("remove-milestone")) throw new Error("conflicting milestone options");
    if (!Object.keys(patch).length && !["milestone", "remove-milestone", "add-label", "remove-label", "add-assignee", "remove-assignee", "add-reviewer", "remove-reviewer", "add-project", "remove-project"].some(name => parsed.flags.has(name))) throw new Error("at least one edit flag is required");
    let milestone: Data | null | undefined;
    if (flag("milestone") || bool("remove-milestone")) {
      milestone = bool("remove-milestone") ? null : (await list(`${repoPath}/milestones?state=all`, undefined, limits.maxItems)).find(item => item.title === flag("milestone"));
      if (milestone === undefined) throw new Error(`milestone ${flag("milestone")} not found`);
    }
    let updateProjects: ((contentId: string) => Promise<void>) | undefined;
    if (parsed.flags.has("add-project") || parsed.flags.has("remove-project")) {
      raw ??= await get(itemPath);
      if (typeof raw.node_id !== "string" || !raw.node_id) throw new Error("GitHub node ID missing");
      updateProjects = await prepareRemoteProjectChanges(request, host === "github.com" ? "https://api.github.com/graphql" : `https://${host}/api/graphql`, repoName, parsed, limits.maxItems, raw.node_id);
    }
    if (Object.keys(patch).length) await mutate(itemPath, "PATCH", patch);
    if (milestone !== undefined) await mutate(issuePath, "PATCH", { milestone: milestone?.number ?? null });
    const labels = getStringArrayFlag(parsed, "add-label");
    if (labels.length) await mutate(`${issuePath}/labels`, "POST", { labels });
    for (const label of getStringArrayFlag(parsed, "remove-label")) await mutate(`${issuePath}/labels/${encodeURIComponent(label)}`, "DELETE");
    for (const [flagName, method] of [["add-assignee", "POST"], ["remove-assignee", "DELETE"]] as const) {
      let assignees = getStringArrayFlag(parsed, flagName);
      if (assignees.includes("@me")) { const viewer = await get("user"); assignees = assignees.map(value => value === "@me" ? String(viewer.login) : value); }
      if (assignees.length) await mutate(`${issuePath}/assignees`, method, { assignees });
    }
    for (const [flagName, method] of [["add-reviewer", "POST"], ["remove-reviewer", "DELETE"]] as const) {
      const reviewers = getStringArrayFlag(parsed, flagName);
      if (reviewers.length) await mutate(`${itemPath}/requested_reviewers`, method, { reviewers: reviewers.filter(value => !value.includes("/")), team_reviewers: reviewers.filter(value => value.includes("/")).map(value => value.split("/").at(-1)) });
    }
    if (updateProjects) await updateProjects(String(raw!.node_id));
    return 0;
  }
  if (command === "release") {
    const path = `${repoPath}/releases`;
    if (sub === "list") {
      const data = (await list(path, undefined, undefined, item => !(bool("exclude-drafts") && item.draft) && !(bool("exclude-pre-releases") && item.prerelease))).map(release);
      await emit(data, RELEASE_JSON_FIELDS, () => lines(data, item => `${item.name}\t${item.isDraft ? "Draft" : item.isPrerelease ? "Pre-release" : ""}\t${item.tagName}\t${item.publishedAt}`));
      return 0;
    }
    if (sub === "create") {
      if (!selector) throw new Error("release tag required");
      if (parsed.positionals.length > 1) unsupported("release create with assets");
      return mutate(path, "POST", { tag_name: selector, name: flag("title") ?? selector, body: flag("notes") ?? await bodyText(), draft: bool("draft"), prerelease: bool("prerelease"), target_commitish: flag("target") });
    }
    const raw = await get(selector ? `${path}/tags/${encodeURIComponent(selector)}` : `${path}/latest`);
    if (sub === "view") {
      const data = release(raw);
      if (flag("json")?.split(",").includes("isLatest")) data.isLatest = (await get(`${path}/latest`)).id === raw.id;
      await emit(data, RELEASE_JSON_FIELDS, () => `${data.name}\n${data.body ?? ""}\n${data.url}\n`);
      return 0;
    }
    if (sub === "delete") { if (bool("cleanup-tag")) unsupported("release delete --cleanup-tag"); return mutate(`${path}/${raw.id}`, "DELETE"); }
    const patch: Data = {};
    for (const [name, key] of Object.entries({ title: "name", notes: "body", target: "target_commitish", tag: "tag_name" })) if (flag(name) !== undefined) patch[key] = flag(name);
    for (const name of ["draft", "prerelease"]) if (parsed.flags.has(name)) patch[name] = bool(name);
    if (parsed.flags.has("latest")) patch.make_latest = String(bool("latest"));
    return mutate(`${path}/${raw.id}`, "PATCH", patch);
  }
  if (command === "run") {
    let path = `${repoPath}/actions/runs`;
    if (sub === "list") {
      if (flag("workflow")) path = `${repoPath}/actions/workflows/${encodeURIComponent(await workflowSelector(flag("workflow")!))}/runs`;
      const data = (await list(query(path, { branch: flag("branch"), status: flag("status"), actor: flag("user"), event: flag("event"), head_sha: flag("commit"), created: flag("created") }), "workflow_runs")).map(run);
      await emit(data, RUN_JSON_FIELDS, () => lines(data, item => `${item.status}\t${item.conclusion ?? ""}\t${item.displayTitle}\t${item.workflowName}\t${item.headBranch}\t${item.event}\t${item.databaseId}`));
      return 0;
    }
    if (!selector && !flag("job")) throw new Error("run ID required");
    path += `/${encodeURIComponent(selector ?? "")}`;
    if (sub === "cancel") return mutate(`${path}/cancel`, "POST");
    if (sub === "rerun") {
      const rerunPath = flag("job") ? `${repoPath}/actions/jobs/${encodeURIComponent(flag("job")!)}/rerun`
        : `${path}/${bool("failed") ? "rerun-failed-jobs" : "rerun"}`;
      return mutate(rerunPath, "POST", bool("debug") ? { enable_debug_logging: true } : undefined);
    }
    if (sub === "delete") return mutate(path, "DELETE");
    let job: Data | undefined;
    if (flag("job")) { job = await get(`${repoPath}/actions/jobs/${encodeURIComponent(flag("job")!)}`); path = `${repoPath}/actions/runs/${job.run_id}`; }
    const data = run(await get(path));
    const jobs = job ? [job] : await list(`${path}/jobs`, "jobs", limits.maxItems);
    data.jobs = jobs.map(item => rename(item, { databaseId: "id", startedAt: "started_at", completedAt: "completed_at", url: "html_url" }));
    if (bool("log") || bool("log-failed")) {
      for (const item of jobs) if (!bool("log-failed") || item.conclusion === "failure") await writeOut(decodeUtf8((await request(`${repoPath}/actions/jobs/${item.id}/logs`, "GET", undefined, "text/plain")).body));
    } else await emit(data, RUN_JSON_FIELDS, () => `${data.headBranch} ${data.workflowName} · ${data.databaseId}\n${data.status}\t${data.conclusion ?? ""}\n${lines(jobs, item => `${item.name}\t${item.conclusion ?? item.status}`)}${data.url}\n`);
    return bool("exit-status") && data.status === "completed" && data.conclusion !== "success" ? 1 : 0;
  }
  if (command === "workflow") {
    const path = `${repoPath}/actions/workflows`;
    if (sub === "list") {
      const data = (await list(path, "workflows", undefined, item => bool("all") || item.state === "active"));
      await emit(data, WORKFLOW_JSON_FIELDS, () => lines(data, item => `${item.name}\t${item.state}\t${item.id}`));
      return 0;
    }
    if (!selector) throw new Error("workflow ID, name or filename required");
    const itemPath = `${path}/${encodeURIComponent(await workflowSelector(selector))}`;
    if (sub === "enable" || sub === "disable") return mutate(`${itemPath}/${sub}`, "PUT");
    if (sub === "run") {
      const inputs: Data = Object.create(null);
      const inputArgs = parsed;
      for (const name of ["field", "raw-field"]) for (const entry of getRawStringArrayFlag(inputArgs, name)) {
        const index = entry.indexOf("=");
        if (index < 1) throw new Error("workflow inputs must be key=value");
        const value = entry.slice(index + 1);
        inputs[entry.slice(0, index)] = name === "field" && value.startsWith("@") ? decodeUtf8(await readFuseFile(context.fs, resolvePath(context.cwd, value.slice(1)), { signal: context.signal })) : value;
      }
      if (bool("json")) Object.assign(inputs, object(JSON.parse(await env.readStdinText())));
      const ref = getStringFlag(inputArgs, "ref") ?? (await get(repoPath)).default_branch;
      return mutate(`${itemPath}/dispatches`, "POST", { ref, inputs });
    }
    const data = await get(itemPath);
    if (bool("yaml")) {
      const content = await get(query(`${repoPath}/contents/${String(data.path).split("/").map(encodeURIComponent).join("/")}`, { ref: flag("ref") }));
      if (content.encoding !== "base64" || typeof content.content !== "string") throw new Error("unsupported workflow content encoding");
      const binary = atob(content.content.split("\n").join(""));
      await writeOut(decodeUtf8(Uint8Array.from(binary, ch => ch.charCodeAt(0))));
    } else await emit(data, WORKFLOW_JSON_FIELDS, () => `${data.name} - ${data.id}\n${data.path}\n${data.state}\n`);
    return 0;
  }
  if (command === "gist") {
    if (sub === "list") {
      if (bool("public") && bool("secret")) throw new Error("--public and --secret cannot be combined");
      const data = await list("gists", undefined, undefined, item => (!bool("public") || item.public === true) && (!bool("secret") || item.public === false));
      await emit(data, undefined, () => lines(data, item => `${item.id}\t${item.description ?? ""}\t${item.public ? "public" : "secret"}`));
      return 0;
    }
    if (!selector) throw new Error("gist ID required");
    const gistId = selector.startsWith("https://") ? new URL(selector).pathname.split("/").filter(Boolean).at(-1)! : selector;
    const path = `gists/${encodeURIComponent(gistId)}`;
    if (sub === "delete") return mutate(path, "DELETE");
    const data = await get(path);
    const files = object(data.files);
    if (bool("files")) { await writeOut(Object.keys(files).join("\n") + "\n"); return 0; }
    const filename = flag("filename");
    if (filename && !Object.hasOwn(files, filename)) throw new Error(`gist file ${filename} not found`);
    const selected = filename ? [files[filename]] : Object.values(files);
    const contents: string[] = [];
    for (const value of selected) {
      const file = object(value);
      contents.push(file.truncated && typeof file.raw_url === "string" ? decodeUtf8((await request(file.raw_url, "GET", undefined, "text/plain")).body) : String(file.content ?? ""));
    }
    await emit(data, undefined, () => contents.join("\n") + "\n");
    return 0;
  }
  if (command === "org" || command === "ssh-key" || command === "gpg-key" || command === "codespace" || command === "cs") {
    const path = `user/${command === "org" ? "orgs" : command === "ssh-key" ? flag("type") === "signing" ? "ssh_signing_keys" : "keys" : command === "gpg-key" ? "gpg_keys" : "codespaces"}`;
    if (sub === "list") {
      const rows = await list(path, path.endsWith("codespaces") ? "codespaces" : undefined);
      const data = ["codespace", "cs"].includes(command) ? rows.map(codespace) : rows;
      await emit(data, ["codespace", "cs"].includes(command) ? CODESPACE_JSON_FIELDS : undefined, () => lines(data, item => `${item.login ?? item.name ?? item.title ?? item.id}\t${item.key ?? item.state ?? ""}`));
      return 0;
    }
    if (!selector) throw new Error("ID required");
    if (sub === "delete" || sub === "stop") return mutate(`${path}/${encodeURIComponent(selector)}${sub === "stop" ? "/stop" : ""}`, sub === "delete" ? "DELETE" : "POST");
    const data = codespace(await get(`${path}/${encodeURIComponent(selector)}`));
    await emit(data, CODESPACE_JSON_FIELDS, () => `${data.name}\t${data.state}\n`);
    return 0;
  }
  if (command === "label") {
    const path = `${repoPath}/labels`;
    if (sub === "list") {
      const data = (await list(path)).map(item => ({ ...item, id: item.node_id, isDefault: item.default }));
      await emit(data, ["id", "name", "color", "description", "isDefault"], () => lines(data, item => `${item.name}\t${item.description ?? ""}\t#${item.color}`));
      return 0;
    }
    if (!selector) throw new Error("label name required");
    if (sub === "delete") return mutate(`${path}/${encodeURIComponent(selector)}`, "DELETE");
    let create = sub === "create";
    if (create && bool("force")) {
      const labels = await list(path, undefined, limits.maxItems + 1);
      if (labels.length > limits.maxItems) throw new Error("label selection exceeds maxItems");
      create = !labels.some(label => String(label.name).toLowerCase() === selector!.toLowerCase());
    }
    return mutate(create ? path : `${path}/${encodeURIComponent(selector)}`, create ? "POST" : "PATCH", { ...(create ? { name: selector } : { new_name: flag("name") }), color: flag("color"), description: flag("description") });
  }
  if (command === "secret" || command === "variable") {
    const resource = command === "secret" ? "secrets" : "variables";
    const path = flag("org") ? `orgs/${encodeURIComponent(flag("org")!)}/actions/${resource}` : flag("env") ? `${repoPath}/environments/${encodeURIComponent(flag("env")!)}/${resource}` : `${repoPath}/${flag("app") ?? "actions"}/${resource}`;
    if (sub === "list") {
      const data = (await list(path, resource)).map(item => rename(item, { updatedAt: "updated_at", createdAt: "created_at" }));
      await emit(data, undefined, () => lines(data, item => `${item.name}\t${command === "variable" ? `${item.value}\t` : ""}${item.updatedAt}`));
      return 0;
    }
    if (!selector) throw new Error(`${command} name required`);
    const itemPath = `${path}/${encodeURIComponent(selector)}`;
    if (sub === "delete" || sub === "remove") return mutate(itemPath, "DELETE");
    if (sub === "get") { const data = await get(itemPath); await emit(data, undefined, () => `${data.value}\n`); return 0; }
    const value = await bodyText() ?? await env.readStdinText();
    return mutate(path, "POST", { name: selector, value, ...(flag("visibility") ? { visibility: flag("visibility") } : {}) });
  }
  if (command === "cache") {
    const path = `${repoPath}/actions/caches`;
    if (sub === "delete") {
      if (bool("all")) {
        if (selector) throw new Error("cache ID or key cannot be combined with --all");
        const caches = await list(query(path, { ref: flag("ref") }), "actions_caches", limits.maxItems + 1);
        if (caches.length > limits.maxItems) throw new Error("cache deletion exceeds maxItems; increase the limit before deleting all caches");
        for (const cache of caches) await mutate(`${path}/${encodeURIComponent(String(cache.id))}`, "DELETE");
        return 0;
      }
      if (!selector) throw new Error("cache ID or key required");
      return mutate(Number.isSafeInteger(Number(selector)) ? `${path}/${selector}` : query(path, { key: selector, ref: flag("ref") }), "DELETE");
    }
    const data = (await list(query(path, { key: flag("key"), ref: flag("ref"), sort: flag("sort"), direction: flag("order") }), "actions_caches")).map(item => rename(item, { sizeInBytes: "size_in_bytes", createdAt: "created_at", lastAccessedAt: "last_accessed_at" }));
    await emit(data, undefined, () => lines(data, item => `${item.id}\t${item.key}\t${item.sizeInBytes}\t${item.ref}`));
    return 0;
  }
  if (command === "ruleset") {
    const path = flag("org") ? `orgs/${encodeURIComponent(flag("org")!)}/rulesets` : `${repoPath}/rulesets`;
    if (sub === "list") { const data = await list(query(path, { includes_parents: String(getBoolFlag(parsed, "parents", true)) })); await emit(data, undefined, () => lines(data, item => `${item.id}\t${item.name}\t${item.enforcement}`)); }
    else { if (!selector) throw new Error("ruleset ID required"); const data = await get(query(`${path}/${encodeURIComponent(selector)}`, { includes_parents: String(getBoolFlag(parsed, "parents", true)) })); data.html_url = optionalObject(optionalObject(data._links).html).href; await emit(data, undefined, () => `${data.name}\n${JSON.stringify(data.rules, null, 2)}\n`); }
    return 0;
  }
  return unsupported();
}
