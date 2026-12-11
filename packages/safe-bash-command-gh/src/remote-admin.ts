import { readFuseFile } from "safe-bash-contracts/filesystem";
import { resolvePath } from "@poe-code/safe-fs/core";
import { getBoolFlag, getStringFlag, parseCommandArgs, type FlagSchema } from "./args.js";
import { decodeUtf8, encodeUtf8 } from "./crypto-ssh.js";
import { findGitRoot, parseRepoSpec, readCurrentBranch, resolveRepoFromContext } from "./git-vfs.js";
import { nextHttpPage } from "./http.js";
import { loadGraphqlFields } from "./graphql.js";
import { PR_JSON_FIELDS } from "./commands/pr.js";
import { ISSUE_JSON_FIELDS } from "./commands/issue.js";
import { formatCommandOutput } from "./template.js";
import type { ApiHandlerEnv } from "./commands/api.js";
import type { GhHttpTransport } from "./types.js";

type Data = Record<string, unknown>;
function object(value: unknown): Data {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid GitHub API object response");
  return value as Data;
}
function items(value: unknown): Data[] {
  if (!Array.isArray(value)) throw new Error("invalid GitHub API list response");
  return value.map(object);
}
function required(value: unknown, description: string): string {
  if (typeof value !== "string" || !value) throw new Error(`${description} required`);
  return value;
}

