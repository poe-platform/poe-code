import { readFuseFile } from "safe-bash-contracts/filesystem";
import { resolvePath } from "@poe-code/safe-fs/core";
import { getBoolFlag, getIntFlag, getStringArrayFlag, getStringFlag, parseCommandArgs, type FlagSchema } from "./args.js";
import { decodeUtf8, encodeUtf8 } from "./crypto-ssh.js";
import { findGitRoot, parseRepoSpec, readCurrentBranch, readHeadOid, resolveRepoFromContext } from "./git-vfs.js";
import { nextHttpPage } from "./http.js";
import { formatCommandOutput } from "./template.js";
import type { ApiHandlerEnv } from "./commands/api.js";
import type { GhBrowserOpener, GhHttpTransport } from "./types.js";

type Data = Record<string, unknown>;
function object(value: unknown): Data {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid GitHub API object response");
  return value as Data;
}
function records(value: unknown): Data[] {
  if (!Array.isArray(value)) throw new Error("invalid GitHub API list response");
  return value.map(object);
}
function required(value: unknown, name: string): string {
  if (typeof value !== "string" || !value) throw new Error(`${name} required`);
  return value;
}

export async function handleRemoteMiscCommand(
  env: ApiHandlerEnv & { readonly http: GhHttpTransport; readonly openBrowser?: GhBrowserOpener | undefined },
  command: string,
  rawArgs: readonly string[],
): Promise<number | undefined> {
  const top = command === "status" || command === "browse";
  const sub = top ? "" : rawArgs[0] === "ls" ? "list" : rawArgs[0] ?? "";
  const owned: Record<string, readonly string[]> = {
    gist: ["create", "edit", "rename"], label: ["clone"], "ssh-key": ["add"], "gpg-key": ["add"],
    ruleset: ["check"], codespace: ["create"], cs: ["create"], extension: ["search"],
    secret: ["list", "delete", "remove"], variable: ["list", "get", "set", "delete"],
  };
  if (!top && !owned[command]?.includes(sub)) return undefined;
  const { context, backend, limits, writeOut } = env;
  const schemas: FlagSchema[] = [];
  const strings = (entries: string[]) => { for (const entry of entries) { const [long, short] = entry.split(":"); schemas.push({ long: long!, short, type: "string" }); } };
  const booleans = (entries: string[]) => { for (const entry of entries) { const [long, short] = entry.split(":"); schemas.push({ long: long!, short, type: "boolean" }); } };
  if (command === "gist") {
    if (sub !== "rename") strings(["desc:d", "filename:f"]);
    if (sub === "create") booleans(["public:p"]);
    if (sub === "edit") strings(["add:a", "remove:r"]);
  } else if (command === "label") booleans(["force:f"]);
  else if (command === "ssh-key" || command === "gpg-key") { strings(["title:t"]); if (command === "ssh-key") strings(["type"]); }
  else if (command === "status") { strings(["org:o"]); schemas.push({ long: "exclude", short: "e", type: "string[]" }); }
  else if (command === "ruleset") booleans(["default"]);
  else if (command === "codespace" || command === "cs") strings(["repo:r", "branch:b", "machine:m", "display-name:d"]);
  else if (command === "extension") {
    strings(["limit:L", "sort", "order"]);
    for (const long of ["owner", "license"]) schemas.push({ long, type: "string[]" });
  }
  else if (command === "browse") { strings(["branch:b"]); booleans(["no-browser:n", "commit:c", "projects:p", "releases:r", "settings:s", "wiki:w"]); }
  else if (command === "secret" || command === "variable") {
    strings(["org:o", "env:e"]);
    if (sub === "list") strings(["limit:L"]);
    if (command === "secret") { strings(["app:a"]); booleans(["user:u"]); }
    if (sub === "set") strings(["body:b", "body-file", "visibility:v", "repos:r"]);
  }
  const parsed = parseCommandArgs(top ? rawArgs : rawArgs.slice(1), schemas);
  const flag = (name: string) => getStringFlag(parsed, name);
  const bool = (name: string) => getBoolFlag(parsed, name);
  const formatted = command === "extension" || ["list", "get"].includes(sub);
  const repoScoped = ["label", "ruleset", "codespace", "cs", "browse", "secret", "variable"].includes(command);
  const allowed = new Set(["help", ...(repoScoped ? ["repo"] : []), ...schemas.map(schema => schema.long), ...(formatted ? ["json", "jq", "template"] : []), ...(["delete", "remove"].includes(sub) ? ["yes"] : [])]);
  for (const name of parsed.flags.keys()) if (!allowed.has(name)) throw new Error(`${command} ${sub} --${name} is not supported with injected HTTP`);
  if (parsed.help) { await writeOut(`Usage: gh ${command}${sub ? ` ${sub}` : ""} [flags]\n`); return 0; }
  const args = [...parsed.positionals, ...parsed.passthrough];
  const maxArgs = command === "gist" ? sub === "create" ? limits.maxFiles : sub === "rename" ? 3 : 2 : command === "extension" ? Infinity : command === "status" || sub === "list" || command === "codespace" || command === "cs" ? 0 : command === "variable" && sub === "set" ? 2 : 1;
  if (args.length > maxArgs) throw new Error("too many positional arguments");
  if (bool("user") && (flag("org") || flag("env") || parsed.repoFlag) || flag("org") && (flag("env") || parsed.repoFlag)) throw new Error("user, organization, and repository/environment scopes are mutually exclusive");
  const app = flag("app") ?? (bool("user") ? "codespaces" : "actions");
  if (command === "secret" && (!["actions", "codespaces", "dependabot"].includes(app) || bool("user") && app !== "codespaces" || flag("env") && app !== "actions")) throw new Error("unsupported secret app for selected scope");
  if (command === "ssh-key" && flag("type") && !["authentication", "signing"].includes(flag("type")!)) throw new Error("key type must be authentication or signing");
  if (command === "variable" && (flag("visibility") || flag("repos")) && !flag("org")) throw new Error("visibility and repositories require organization scope");
  if (flag("visibility") && !["all", "private", "selected"].includes(flag("visibility")!)) throw new Error("invalid variable visibility");
  if (flag("repos") && flag("visibility") && flag("visibility") !== "selected") throw new Error("repositories require selected visibility");
  if (command === "gist" && flag("filename") !== undefined && (sub === "create" ? args.length > 0 && !args.includes("-") : sub === "edit" && !flag("add") && !args[1])) throw new Error("--filename requires stdin creation or file edit input");
  if (command === "browse" && ["commit", "projects", "releases", "settings", "wiki"].filter(bool).length + Number(Boolean(flag("branch") || args.length)) > 1) throw new Error("browse destination flags are mutually exclusive");
  if (command === "variable" && sub === "set" && args[1] !== undefined && (flag("body") !== undefined || flag("body-file") !== undefined)) throw new Error("positional value and body flags are mutually exclusive");
  if (command === "extension" && flag("sort") && !["best-match", "forks", "help-wanted-issues", "stars", "updated"].includes(flag("sort")!)) throw new Error("invalid extension sort");
  if (command === "extension" && flag("order") && !["asc", "desc"].includes(flag("order")!)) throw new Error("invalid extension order");
  if (command === "browse" && !bool("no-browser") && !env.openBrowser) throw new Error("browser opening requires an explicit openBrowser callback");
  if (command === "ruleset" && bool("default") && args.length) throw new Error("branch and --default are mutually exclusive");

  let host = context.env.GH_HOST ?? backend.defaultHost;
  let repoPath = "", repoName = "";
  if (repoScoped && !flag("org") && !bool("user")) {
    const explicit = parsed.repoFlag ?? context.env.GH_REPO;
    if (explicit && !explicit.includes("/")) throw new Error("repository must include OWNER/REPO");
    const coords = await resolveRepoFromContext(context, explicit, host, backend.getActiveUser());
    host = coords.host;
    repoPath = `repos/${encodeURIComponent(coords.owner)}/${encodeURIComponent(coords.name)}`;
    repoName = coords.nameWithOwner;
  }
  const base = host === "github.com" ? "https://api.github.com/" : `https://${host}/api/v3/`;
  const request = async (path: string, method = "GET", body?: unknown, allowMissing = false) => {
    context.signal.throwIfAborted();
    const response = await backend.dispatchHttp({ url: new URL(path, base).href, method,
      headers: { accept: "application/vnd.github+json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? new Uint8Array() : encodeUtf8(JSON.stringify(body)), signal: context.signal,
    }, env.http, limits);
    context.signal.throwIfAborted();
    if ((response.status < 200 || response.status >= 300) && !(allowMissing && response.status === 404)) throw new Error(`HTTP ${response.status}: ${decodeUtf8(response.body)}`);
    return response;
  };
  const get = async (path: string) => object(JSON.parse(decodeUtf8((await request(path)).body)));
  const list = async (path: string, key?: string, count = limits.maxItems, complete = false): Promise<Data[]> => {
    const first = new URL(path, base);
    first.searchParams.set("per_page", String(Math.max(1, Math.min(count, 100))));
    let next: string | undefined = first.href;
    const seen = new Set<string>();
    const result: Data[] = [];
    while (next && (complete || result.length < count)) {
      if (seen.has(next)) throw new Error("GitHub pagination repeated a page");
      seen.add(next);
      const response = await request(next);
      const data: unknown = JSON.parse(decodeUtf8(response.body));
      const page = records(key ? object(data)[key] : data);
      if (complete && result.length + page.length > count) throw new Error("gh item limit exceeded");
      result.push(...page.slice(0, count - result.length));
      next = nextHttpPage(response.headers, next);
      if (complete && next && result.length >= count) throw new Error("gh item limit exceeded");
    }
    return result;
  };
  const emit = async (data: Data | Data[], fields: readonly string[], plain: () => string) => {
    await writeOut(await formatCommandOutput({ data, availableFields: fields, jsonFlag: flag("json"), jqFlag: flag("jq"), templateFlag: flag("template"), signal: context.signal, maxOutputBytes: limits.maxOutputBytes }) ?? plain());
  };
  const read = async (file: string) => file === "-" ? env.readStdinText() : decodeUtf8(await readFuseFile(context.fs, resolvePath(context.cwd, file), { signal: context.signal }));
  const lines = (items: Data[], render: (item: Data) => string) => items.length ? items.map(render).join("\n") + "\n" : "";

  if (command === "gist") {
    if (sub === "create") {
      const files: Record<string, { content: string }> = Object.create(null);
      for (const file of args.length ? args : ["-"]) {
        const name = file === "-" ? flag("filename") ?? "gistfile0.txt" : file.split("/").pop()!;
        if (Object.hasOwn(files, name)) throw new Error(`duplicate gist filename: ${name}`);
        files[name] = { content: await read(file) };
      }
      const data = object(JSON.parse(decodeUtf8((await request("gists", "POST", { description: flag("desc") ?? "", public: bool("public"), files })).body)));
      await writeOut(`${required(data.html_url, "gist URL")}\n`);
      return 0;
    }
    let id = required(args[0], "gist ID");
    if (id.startsWith("https://")) id = required(new URL(id).pathname.split("/").filter(Boolean).at(-1), "gist ID");
    const path = `gists/${encodeURIComponent(id)}`;
    const files: Record<string, { content: string } | { filename: string } | null> = Object.create(null);
    const data: Data = {};
    if (sub === "rename") {
      const oldName = required(args[1], "old filename"), newName = required(args[2], "new filename");
      const existing = object((await get(path)).files);
      if (!Object.hasOwn(existing, oldName)) throw new Error(`gist file not found: ${oldName}`);
      if (oldName !== newName && Object.hasOwn(existing, newName)) throw new Error(`gist file already exists: ${newName}`);
      files[oldName] = { filename: newName };
    } else {
      if (flag("desc") !== undefined) data.description = flag("desc");
      const add = flag("add"), remove = flag("remove");
      if (add && args[1]) throw new Error("cannot combine --add and replacement input");
      if (add) files[flag("filename") ?? required(add.split("/").pop(), "filename")] = { content: await read(add) };
      if (remove) files[remove] = null;
      if (args[1]) {
        const existing = object((await get(path)).files);
        const name = flag("filename") ?? (Object.keys(existing).length === 1 ? Object.keys(existing)[0] : undefined);
        if (!name || !Object.hasOwn(existing, name)) throw new Error("select an existing gist file with --filename");
        files[name] = { content: await read(args[1]) };
      }
      if (!Object.keys(files).length && !Object.hasOwn(data, "description")) throw new Error("gist edit requires --desc, --add, --remove, or replacement input");
    }
    if (Object.keys(files).length) data.files = files;
    await request(path, "PATCH", data);
    await writeOut(`✓ ${sub === "rename" ? `Renamed ${args[1]} to ${args[2]}` : `Edited gist ${id}`}\n`);
    return 0;
  }
  if (command === "label") {
    const source = parseRepoSpec(required(args[0], "source repository"), host, backend.getActiveUser());
    if (source.host !== host) throw new Error("label clone requires repositories on the same host");
    const sourceLabels = await list(`repos/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.name)}/labels`, undefined, limits.maxItems, true);
    const destination = await list(`${repoPath}/labels`, undefined, limits.maxItems, true);
    const existing = new Map(destination.map(label => [required(label.name, "label name").toLowerCase(), label]));
    for (const label of sourceLabels) {
      const name = required(label.name, "label name");
      const previous = existing.get(name.toLowerCase());
      if (previous && !bool("force")) continue;
      await request(`${repoPath}/labels${previous ? `/${encodeURIComponent(required(previous.name, "label name"))}` : ""}`, previous ? "PATCH" : "POST",
        { ...(previous ? { new_name: name } : { name }), color: label.color, description: label.description ?? "" });
    }
    await writeOut(`✓ Cloned labels from ${source.nameWithOwner} to ${repoName}\n`);
    return 0;
  }
  if (command === "ssh-key" || command === "gpg-key") {
    const key = (await read(args[0] ?? "-")).trim();
    if (!key) throw new Error("public key input required");
    const ssh = command === "ssh-key";
    const endpoint = ssh ? flag("type") === "signing" ? "ssh_signing_keys" : "keys" : "gpg_keys";
    const data = object(JSON.parse(decodeUtf8((await request(`user/${endpoint}`, "POST", ssh ? { key, title: flag("title") } : { armored_public_key: key, name: flag("title") })).body)));
    if (typeof data.id !== "number") throw new Error("GitHub response has no key ID");
    await writeOut(`✓ ${ssh ? "SSH" : "GPG"} key ${data.id} added to your account\n`);
    return 0;
  }
  if (command === "status") {
    const viewer = required((await get("user")).login, "viewer login");
    const filters = ["is:open", ...(flag("org") ? [`org:${flag("org")}`] : []), ...getStringArrayFlag(parsed, "exclude").map(repo => `-repo:${repo}`)];
    const sections: string[] = [];
    for (const [heading, terms] of [["Assigned Issues", `is:issue assignee:${viewer}`], ["Assigned Pull Requests", `is:pr assignee:${viewer}`], ["Review Requests", `is:pr review-requested:${viewer}`]]) {
      const query = new URL("search/issues", base); query.searchParams.set("q", [...filters, terms].join(" "));
      const items = await list(query.href, "items", Math.min(1000, limits.maxItems));
      sections.push(heading!, items.length ? items.map(item => {
        const url = new URL(required(item.repository_url, "repository URL"));
        return `  ${url.pathname.split("/").slice(-2).join("/")}#${item.number}  ${item.title}`;
      }).join("\n") : "  Nothing here ^_^", "");
    }
    await writeOut(sections.join("\n"));
    return 0;
  }
  if (command === "ruleset") {
    const branch = args[0] ?? required((await get(repoPath)).default_branch, "default branch");
    const rules = await list(`${repoPath}/rules/branches/${encodeURIComponent(branch)}`, undefined, limits.maxItems, true);
    await writeOut(`Rules applying to branch "${branch}" in ${repoName}:\n${lines(rules, rule => `- ${rule.type} (${rule.ruleset_source} #${rule.ruleset_id})`)}`);
    return 0;
  }
  if (command === "codespace" || command === "cs") {
    const repository = await get(repoPath);
    if (typeof repository.id !== "number" || !Number.isSafeInteger(repository.id)) throw new Error("GitHub response has no numeric repository ID");
    const data = object(JSON.parse(decodeUtf8((await request("user/codespaces", "POST", { repository_id: repository.id, ref: flag("branch"), machine: flag("machine"), display_name: flag("display-name") })).body)));
    await writeOut(`${required(data.name, "codespace name")}\n`);
    return 0;
  }
  if (command === "extension") {
    const query = new URL("search/repositories", base);
    const terms = [...args, "topic:gh-extension"];
    for (const name of ["owner", "license"]) for (const value of getStringArrayFlag(parsed, name)) terms.push(`${name === "owner" ? "user" : name}:${value}`);
    query.searchParams.set("q", terms.join(" "));
    for (const name of ["sort", "order"]) if (flag(name) && (name !== "sort" || flag(name) !== "best-match")) query.searchParams.set(name, flag(name)!);
    const data = (await list(query.href, "items", Math.min(getIntFlag(parsed, "limit", 30), limits.maxItems))).map(item => ({
      id: item.node_id, name: item.name, fullName: item.full_name, nameWithOwner: item.full_name, description: item.description ?? "", url: item.html_url,
      stargazersCount: item.stargazers_count, forksCount: item.forks_count, language: item.language ?? "", license: { key: item.license ? object(item.license).key : "", name: item.license ? object(item.license).name : "", url: item.license ? object(item.license).url ?? "" : "" },
      owner: { id: item.owner ? object(item.owner).node_id ?? "" : "", login: item.owner ? object(item.owner).login : "", type: item.owner ? object(item.owner).type ?? "" : "", url: item.owner ? object(item.owner).html_url ?? "" : "", is_bot: !item.owner || !object(item.owner).node_id }, isDisabled: item.disabled, createdAt: item.created_at, updatedAt: item.updated_at, pushedAt: item.pushed_at, isArchived: item.archived,
      isFork: item.fork, isPrivate: item.private, visibility: item.visibility, defaultBranch: item.default_branch,
      openIssuesCount: item.open_issues_count, size: item.size, watchersCount: item.watchers_count, hasDownloads: item.has_downloads,
      hasIssues: item.has_issues, hasPages: item.has_pages, hasProjects: item.has_projects, hasWiki: item.has_wiki, homepage: item.homepage,
    }));
    await emit(data, ["id", "name", "fullName", "nameWithOwner", "description", "url", "stargazersCount", "forksCount", "language", "license", "owner", "createdAt", "updatedAt", "pushedAt", "isArchived", "isDisabled", "isFork", "isPrivate", "visibility", "defaultBranch", "openIssuesCount", "size", "watchersCount", "hasDownloads", "hasIssues", "hasPages", "hasProjects", "hasWiki", "homepage"], () => lines(data, item => `${item.nameWithOwner}\t${item.description}\t${item.stargazersCount}`));
    return 0;
  }
  if (command === "browse") {
    const repo = await get(repoPath);
    const url = required(repo.html_url, "repository URL");
    let target = url;
    const section = ["settings", "wiki", "releases", "projects"].find(name => bool(name));
    if (section) target += `/${section}`;
    else if (bool("commit")) {
      const root = await findGitRoot(context.fs, context.cwd, context.signal);
      if (!root) throw new Error("--commit requires a local Git HEAD");
      target += `/commit/${encodeURIComponent(await readHeadOid(context, root, env.git))}`;
    } else if (args[0] && [...args[0]].every(char => char >= "0" && char <= "9")) {
      target = required((await get(`${repoPath}/issues/${encodeURIComponent(args[0])}`)).html_url, "issue URL");
    } else if (args[0] || flag("branch")) {
      const root = !flag("branch") && !parsed.repoFlag ? await findGitRoot(context.fs, context.cwd, context.signal) : undefined;
      const branch = flag("branch") ?? (root ? await readCurrentBranch(context, root, env.git) : required(repo.default_branch, "default branch"));
      target += `/tree/${encodeURIComponent(branch)}`;
      if (args[0]) target += `/${args[0].split("/").filter(Boolean).map(encodeURIComponent).join("/")}`;
    }
    if (new URL(target).protocol !== "https:") throw new Error("invalid GitHub browser URL");
    if (!bool("no-browser")) await env.openBrowser!(target);
    await writeOut(`${target}\n`);
    return 0;
  }
  if (command === "secret" || command === "variable") {
    const resource = command === "secret" ? "secrets" : "variables";
    const path = bool("user") ? `user/codespaces/${resource}` : flag("org") ? `orgs/${encodeURIComponent(flag("org")!)}/${app}/${resource}` : flag("env") ? `${repoPath}/environments/${encodeURIComponent(flag("env")!)}/${resource}` : `${repoPath}/${app}/${resource}`;
    const fields = command === "secret" ? ["name", "updatedAt", "visibility", "selectedReposURL", "numSelectedRepos"] : ["name", "value", "createdAt", "updatedAt", "visibility", "selectedReposURL", "numSelectedRepos"];
    const project = (item: Data): Data => ({ ...item, updatedAt: item.updated_at, createdAt: item.created_at, selectedReposURL: item.selected_repositories_url ?? "", numSelectedRepos: item.selected_repositories_count ?? 0 });
    if (sub === "list") {
      const data = (await list(path, resource, Math.min(getIntFlag(parsed, "limit", limits.maxItems), limits.maxItems))).map(project);
      if (flag("json")?.split(",").map(value => value.trim()).includes("numSelectedRepos")) {
        for (const item of data) if (item.selectedReposURL) {
          const selected = await get(required(item.selectedReposURL, "selected repositories URL"));
          if (typeof selected.total_count !== "number" || !Number.isSafeInteger(selected.total_count) || selected.total_count < 0) throw new Error("GitHub response has no selected repository count");
          item.numSelectedRepos = selected.total_count;
        }
      }
      await emit(data, fields, () => lines(data, item => `${item.name}\t${command === "variable" ? `${item.value}\t` : ""}${item.updatedAt}`));
      return 0;
    }
    const name = required(args[0], `${command} name`);
    const itemPath = `${path}/${encodeURIComponent(name)}`;
    if (sub === "delete" || sub === "remove") { await request(itemPath, "DELETE"); return 0; }
    if (sub === "get") { const data = project(await get(itemPath)); await emit(data, fields, () => `${data.value}\n`); return 0; }
    if (flag("body") !== undefined && flag("body-file") !== undefined) throw new Error("--body and --body-file are mutually exclusive");
    const value = flag("body") ?? (flag("body-file") ? await read(flag("body-file")!) : args[1] ?? await env.readStdinText());
    const data: Data = { name, value };
    if (flag("visibility")) data.visibility = flag("visibility");
    if (flag("repos")) {
      const repositories = getStringArrayFlag(parsed, "repos");
      if (repositories.length > limits.maxItems) throw new Error("gh item limit exceeded");
      data.visibility = "selected";
      data.selected_repository_ids = [];
      for (const repository of repositories) {
        const coords = parseRepoSpec(repository.includes("/") ? repository : `${flag("org")}/${repository}`, host);
        if (coords.host !== host) throw new Error("selected repository must use the same host");
        const repo = await get(`repos/${encodeURIComponent(coords.owner)}/${encodeURIComponent(coords.name)}`);
        if (typeof repo.id !== "number" || !Number.isSafeInteger(repo.id)) throw new Error("GitHub response has no numeric repository ID");
        (data.selected_repository_ids as number[]).push(repo.id);
      }
    }
    const existing = await request(itemPath, "GET", undefined, true);
    await request(existing.status === 404 ? path : itemPath, existing.status === 404 ? "POST" : "PATCH", data);
    return 0;
  }
  return undefined;
}
