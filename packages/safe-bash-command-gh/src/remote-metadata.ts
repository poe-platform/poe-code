import { readFuseFile } from "safe-bash-contracts/filesystem";
import { resolvePath } from "@poe-code/safe-fs/core";
import { getBoolFlag, getStringArrayFlag, getStringFlag, parseCommandArgs, type ParsedArgs, type FlagSchema } from "./args.js";
import { decodeUtf8, encodeUtf8 } from "./crypto-ssh.js";
import { resolveRepoFromContext } from "./git-vfs.js";
import { nextHttpPage } from "./http.js";
import type { ApiHandlerEnv } from "./commands/api.js";
import type { GhHttpResponse, GhHttpTransport } from "./types.js";

type Data = Record<string, unknown>;
type Request = (path: string, method: string, body?: unknown) => Promise<GhHttpResponse>;
function object(value: unknown): Data {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid GitHub metadata response");
  return value as Data;
}
function records(value: unknown): Data[] {
  if (!Array.isArray(value)) throw new Error("invalid GitHub metadata list");
  return value.map(object);
}
function id(value: unknown): string {
  if (typeof value !== "string" || !value) throw new Error("GitHub metadata ID missing");
  return value;
}

// Resolve titles and existing membership before the caller changes the issue/PR.
export async function prepareRemoteProjectChanges(
  request: Request,
  endpoint: string,
  repo: string,
  parsed: ParsedArgs,
  maxItems: number,
  contentId?: string,
): Promise<(contentId: string) => Promise<void>> {
  const add = [...getStringArrayFlag(parsed, "project"), ...getStringArrayFlag(parsed, "add-project")];
  const remove = getStringArrayFlag(parsed, "remove-project");
  if (add.some(title => remove.includes(title))) throw new Error("cannot add and remove the same project");
  const graphql = async (query: string, variables: Data): Promise<Data> => {
    const response = object(JSON.parse(decodeUtf8((await request(endpoint, "POST", { query, variables })).body)));
    if (Array.isArray(response.errors) && response.errors.length) throw new Error(`GraphQL: ${response.errors.map(error => object(error).message).join("; ")}`);
    return object(response.data);
  };
  const [owner, name] = repo.split("/");
  const enumerate = async (scope: "repository" | "repositoryOwner" | "viewer" | "node"): Promise<Data[]> => {
    const connectionName = scope === "node" ? "projectItems" : "projectsV2";
    const selection = `${connectionName}(first:$first,after:$after){nodes{${scope === "node" ? "id project{id title}" : "id title"}} pageInfo{hasNextPage endCursor}}`;
    const root = scope === "repository" ? `repository(owner:$owner,name:$name){${selection}}` : scope === "repositoryOwner" ? `repositoryOwner(login:$owner){...on Organization{${selection}} ...on User{${selection}}}` : scope === "node" ? `node(id:$id){...on Issue{${selection}} ...on PullRequest{${selection}}}` : `viewer{${selection}}`;
    const variables = scope === "repository" ? { owner, name } : scope === "repositoryOwner" ? { owner } : scope === "node" ? { id: contentId } : {};
    const declarations = scope === "repository" ? "$owner:String!,$name:String!," : scope === "repositoryOwner" ? "$owner:String!," : scope === "node" ? "$id:ID!," : "";
    const result: Data[] = [];
    const seen = new Set<string>();
    let after: string | null = null;
    for (;;) {
      const data = await graphql(`query(${declarations}$first:Int!,$after:String){${root}}`, { ...variables, first: Math.min(100, maxItems + 1), after });
      const connection = object(object(data[scope])[connectionName]);
      if (!Array.isArray(connection.nodes)) throw new Error("invalid GitHub project connection");
      result.push(...connection.nodes.filter(node => node !== null).map(object));
      const page = object(connection.pageInfo);
      if (result.length > maxItems || page.hasNextPage && result.length >= maxItems) throw new Error("project selection exceeds maxItems");
      if (!page.hasNextPage) return result;
      after = id(page.endCursor);
      if (seen.has(after)) throw new Error("project pagination repeated a cursor");
      seen.add(after);
    }
  };
  const projects = new Map<string, Data>();
  if (add.length || remove.length) {
    for (const scope of ["repository", "repositoryOwner", "viewer"] as const) for (const project of await enumerate(scope)) projects.set(id(project.id), project);
  }
  const resolve = (title: string): string => {
    const matches = [...projects.values()].filter(project => project.title === title);
    if (!matches.length) throw new Error(`project ${title} not found`);
    if (matches.length > 1) throw new Error(`project ${title} is ambiguous`);
    return id(matches[0]!.id);
  };
  const additions = [...new Set(add.map(resolve))];
  const removals = [...new Set(remove.map(resolve))];
  const memberships = contentId && (additions.length || removals.length) ? await enumerate("node") : [];
  return async (target: string) => {
    for (const projectId of removals) {
      const item = memberships.find(item => object(item.project).id === projectId);
      if (!item) continue;
      const response = await graphql("mutation($input:DeleteProjectV2ItemInput!){deleteProjectV2Item(input:$input){deletedItemId}}", { input: { projectId, itemId: id(item.id) } });
      id(object(response.deleteProjectV2Item).deletedItemId);
    }
    for (const projectId of additions) {
      if (memberships.some(item => object(item.project).id === projectId)) continue;
      const response = await graphql("mutation($input:AddProjectV2ItemByIdInput!){addProjectV2ItemById(input:$input){item{id}}}", { input: { projectId, contentId: id(target) } });
      id(object(object(response.addProjectV2ItemById).item).id);
    }
  };
}