export async function handleRemoteAdmin(
  env: ApiHandlerEnv & { readonly http: GhHttpTransport },
  command: string,
  rawArgs: readonly string[],
): Promise<number | undefined> {
  const sub = rawArgs[0] === "new" ? "create" : rawArgs[0] ?? "";
  const owned: Record<string, readonly string[]> = {
    repo: ["create", "fork", "sync", "deploy-key", "autolink", "credits", "gitignore", "license"],
    pr: ["ready", "status", "update-branch", "revert"],
    issue: ["delete", "pin", "unpin", "transfer", "develop", "status"],
  };
  if (!owned[command]?.includes(sub)) return undefined;
  const { context, backend, limits, writeOut } = env;
  const nested = command === "repo" && ["deploy-key", "autolink", "gitignore", "license"].includes(sub);
  const action = nested && rawArgs[1] && !rawArgs[1].startsWith("-") ? rawArgs[1] === "ls" ? "list" : rawArgs[1] : "list";
  const schemas: FlagSchema[] = [];
  const strings = (entries: string[]) => { for (const entry of entries) { const [long, short] = entry.split(":"); schemas.push({ long: long!, short, type: "string" }); } };
  const booleans = (entries: string[]) => { for (const entry of entries) { const [long, short] = entry.split(":"); schemas.push({ long: long!, short, type: "boolean" }); } };
  if (command === "repo") {
    if (sub === "create") {
      strings(["description:d", "homepage:h", "source:s", "remote:r", "template:p", "gitignore:g", "license:l", "team:t"]);
      booleans(["public", "private", "internal", "push", "clone:c", "add-readme", "disable-issues", "disable-wiki", "include-all-branches"]);
    } else if (sub === "fork") { strings(["org", "fork-name", "remote-name"]); booleans(["clone", "remote", "default-branch-only"]); }
    else if (sub === "sync") { strings(["branch:b", "source:s"]); booleans(["force"]); }
    else if (sub === "deploy-key" && action === "add") { strings(["title:t"]); booleans(["allow-write:w"]); }
    else if (sub === "autolink" && action === "create") booleans(["numeric:n"]);
  } else if (command === "pr") {
    if (sub === "ready") booleans(["undo"]);
    if (sub === "update-branch") booleans(["rebase"]);
    if (sub === "status") booleans(["conflict-status:c"]);
    if (sub === "revert") { strings(["title:t", "body:b", "body-file:F"]); booleans(["draft:d"]); }
  } else if (sub === "develop") { strings(["name:n", "base:b"]); booleans(["checkout:c", "list:l"]); }
  const parsed = parseCommandArgs(rawArgs.slice(nested && rawArgs[1] && !rawArgs[1].startsWith("-") ? 2 : 1), schemas);
  const flag = (name: string) => getStringFlag(parsed, name);
  const bool = (name: string) => getBoolFlag(parsed, name);
  const unsupported = (detail: string): never => { throw new Error(`${command} ${sub} ${detail} is not supported with injected HTTP`); };
  const output = sub === "status" || ["deploy-key", "autolink"].includes(sub) && ["list", "get", "view"].includes(action);
  const allowed = new Set(["repo", "help", "yes", ...schemas.map(schema => schema.long), ...(output ? ["json", "jq", "template"] : [])]);
  for (const name of parsed.flags.keys()) if (!allowed.has(name)) unsupported(`--${name}`);
  if (parsed.help) { await writeOut(`Usage: gh ${command} ${sub} ${nested ? "<command> " : ""}[flags]\n`); return 0; }
  if (parsed.passthrough.length || parsed.positionals.length > (sub === "transfer" || sub === "autolink" && action === "create" ? 2 : 1)) throw new Error("too many positional arguments");
  if ((sub === "status" || nested && action === "list") && parsed.positionals.length) throw new Error("too many positional arguments");
  if (bool("clone") || bool("push") || bool("checkout") || command === "repo" && sub === "fork" && (bool("remote") || flag("remote-name")) || command === "repo" && sub === "create" && (flag("source") || flag("remote"))) unsupported("local Git operations");
  if (nested && !({ "deploy-key": ["list", "add", "delete"], autolink: ["list", "get", "view", "create", "delete"], gitignore: ["list", "view"], license: ["list", "view"] }[sub]?.includes(action))) throw new Error(`unknown command ${action} for gh repo ${sub}`);

  let host = context.env.GH_HOST ?? backend.defaultHost;
  let selector = parsed.positionals[0];
  let repoFlag = parsed.repoFlag;
  if (command !== "repo" && selector?.startsWith("https://")) {
    const url = new URL(selector);
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length !== 4 || parts[2] !== (command === "pr" ? "pull" : "issues")) throw new Error("invalid issue or pull request URL");
    repoFlag ??= `${url.host}/${parts[0]}/${parts[1]}`;
    selector = parts[3];
  }
  let repoName = "";
  let repoPath = "";
  if (!(command === "repo" && ["create", "gitignore", "license"].includes(sub))) {
    const explicit = (command === "repo" && ["fork", "sync", "credits"].includes(sub) ? selector ?? repoFlag : repoFlag) ?? context.env.GH_REPO;
    if (explicit && !explicit.includes("/")) throw new Error("repository must include OWNER/REPO");
    const coords = await resolveRepoFromContext(context, explicit, host, backend.getActiveUser());
    host = coords.host;
    repoName = coords.nameWithOwner;
    repoPath = `repos/${encodeURIComponent(coords.owner)}/${encodeURIComponent(coords.name)}`;
  } else if (command === "repo" && sub === "create" && selector?.includes("/")) host = parseRepoSpec(selector, host).host;
  const base = host === "github.com" ? "https://api.github.com/" : `https://${host}/api/v3/`;
  const graphqlEndpoint = host === "github.com" ? "https://api.github.com/graphql" : `https://${host}/api/graphql`;
  const request = async (path: string, method = "GET", data?: unknown) => {
    context.signal.throwIfAborted();
    const response = await backend.dispatchHttp({ url: new URL(path, base).href, method, headers: { accept: "application/vnd.github+json", ...(data === undefined ? {} : { "content-type": "application/json" }) }, body: data === undefined ? new Uint8Array() : encodeUtf8(JSON.stringify(data)), signal: context.signal }, env.http, limits);
    context.signal.throwIfAborted();
    if (response.status < 200 || response.status >= 300) throw new Error(`HTTP ${response.status}: ${decodeUtf8(response.body)}`);
    return response;
  };
  const get = async (path: string): Promise<Data> => object(JSON.parse(decodeUtf8((await request(path)).body)));
  const list = async (path: string, key?: string): Promise<Data[]> => {
    const first = new URL(path, base);
    first.searchParams.set("per_page", String(Math.min(100, limits.maxItems)));
    let next: string | undefined = first.href;
    const seen = new Set<string>();
    const result: Data[] = [];
    while (next && result.length < limits.maxItems) {
      if (seen.has(next)) throw new Error("GitHub pagination repeated a page");
      seen.add(next);
      const response = await request(next);
      const data: unknown = JSON.parse(decodeUtf8(response.body));
      result.push(...items(key ? object(data)[key] : data).slice(0, limits.maxItems - result.length));
      next = nextHttpPage(response.headers, next);
    }
    return result;
  };
  const graphql = async (query: string, variables: Data): Promise<Data> => {
    const result = object(JSON.parse(decodeUtf8((await request(graphqlEndpoint, "POST", { query, variables })).body)));
    if (Array.isArray(result.errors) && result.errors.length) throw new Error(`GraphQL: ${result.errors.map(error => object(error).message).join("; ")}`);
    return object(result.data);
  };
  const mutation = async (name: string, input: Data, selection: string): Promise<Data> => object((await graphql(`mutation($input:${name[0]!.toUpperCase()}${name.slice(1)}Input!){${name}(input:$input){${selection}}}`, { input }))[name]);
  const emit = async (data: unknown, fields: readonly string[], plain: string) => writeOut(await formatCommandOutput({ data, availableFields: fields, jsonFlag: flag("json"), jqFlag: flag("jq"), templateFlag: flag("template"), signal: context.signal, maxOutputBytes: limits.maxOutputBytes }) ?? plain);
  const lines = (rows: readonly string[]) => rows.length ? rows.join("\n") + "\n" : "";

  if (command === "repo") {
    if (sub === "create") {
      const name = required(selector, "repository name");
      const user = await get("user");
      const viewer = required(user.login, "GitHub user login");
      const coords = parseRepoSpec(name, host, viewer);
      const visibility = ["public", "private", "internal"].filter(bool);
      if (visibility.length !== 1) throw new Error("specify exactly one of --public, --private or --internal");
      const data: Data = { name: coords.name, private: visibility[0] !== "public", visibility: visibility[0] };
      const template = flag("template");
      if (template) {
        for (const name of ["add-readme", "gitignore", "license", "team"]) if (bool(name) || flag(name)) throw new Error(`--${name} cannot be used with --template`);
        const source = parseRepoSpec(template, host, viewer);
        if (source.host !== host) throw new Error("template must use the same GitHub host");
        const owner = coords.owner.toLowerCase() === viewer.toLowerCase() ? user : await get(`users/${encodeURIComponent(coords.owner)}`);
        const sourceRepo = await get(`repos/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.name)}`);
        const response = object((await mutation("cloneTemplateRepository", { ownerId: required(owner.node_id, "owner node ID"), repositoryId: required(sourceRepo.node_id, "template node ID"), name: coords.name, visibility: visibility[0]!.toUpperCase(), description: flag("description"), includeAllBranches: bool("include-all-branches") }, "repository{id url}")).repository);
        if (flag("homepage") !== undefined || parsed.flags.has("disable-issues") || parsed.flags.has("disable-wiki")) await mutation("updateRepository", { repositoryId: required(response.id, "created repository node ID"), homepageUrl: flag("homepage"), hasIssuesEnabled: !bool("disable-issues"), hasWikiEnabled: !bool("disable-wiki") }, "repository{id}");
        await writeOut(`${required(response.url, "created repository URL")}\n`);
        return 0;
      }
      if (bool("include-all-branches")) throw new Error("--include-all-branches requires --template");
      for (const [name, field] of [["description", "description"], ["homepage", "homepage"], ["gitignore", "gitignore_template"], ["license", "license_template"]]) if (flag(name!) !== undefined) data[field!] = flag(name!);
      if (parsed.flags.has("add-readme")) data.auto_init = bool("add-readme");
      if (parsed.flags.has("disable-issues")) data.has_issues = !bool("disable-issues");
      if (parsed.flags.has("disable-wiki")) data.has_wiki = !bool("disable-wiki");
      if (flag("team")) {
        if (coords.owner.toLowerCase() === viewer.toLowerCase()) throw new Error("--team requires an organization repository");
        data.team_id = (await get(`orgs/${encodeURIComponent(coords.owner)}/teams/${encodeURIComponent(flag("team")!)}`)).id;
      }
      const response = object(JSON.parse(decodeUtf8((await request(coords.owner.toLowerCase() === viewer.toLowerCase() ? "user/repos" : `orgs/${encodeURIComponent(coords.owner)}/repos`, "POST", data)).body)));
      await writeOut(`${required(response.html_url, "created repository URL")}\n`);
    } else if (sub === "fork") {
      const response = object(JSON.parse(decodeUtf8((await request(`${repoPath}/forks`, "POST", { organization: flag("org"), name: flag("fork-name"), ...(parsed.flags.has("default-branch-only") ? { default_branch_only: bool("default-branch-only") } : {}) })).body)));
      await writeOut(`${required(response.html_url, "fork URL")}\n`);
    } else if (sub === "sync") {
      const repo = await get(repoPath);
      const branch = flag("branch") ?? required(repo.default_branch, "default branch");
      if (!flag("source") && !bool("force")) await request(`${repoPath}/merge-upstream`, "POST", { branch });
      else {
        const source = parseRepoSpec(flag("source") ?? required(object(repo.parent).full_name, "source repository"), host);
        if (source.host !== host) throw new Error("source must use the same GitHub host");
        const sourceBranch = await get(`repos/${source.owner}/${source.name}/branches/${encodeURIComponent(branch)}`);
        const sha = required(object(sourceBranch.commit).sha, "source branch SHA");
        await request(`${repoPath}/git/refs/heads/${encodeURIComponent(branch)}`, "PATCH", { sha, force: bool("force") });
      }
      await writeOut(`✓ Synced the "${repoName}:${branch}" branch\n`);
    } else if (sub === "deploy-key" || sub === "autolink") {
      const keys = sub === "deploy-key";
      const path = `${repoPath}/${keys ? "keys" : "autolinks"}`;
      const fields = keys ? ["id", "title", "key", "readOnly", "createdAt"] : ["id", "keyPrefix", "urlTemplate", "isAlphanumeric"];
      const project = (data: Data): Data => keys ? { id: data.id, title: data.title, key: data.key, readOnly: data.read_only, createdAt: data.created_at } : { id: data.id, keyPrefix: data.key_prefix, urlTemplate: data.url_template, isAlphanumeric: data.is_alphanumeric };
      if (["list", "get", "view"].includes(action)) {
        const data = action === "list" ? (await list(path)).map(project) : project(await get(`${path}/${encodeURIComponent(required(selector, "autolink ID"))}`));
        const rows = Array.isArray(data) ? data : [data];
        await emit(data, fields, lines(rows.map(row => keys ? `${row.id}\t${row.title}\t${row.readOnly ? "read-only" : "read-write"}\t${row.key}\t${row.createdAt}` : `${row.id}\t${row.keyPrefix}\t${row.urlTemplate}\t${row.isAlphanumeric}`)));
      } else if (action === "delete") {
        await request(`${path}/${encodeURIComponent(required(selector, "ID"))}`, "DELETE");
        await writeOut(`✓ Deleted ${sub} ${selector} from ${repoName}\n`);
      } else {
        const data = keys ? { title: flag("title") ?? required(selector, "deploy key file"), key: decodeUtf8(selector === "-" ? await env.readStdinBytes() : await readFuseFile(context.fs, resolvePath(context.cwd, required(selector, "deploy key file")), { signal: context.signal })).trim(), read_only: !bool("allow-write") } : { key_prefix: required(selector, "key prefix"), url_template: required(parsed.positionals[1], "URL template"), is_alphanumeric: !bool("numeric") };
        const response = object(JSON.parse(decodeUtf8((await request(path, "POST", data)).body)));
        await writeOut(`✓ Added ${sub} ${response.id} to ${repoName}\n`);
      }
    } else if (sub === "credits") {
      await writeOut(`Contributors: ${(await list(`${repoPath}/contributors`)).map(item => item.login).join(", ")}\n`);
    } else if (sub === "gitignore") {
      if (action === "list") {
        const data: unknown = JSON.parse(decodeUtf8((await request("gitignore/templates")).body));
        if (!Array.isArray(data) || data.some(value => typeof value !== "string")) throw new Error("invalid gitignore templates response");
        await writeOut(lines(data.slice(0, limits.maxItems)));
      } else await writeOut(required((await get(`gitignore/templates/${encodeURIComponent(selector ?? "Node")}`)).source, "gitignore template"));
    } else if (sub === "license") {
      if (action === "list") await writeOut(lines((await list("licenses")).map(item => `${item.key}\t${item.name}`)));
      else await writeOut(required((await get(`licenses/${encodeURIComponent(selector ?? "mit")}`)).body, "license body"));
    }
    return 0;
  }

  if (sub === "status") {
    const viewer = required((await get("user")).login, "GitHub user login");
    const groups = command === "pr" ? { createdBy: `author:${viewer}`, needsReview: `review-requested:${viewer}` } : { assigned: `assignee:${viewer}`, createdBy: `author:${viewer}`, mentioned: `mentions:${viewer}` };
    const selected = flag("json")?.split(",").map(field => field.trim()).filter(Boolean);
    const fields = command === "pr" ? PR_JSON_FIELDS : ISSUE_JSON_FIELDS;
    const legacyGroups = command === "pr" && selected?.some(field => ["currentBranch", "createdBy", "needsReview"].includes(field));
    const wanted = legacyGroups || !selected ? ["number", "title", "url", "state", ...(command === "pr" ? ["headRefName", ...(bool("conflict-status") ? ["mergeStateStatus"] : [])] : [])] : selected;
    for (const field of wanted) if (!fields.includes(field)) throw new Error(`Unknown JSON field: ${field}`);
    const result: Data = {};
    for (const [group, qualifier] of Object.entries(groups)) {
      const matches = await list(`search/issues?q=${encodeURIComponent(`repo:${repoName} is:${command === "pr" ? "pr" : "issue"} is:open ${qualifier}`)}`, "items");
      const rows: Data[] = [];
      for (const item of matches) rows.push(await loadGraphqlFields(request, graphqlEndpoint, repoName, command as "pr" | "issue", Number(item.number), wanted, limits.maxItems));
      result[group] = rows;
    }
    if (command === "pr") {
      const root = await findGitRoot(context.fs, context.cwd, context.signal);
      if (root) {
        const branch = await readCurrentBranch(context, root, env.git);
        const pulls = await list(`${repoPath}/pulls?state=open&head=${encodeURIComponent(`${repoName.split("/")[0]}:${branch}`)}`);
        if (pulls[0]) result.currentBranch = await loadGraphqlFields(request, graphqlEndpoint, repoName, "pr", Number(pulls[0].number), wanted, limits.maxItems);
      }
      if (legacyGroups && !result.currentBranch) result.currentBranch = null;
    }
    if (selected && !legacyGroups) await writeOut(await formatCommandOutput({ data: result, jsonFlag: Object.keys(result).join(","), availableFields: Object.keys(result), jqFlag: flag("jq"), templateFlag: flag("template"), signal: context.signal, maxOutputBytes: limits.maxOutputBytes }) ?? "");
    else {
      const headings: Record<string, string> = { currentBranch: "Current branch", createdBy: "Created by you", needsReview: "Requesting a code review from you", assigned: "Assigned to you", mentioned: "Mentioning you" };
      const sections = Object.entries(result).map(([group, data]) => `${headings[group]}\n${(Array.isArray(data) ? items(data) : data ? [object(data)] : []).map(item => `  #${item.number}  ${item.title}${command === "pr" ? ` [${item.headRefName}]${bool("conflict-status") ? ` (${item.mergeStateStatus})` : ""}` : ""}`).join("\n") || "  None"}`);
      await emit(result, Object.keys(result), `Relevant ${command === "pr" ? "pull requests" : "issues"} in ${repoName}\n\n${sections.join("\n\n")}\n`);
    }
    return 0;
  }

  if (command === "pr" && (!selector || !Number.isInteger(Number(selector)))) {
    if (!selector) {
      const root = await findGitRoot(context.fs, context.cwd, context.signal);
      if (!root) throw new Error("pull request number or branch required");
      selector = await readCurrentBranch(context, root, env.git);
    }
    const head = selector.includes(":") ? selector : `${repoName.split("/")[0]}:${selector}`;
    const pulls = await list(`${repoPath}/pulls?state=${sub === "revert" ? "closed" : "open"}&head=${encodeURIComponent(head)}`);
    if (!pulls[0]) throw new Error(`no pull request found for branch ${selector}`);
    selector = String(pulls[0].number);
  }
  if (!selector || !Number.isInteger(Number(selector)) || Number(selector) < 1) throw new Error(`${command === "pr" ? "pull request" : "issue"} number required`);
  const entity = await get(`${repoPath}/${command === "pr" ? "pulls" : "issues"}/${selector}`);
  const id = required(entity.node_id, "GitHub node ID");
  if (command === "pr") {
    if (sub === "ready") await mutation(bool("undo") ? "convertPullRequestToDraft" : "markPullRequestReadyForReview", { pullRequestId: id }, "pullRequest{url}");
    else if (sub === "update-branch") await mutation("updatePullRequestBranch", { pullRequestId: id, expectedHeadOid: required(object(entity.head).sha, "head SHA"), updateMethod: bool("rebase") ? "REBASE" : "MERGE" }, "pullRequest{url}");
    else if (sub === "revert") {
      const body = flag("body-file") === "-" ? await env.readStdinText() : flag("body-file") ? decodeUtf8(await readFuseFile(context.fs, resolvePath(context.cwd, flag("body-file")!), { signal: context.signal })) : flag("body");
      const response = await mutation("revertPullRequest", { pullRequestId: id, title: flag("title"), body, draft: bool("draft") }, "revertPullRequest{url}");
      await writeOut(`${required(object(response.revertPullRequest).url, "revert pull request URL")}\n`);
      return 0;
    }
  } else if (["delete", "pin", "unpin"].includes(sub)) await mutation(`${sub}Issue`, { issueId: id }, sub === "delete" ? "clientMutationId" : "issue{url}");
  else if (sub === "transfer") {
    const target = parseRepoSpec(required(parsed.positionals[1], "destination repository"), host);
    if (target.host !== host) throw new Error("destination must use the same GitHub host");
    const destination = await get(`repos/${target.owner}/${target.name}`);
    const response = await mutation("transferIssue", { issueId: id, repositoryId: required(destination.node_id, "destination node ID") }, "issue{url}");
    await writeOut(`${required(object(response.issue).url, "transferred issue URL")}\n`);
    return 0;
  } else if (sub === "develop") {
    if (bool("list")) {
      let cursor: unknown = null;
      const seen = new Set<string>();
      const rows: string[] = [];
      do {
        const result = await graphql("query($id:ID!,$first:Int!,$after:String){node(id:$id){...on Issue{linkedBranches(first:$first,after:$after){nodes{ref{name repository{url}}} pageInfo{hasNextPage endCursor}}}}}", { id, first: Math.min(100, limits.maxItems - rows.length), after: cursor });
        const connection = object(object(result.node).linkedBranches);
        for (const linked of items(connection.nodes).slice(0, limits.maxItems - rows.length)) {
          if (linked.ref === null) continue;
          const ref = object(linked.ref);
          rows.push(`${ref.name}\t${object(ref.repository).url}/tree/${ref.name}`);
        }
        const page = object(connection.pageInfo);
        cursor = page.hasNextPage ? required(page.endCursor, "pagination cursor") : null;
        if (cursor && seen.has(String(cursor))) throw new Error("GraphQL pagination repeated a cursor");
        if (cursor) seen.add(String(cursor));
      } while (cursor && rows.length < limits.maxItems);
      await writeOut(lines(rows));
      return 0;
    }
    const repo = await get(repoPath);
    const branch = flag("base") ?? required(repo.default_branch, "default branch");
    const baseBranch = await get(`${repoPath}/branches/${encodeURIComponent(branch)}`);
    const slug: string[] = [];
    for (const char of required(entity.title, "issue title").toLowerCase()) {
      if (char >= "a" && char <= "z" || char >= "0" && char <= "9") slug.push(char);
      else if (slug.length && slug.at(-1) !== "-") slug.push("-");
    }
    if (slug.at(-1) === "-") slug.pop();
    const response = await mutation("createLinkedBranch", { issueId: id, repositoryId: required(repo.node_id, "repository node ID"), oid: required(object(baseBranch.commit).sha, "base branch SHA"), name: flag("name") ?? `${entity.number}-${slug.join("")}` }, "linkedBranch{ref{name repository{url}}}");
    const ref = object(object(response.linkedBranch).ref);
    await writeOut(`${required(object(ref.repository).url, "repository URL")}/tree/${required(ref.name, "branch name")}\n`);
    return 0;
  }
  await writeOut(`✓ ${command} #${entity.number} ${sub === "ready" ? bool("undo") ? "marked as draft" : "marked ready for review" : sub === "update-branch" ? "branch updated" : sub}\n`);
  return 0;
}