export async function handleRemoteCreateMetadataCommand(
  env: ApiHandlerEnv & { readonly http: GhHttpTransport },
  command: string,
  rawArgs: readonly string[],
): Promise<number | undefined> {
  if (!["pr", "issue"].includes(command) || !["create", "new"].includes(rawArgs[0] ?? "")) return undefined;
  const isPr = command === "pr";
  const schemas: FlagSchema[] = [
    { long: "title", short: "t", type: "string" }, { long: "body", short: "b", type: "string" }, { long: "body-file", short: "F", type: "string" },
    { long: "label", short: "l", type: "string[]" }, { long: "assignee", short: "a", type: "string[]" }, { long: "milestone", short: "m", type: "string" }, { long: "project", short: "p", type: "string[]" },
    ...(isPr ? [{ long: "reviewer", short: "r", type: "string[]" as const }, { long: "head", short: "H", type: "string" as const }, { long: "base", short: "B", type: "string" as const }, { long: "draft", short: "d", type: "boolean" as const }, { long: "no-maintainer-edit", type: "boolean" as const }] : []),
  ];
  const parsed = parseCommandArgs(rawArgs.slice(1), schemas);
  if (!["label", "assignee", "milestone", "project", "reviewer", "no-maintainer-edit"].some(name => parsed.flags.has(name))) return undefined;
  const allowed = new Set(["repo", "help", "yes", ...schemas.map(schema => schema.long)]);
  for (const name of parsed.flags.keys()) if (!allowed.has(name)) throw new Error(`${command} create --${name} is not supported with injected HTTP`);
  if (parsed.help) { await env.writeOut(`Usage: gh ${command} create [flags]\n`); return 0; }
  if (parsed.positionals.length || parsed.passthrough.length) throw new Error("unexpected create argument");
  const flag = (name: string) => getStringFlag(parsed, name);
  if (!flag("title")) throw new Error("title required");
  if (isPr && !flag("head")) throw new Error("head branch required with injected HTTP");
  if (flag("body") !== undefined && flag("body-file") !== undefined) throw new Error("--body and --body-file cannot be combined");
  const { context, backend, limits } = env;
  const explicit = parsed.repoFlag ?? context.env.GH_REPO;
  if (explicit && !explicit.includes("/")) throw new Error("repository must include OWNER/REPO");
  const coords = await resolveRepoFromContext(context, explicit, context.env.GH_HOST ?? backend.defaultHost, backend.getActiveUser());
  const path = `repos/${encodeURIComponent(coords.owner)}/${encodeURIComponent(coords.name)}`;
  const base = coords.host === "github.com" ? "https://api.github.com/" : `https://${coords.host}/api/v3/`;
  const endpoint = coords.host === "github.com" ? "https://api.github.com/graphql" : `https://${coords.host}/api/graphql`;
  const request: Request = async (path, method, body) => {
    context.signal.throwIfAborted();
    const response = await backend.dispatchHttp({ url: new URL(path, base).href, method, headers: { accept: "application/vnd.github+json", ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? new Uint8Array() : encodeUtf8(JSON.stringify(body)), signal: context.signal }, env.http, limits);
    context.signal.throwIfAborted();
    if (response.status < 200 || response.status >= 300) throw new Error(`HTTP ${response.status}: ${decodeUtf8(response.body)}`);
    return response;
  };
  const get = async (path: string): Promise<Data> => object(JSON.parse(decodeUtf8((await request(path, "GET")).body)));
  const issueFields: Data = {};
  const labels = getStringArrayFlag(parsed, "label");
  for (const label of labels) await get(`${path}/labels/${encodeURIComponent(label)}`);
  if (labels.length) issueFields.labels = labels;
  let assignees = getStringArrayFlag(parsed, "assignee");
  if (assignees.includes("@me")) { const viewer = id((await get("user")).login); assignees = assignees.map(login => login === "@me" ? viewer : login); }
  for (const login of assignees) await request(`${path}/assignees/${encodeURIComponent(login)}`, "GET");
  if (assignees.length) issueFields.assignees = assignees;
  const milestoneTitle = flag("milestone");
  if (milestoneTitle !== undefined) {
    let next: string | undefined = new URL(`${path}/milestones?state=all&per_page=${Math.min(100, limits.maxItems + 1)}`, base).href;
    const milestones: Data[] = [];
    const seen = new Set<string>();
    while (next) {
      if (seen.has(next)) throw new Error("milestone pagination repeated a page");
      seen.add(next);
      const response = await request(next, "GET");
      milestones.push(...records(JSON.parse(decodeUtf8(response.body))));
      next = nextHttpPage(response.headers, next);
      if (milestones.length > limits.maxItems || next && milestones.length >= limits.maxItems) throw new Error("milestone selection exceeds maxItems");
    }
    const matches = milestones.filter(item => item.title === milestoneTitle);
    if (matches.length !== 1) throw new Error(`milestone ${milestoneTitle} ${matches.length ? "is ambiguous" : "not found"}`);
    if (!Number.isSafeInteger(matches[0]!.number)) throw new Error("milestone number missing");
    issueFields.milestone = matches[0]!.number;
  }
  const reviewers: string[] = [];
  const teams: string[] = [];
  for (const reviewer of getStringArrayFlag(parsed, "reviewer")) {
    if (reviewer.includes("/")) {
      const [owner, slug, extra] = reviewer.split("/");
      if (!owner || !slug || extra || owner.toLowerCase() !== coords.owner.toLowerCase()) throw new Error("reviewer team must belong to the repository owner");
      teams.push(id((await get(`orgs/${encodeURIComponent(owner)}/teams/${encodeURIComponent(slug)}`)).slug));
    } else reviewers.push(id((await get(reviewer === "@me" ? "user" : `users/${encodeURIComponent(reviewer)}`)).login));
  }
  const updateProjects = await prepareRemoteProjectChanges(request, endpoint, coords.nameWithOwner, parsed, limits.maxItems);
  const body = flag("body-file") === "-" ? await env.readStdinText() : flag("body-file") ? decodeUtf8(await readFuseFile(context.fs, resolvePath(context.cwd, flag("body-file")!), { signal: context.signal })) : flag("body");
  const data = { title: flag("title"), body, ...(isPr ? { head: flag("head"), base: flag("base") ?? id((await get(path)).default_branch), draft: getBoolFlag(parsed, "draft"), ...(parsed.flags.has("no-maintainer-edit") ? { maintainer_can_modify: !getBoolFlag(parsed, "no-maintainer-edit") } : {}) } : issueFields) };
  const created = object(JSON.parse(decodeUtf8((await request(`${path}/${isPr ? "pulls" : "issues"}`, "POST", data)).body)));
  if (!Number.isSafeInteger(created.number)) throw new Error("created issue or PR number missing");
  if (isPr && Object.keys(issueFields).length) await request(`${path}/issues/${created.number}`, "PATCH", issueFields);
  if (reviewers.length || teams.length) await request(`${path}/pulls/${created.number}/requested_reviewers`, "POST", { reviewers, team_reviewers: teams });
  if (getStringArrayFlag(parsed, "project").length) await updateProjects(id(created.node_id));
  await env.writeOut(`${id(created.html_url)}\n`);
  return 0;
}
