import { getBoolFlag, getStringArrayFlag, getStringFlag, parseCommandArgs, type FlagSchema } from "./args.js";
import { decodeUtf8, encodeUtf8 } from "./crypto-ssh.js";
import { formatCommandOutput } from "./template.js";
import type { ApiHandlerEnv } from "./commands/api.js";
import type { GhBrowserOpener, GhHttpTransport } from "./types.js";

type Data = Record<string, unknown>;
function object(value: unknown): Data {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid or missing GitHub project response");
  return value as Data;
}
function nodes(value: unknown): Data[] {
  if (!Array.isArray(value)) throw new Error("invalid GitHub project connection");
  return value.filter(item => item !== null).map(object);
}
function id(data: Data): string {
  if (typeof data.id !== "string" || !data.id) throw new Error("GitHub response has no node ID");
  return data.id;
}

const projectFields = "id number title url shortDescription readme public closed owner { __typename ... on User { login } ... on Organization { login } } items { totalCount } fields { totalCount }";
const fieldFields = "__typename ... on ProjectV2Field { id name dataType } ... on ProjectV2IterationField { id name dataType } ... on ProjectV2SingleSelectField { id name dataType options { id name } }";
const itemFields = "id content { __typename ... on DraftIssue { id title body } ... on Issue { title body number url repository { nameWithOwner } } ... on PullRequest { title body number url repository { nameWithOwner } } }";
const scalarValueFields = `__typename
  ... on ProjectV2ItemFieldTextValue { text field { ... on ProjectV2FieldCommon { id name } } }
  ... on ProjectV2ItemFieldNumberValue { number field { ... on ProjectV2FieldCommon { id name } } }
  ... on ProjectV2ItemFieldDateValue { date field { ... on ProjectV2FieldCommon { id name } } }
  ... on ProjectV2ItemFieldSingleSelectValue { name field { ... on ProjectV2FieldCommon { id name } } }
  ... on ProjectV2ItemFieldIterationValue { title startDate duration iterationId field { ... on ProjectV2FieldCommon { id name } } }
  ... on ProjectV2ItemFieldMilestoneValue { milestone { title description dueOn } field { ... on ProjectV2FieldCommon { id name } } }
  ... on ProjectV2ItemFieldRepositoryValue { repository { url } field { ... on ProjectV2FieldCommon { id name } } }
`;
const nestedValueFields: Record<string, { key: string; selection: string }> = {
  ProjectV2ItemFieldLabelValue: { key: "labels", selection: "name" },
  ProjectV2ItemFieldPullRequestValue: { key: "pullRequests", selection: "url" },
  ProjectV2ItemFieldUserValue: { key: "users", selection: "login" },
  ProjectV2ItemFieldReviewerValue: { key: "reviewers", selection: "__typename ... on User { login } ... on Team { name }" },
};

function projectOutput(data: Data): Data {
  id(data);
  const owner = object(data.owner);
  return { id: data.id, number: data.number, title: data.title, url: data.url, shortDescription: data.shortDescription ?? "", readme: data.readme ?? "", public: data.public, closed: data.closed,
    owner: { type: owner.__typename, login: owner.login }, items: { totalCount: object(data.items).totalCount }, fields: { totalCount: object(data.fields).totalCount } };
}
function fieldOutput(data: Data): Data {
  return { id: id(data), name: data.name, type: data.__typename, ...(Array.isArray(data.options) && data.options.length ? { options: nodes(data.options).map(option => ({ id: option.id, name: option.name })) } : {}) };
}
function itemOutput(data: Data): Data {
  const content = data.content == null ? {} : object(data.content);
  return { id: id(data), title: content.title ?? "", body: content.body ?? "", type: content.__typename ?? "", ...(content.url ? { url: content.url } : {}) };
}
function detailedItem(data: Data): Data {
  let content: Data | null = null;
  if (data.content) {
    const source = object(data.content);
    if (source.__typename === "DraftIssue") content = { id: source.id, title: source.title, body: source.body, type: source.__typename };
    else if (["Issue", "PullRequest"].includes(String(source.__typename))) content = { title: source.title, body: source.body, type: source.__typename, number: source.number, url: source.url, repository: object(source.repository).nameWithOwner };
  }
  const result: Data = { id: id(data), content };
  for (const value of nodes(object(data.fieldValues).nodes)) {
    const name = String(object(value.field).name);
    const key = name.charAt(0).toLowerCase() + name.slice(1);
    switch (value.__typename) {
      case "ProjectV2ItemFieldTextValue": result[key] = value.text; break;
      case "ProjectV2ItemFieldNumberValue": result[key] = value.number; break;
      case "ProjectV2ItemFieldDateValue": result[key] = value.date; break;
      case "ProjectV2ItemFieldSingleSelectValue": result[key] = value.name; break;
      case "ProjectV2ItemFieldIterationValue": result[key] = { title: value.title, startDate: value.startDate, duration: value.duration, iterationId: value.iterationId }; break;
      case "ProjectV2ItemFieldMilestoneValue": result[key] = value.milestone; break;
      case "ProjectV2ItemFieldRepositoryValue": result[key] = value.repository == null ? "" : object(value.repository).url; break;
      case "ProjectV2ItemFieldLabelValue": result[key] = nodes(object(value.labels).nodes).map(entry => entry.name); break;
      case "ProjectV2ItemFieldPullRequestValue": result[key] = nodes(object(value.pullRequests).nodes).map(entry => entry.url); break;
      case "ProjectV2ItemFieldUserValue": result[key] = nodes(object(value.users).nodes).map(entry => entry.login); break;
      case "ProjectV2ItemFieldReviewerValue": result[key] = nodes(object(value.reviewers).nodes).map(entry => entry.__typename === "Team" ? entry.name : entry.login); break;
    }
  }
  return result;
}

export async function handleRemoteProjectCommand(
  env: ApiHandlerEnv & { readonly http: GhHttpTransport; readonly openBrowser?: GhBrowserOpener | undefined },
  rawArgs: readonly string[],
): Promise<number> {
  const { context, backend, limits, http, writeOut } = env;
  const sub = rawArgs[0] === "ls" ? "list" : rawArgs[0];
  const operations: Record<string, string> = {
    create: "title short-description description readme visibility", list: "limit closed web", view: "web", edit: "title short-description description readme visibility", close: "undo", delete: "", copy: "source-owner target-owner title drafts", "mark-template": "undo",
    "field-list": "limit", "field-create": "name data-type single-select-options", "field-delete": "id", "item-list": "limit", "item-create": "title body", "item-add": "url", "item-edit": "id item-id project-id field-id text number date single-select-option-id iteration-id clear title body", "item-archive": "id item-id undo", "item-delete": "id item-id", link: "repo", unlink: "repo",
  };
  const schemas: FlagSchema[] = [
    ...["owner", "title", "description", "short-description", "readme", "format", "visibility", "name", "data-type", "id", "item-id", "field-id", "project-id", "text", "number", "date", "single-select-option-id", "iteration-id", "body", "url", "source-owner", "target-owner"].map(long => ({ long, type: "string" as const })),
    ...["undo", "closed", "drafts", "clear"].map(long => ({ long, type: "boolean" as const })),
    { long: "single-select-options", type: "string[]" }, { short: "L", long: "limit", type: "string" },
  ];
  const parsed = parseCommandArgs(rawArgs.slice(1), schemas);
  if (!sub || ["help", "--help", "-h"].includes(sub) || parsed.help) {
    await writeOut(`Work with GitHub Projects.\n\nUsage: gh project <command> [flags]\n\nCommands:\n  ${Object.keys(operations).join("\n  ")}\n`);
    return 0;
  }
  if (!(sub in operations)) throw new Error(`unknown command "${sub}" for "gh project"`);
  const allowed = new Set(["owner", "format", "jq", "template", "help", "yes", ...operations[sub]!.split(" ")]);
  for (const name of parsed.flags.keys()) if (!allowed.has(name)) throw new Error(`unknown flag --${name} for gh project ${sub}`);
  if (parsed.positionals.length > 1 || parsed.passthrough.length) throw new Error("too many positional arguments");
  const flag = (name: string) => getStringFlag(parsed, name);
  const bool = (name: string) => getBoolFlag(parsed, name);
  const required = (name: string): string => { const value = flag(name); if (!value) throw new Error(`--${name} is required`); return value; };
  if (flag("format") !== undefined && flag("format") !== "json") throw new Error("--format must be json");
  if ((flag("jq") || flag("template")) && flag("format") !== "json") throw new Error("--jq and --template require --format json");
  if (flag("jq") && flag("template")) throw new Error("--jq and --template cannot be combined");
  if (flag("visibility") !== undefined && !["PUBLIC", "PRIVATE"].includes(flag("visibility")!)) throw new Error("--visibility must be PUBLIC or PRIVATE");
  let count = flag("limit") === undefined ? 30 : Number(flag("limit"));
  if (!Number.isSafeInteger(count) || count < 0) throw new Error("--limit must be a non-negative integer");
  count = Math.min(count === 0 ? 30 : count, limits.maxItems);
  const number = Number(parsed.positionals[0]);
  const needsProject = !["create", "list", "field-delete"].includes(sub) && !(sub === "item-edit" && (!flag("field-id") || flag("project-id")));
  if (needsProject && (!Number.isSafeInteger(number) || number <= 0)) throw new Error("a positive project number is required");
  if (["create", "item-create", "copy"].includes(sub)) required("title");
  if (sub === "item-add") required("url");
  if (["link", "unlink"].includes(sub)) {
    const parts = required("repo").split("/");
    if (parts.length !== 2 || parts.some(part => !part)) throw new Error("repository must include OWNER/REPO");
  }
  if (sub === "field-create") {
    required("name");
    const dataType = required("data-type").toUpperCase();
    if (!["TEXT", "NUMBER", "DATE", "SINGLE_SELECT"].includes(dataType)) throw new Error("unsupported project field data type");
    if (dataType === "SINGLE_SELECT" && getStringArrayFlag(parsed, "single-select-options").length === 0) throw new Error("--single-select-options is required for SINGLE_SELECT");
    if (dataType !== "SINGLE_SELECT" && parsed.flags.has("single-select-options")) throw new Error("--single-select-options requires SINGLE_SELECT");
  }
  const itemId = flag("id") ?? flag("item-id");
  if (["field-delete", "item-edit", "item-archive", "item-delete"].includes(sub) && !itemId) throw new Error("--id is required");
  const valueKeys: Record<string, string> = { text: "text", number: "number", date: "date", "single-select-option-id": "singleSelectOptionId", "iteration-id": "iterationId" };
  const values = Object.keys(valueKeys).filter(name => parsed.flags.has(name));
  if (sub === "item-edit") {
    const draft = parsed.flags.has("title") || parsed.flags.has("body");
    if (draft && (flag("field-id") || values.length || bool("clear"))) throw new Error("draft edits cannot be combined with field edits");
    if (!draft) {
      required("field-id");
      if (values.length + Number(bool("clear")) !== 1) throw new Error("specify exactly one field value or --clear");
      if (flag("number") !== undefined && (flag("number")!.trim() === "" || !Number.isFinite(Number(flag("number"))))) throw new Error("invalid numeric field value");
      if (flag("date") !== undefined) {
        const date = new Date(flag("date")!);
        if (flag("date")!.length !== 10 || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== flag("date")) throw new Error("date must be YYYY-MM-DD");
      }
    }
  }
  const host = context.env.GH_HOST ?? backend.defaultHost;
  const endpoint = host === "github.com" ? "https://api.github.com/graphql" : `https://${host}/api/graphql`;
  const graphql = async (query: string, variables: Data = {}): Promise<Data> => {
    context.signal.throwIfAborted();
    const response = await backend.dispatchHttp({ url: endpoint, method: "POST", headers: { accept: "application/vnd.github+json", "content-type": "application/json" }, body: encodeUtf8(JSON.stringify({ query, variables })), signal: context.signal }, http, limits);
    context.signal.throwIfAborted();
    if (response.status < 200 || response.status >= 300) throw new Error(`HTTP ${response.status}: ${decodeUtf8(response.body)}`);
    const payload = object(JSON.parse(decodeUtf8(response.body)));
    if (Array.isArray(payload.errors) && payload.errors.length) throw new Error(`GraphQL: ${nodes(payload.errors).map(error => String(error.message)).join("; ")}`);
    return object(payload.data);
  };
  const mutate = async (operation: string, input: Data, selection: string): Promise<Data> => object((await graphql(`mutation ProjectMutation($input: ${operation.charAt(0).toUpperCase() + operation.slice(1)}Input!) { ${operation}(input: $input) { ${selection} } }`, { input }))[operation]);
  const emit = async (data: Data, plain = "") => { await writeOut(await formatCommandOutput({ data, jsonFlag: flag("format") === "json" ? "" : undefined, jqFlag: flag("jq"), templateFlag: flag("template"), signal: context.signal, maxOutputBytes: limits.maxOutputBytes }) ?? plain); };
  const owner = async (login?: string): Promise<Data> => {
    const data = object((await graphql(login && login !== "@me" ? "query ProjectOwner($login: String!) { owner: repositoryOwner(login: $login) { id login __typename } }" : "query ProjectOwner { owner: viewer { id login __typename } }", login && login !== "@me" ? { login } : {})).owner);
    id(data);
    if (!["User", "Organization"].includes(String(data.__typename))) throw new Error("unknown project owner type");
    return data;
  };
  const paginate = async (query: string, variables: Data, read: (data: Data) => Data): Promise<{ entries: Data[]; totalCount: unknown }> => {
    const entries: Data[] = [];
    let totalCount: unknown;
    let after: string | null = null;
    const seen = new Set<string>();
    do {
      const page = read(await graphql(query, { ...variables, first: Math.min(100, count - entries.length), after }));
      totalCount = page.totalCount;
      entries.push(...nodes(page.nodes).slice(0, count - entries.length));
      const info = object(page.pageInfo);
      if (!info.hasNextPage || entries.length >= count) break;
      if (typeof info.endCursor !== "string" || !info.endCursor || seen.has(info.endCursor)) throw new Error("GitHub project pagination did not advance");
      seen.add(info.endCursor);
      after = info.endCursor;
    } while (entries.length < count);
    return { entries, totalCount };
  };

  if (sub === "field-delete") {
    const result = await mutate("deleteProjectV2Field", { fieldId: itemId }, `projectV2Field { ${fieldFields} }`);
    await emit(fieldOutput(object(result.projectV2Field))); return 0;
  }
  if (sub === "item-edit" && !flag("field-id")) {
    const node = object((await graphql(`query ProjectDraft($id: ID!) { node(id: $id) { __typename ... on DraftIssue { id title body } ... on ProjectV2Item { content { __typename ... on DraftIssue { id title body } } } } }`, { id: itemId })).node);
    const draft = node.__typename === "ProjectV2Item" ? object(node.content) : node;
    if (draft.__typename !== "DraftIssue") throw new Error("item is not a draft issue");
    const result = await mutate("updateProjectV2DraftIssue", { draftIssueId: id(draft), title: flag("title") ?? draft.title, body: flag("body") ?? draft.body }, "draftIssue { id title body }");
    const updated = object(result.draftIssue);
    id(updated);
    await emit({ ...updated, type: "DraftIssue" }); return 0;
  }
  let project: Data | undefined;
  let projectId = flag("project-id");
  if (!projectId) {
    const selectedOwner = await owner(flag("source-owner") ?? flag("owner"));
    if (sub === "create") {
      let result = object((await mutate("createProjectV2", { ownerId: id(selectedOwner), title: flag("title") }, `projectV2 { ${projectFields} }`)).projectV2);
      if (["description", "short-description", "readme", "visibility"].some(name => parsed.flags.has(name))) {
        const input: Data = { projectId: id(result) };
        if (flag("description") !== undefined || flag("short-description") !== undefined) input.shortDescription = flag("short-description") ?? flag("description");
        if (flag("readme") !== undefined) input.readme = flag("readme");
        if (flag("visibility") !== undefined) input.public = flag("visibility") === "PUBLIC";
        result = object((await mutate("updateProjectV2", input, `projectV2 { ${projectFields} }`)).projectV2);
      }
      await emit(projectOutput(result)); return 0;
    }
    if (sub === "list") {
      if (bool("web")) {
        if (!env.openBrowser) throw new Error("browser opening is not configured");
        await env.openBrowser(`https://${host}/${selectedOwner.__typename === "Organization" ? "orgs" : "users"}/${encodeURIComponent(String(selectedOwner.login))}/projects`); return 0;
      }
      const page = await paginate(`query ProjectList($id: ID!, $first: Int!, $after: String) { owner: node(id: $id) { ... on ${selectedOwner.__typename} { projectsV2(first: $first, after: $after) { totalCount pageInfo { hasNextPage endCursor } nodes { ${projectFields} } } } } }`, { id: id(selectedOwner) }, data => object(object(data.owner).projectsV2));
      const projects = page.entries.filter(entry => bool("closed") || !entry.closed).map(projectOutput);
      await emit({ projects, totalCount: page.totalCount }, projects.map(entry => `${entry.number}\t${entry.title}\t${entry.closed ? "closed" : "open"}\t${entry.id}\n`).join("")); return 0;
    }
    project = object(object((await graphql(`query ProjectByNumber($id: ID!, $number: Int!) { owner: node(id: $id) { ... on ${selectedOwner.__typename} { projectV2(number: $number) { ${projectFields} } } } }`, { id: id(selectedOwner), number })).owner).projectV2);
    projectId = id(project);
  }
  if (sub === "view") {
    if (bool("web")) {
      if (!env.openBrowser) throw new Error("browser opening is not configured");
      const url = new URL(String(project!.url));
      if (url.protocol !== "https:" || url.host !== host) throw new Error("invalid project browser URL");
      await env.openBrowser(url.href); return 0;
    }
    await emit(projectOutput(project!), `Title: ${project!.title}\nNumber: ${project!.number}\nID: ${projectId}\nState: ${project!.closed ? "closed" : "open"}\nURL: ${project!.url}\n`); return 0;
  }
  if (sub === "field-list" || sub === "item-list") {
    const key = sub === "field-list" ? "fields" : "items";
    const valueFields = `${scalarValueFields} ${Object.entries(nestedValueFields).map(([type, { key, selection }]) => `... on ${type} { ${key}(first: ${Math.min(100, limits.maxItems)}) { nodes { ${selection} } pageInfo { hasNextPage endCursor } } field { ... on ProjectV2FieldCommon { id name } } }`).join(" ")}`;
    const selection = sub === "field-list" ? fieldFields : `${itemFields} fieldValues(first: ${Math.min(100, limits.maxItems)}) { nodes { ${valueFields} } pageInfo { hasNextPage endCursor } }`;
    const page = await paginate(`query ProjectConnection($id: ID!, $first: Int!, $after: String) { node(id: $id) { ... on ProjectV2 { ${key}(first: $first, after: $after) { totalCount pageInfo { hasNextPage endCursor } nodes { ${selection} } } } } }`, { id: projectId }, data => object(object(data.node)[key]));
    if (sub === "item-list") {
      for (const entry of page.entries) {
        let values = object(entry.fieldValues);
        const collected: Data[] = [];
        const seen = new Set<string>();
        for (;;) {
          if (!Array.isArray(values.nodes)) throw new Error("invalid GitHub project connection");
          let size = collected.length;
          for (const value of values.nodes) {
            if (value !== null && ++size > limits.maxItems) throw new Error("gh item limit exceeded");
          }
          for (const value of values.nodes) {
            if (value !== null) collected.push(object(value));
          }
          const info = values.pageInfo == null ? {} : object(values.pageInfo);
          if (!info.hasNextPage) break;
          if (collected.length >= limits.maxItems) throw new Error("gh item limit exceeded");
          const after = String(info.endCursor ?? "");
          if (!after || seen.has(after)) throw new Error("GitHub project field pagination did not advance");
          seen.add(after);
          const data = await graphql(`query ProjectItemValues($id: ID!, $first: Int!, $after: String!) { node(id: $id) { ... on ProjectV2Item { fieldValues(first: $first, after: $after) { nodes { ${valueFields} } pageInfo { hasNextPage endCursor } } } } }`, { id: id(entry), first: Math.min(100, limits.maxItems - collected.length), after });
          values = object(object(data.node).fieldValues);
        }
        for (const value of collected) {
          const nested = nestedValueFields[String(value.__typename)];
          if (!nested) continue;
          let connection = object(value[nested.key]);
          const entries: Data[] = [];
          const cursors = new Set<string>();
          for (;;) {
            context.signal.throwIfAborted();
            if (!Array.isArray(connection.nodes)) throw new Error("invalid GitHub project connection");
            let size = entries.length;
            for (const node of connection.nodes) {
              if (node !== null && ++size > limits.maxItems) throw new Error("gh item limit exceeded");
            }
            for (const node of connection.nodes) {
              if (node !== null) entries.push(object(node));
            }
            const info = object(connection.pageInfo);
            if (info.hasNextPage === false) break;
            if (info.hasNextPage !== true) throw new Error("invalid GitHub project connection pageInfo");
            if (entries.length >= limits.maxItems) throw new Error("gh item limit exceeded");
            const after = info.endCursor;
            if (typeof after !== "string" || !after || cursors.has(after)) throw new Error("GitHub project field pagination did not advance");
            cursors.add(after);
            const name = object(value.field).name;
            if (typeof name !== "string") throw new Error("invalid GitHub project field name");
            const data = await graphql(`query ProjectFieldValue($id: ID!, $name: String!, $first: Int!, $after: String!) { node(id: $id) { ... on ProjectV2Item { fieldValueByName(name: $name) { ... on ${value.__typename} { ${nested.key}(first: $first, after: $after) { nodes { ${nested.selection} } pageInfo { hasNextPage endCursor } } } } } } }`, { id: id(entry), name, first: Math.min(100, limits.maxItems - entries.length), after });
            connection = object(object(object(data.node).fieldValueByName)[nested.key]);
          }
          value[nested.key] = { nodes: entries };
        }
        entry.fieldValues = { nodes: collected };
      }
    }
    const entries = page.entries.map(sub === "field-list" ? fieldOutput : detailedItem);
    const plain = page.entries.map(entry => {
      if (sub === "field-list") return `${entry.name}\t${entry.__typename}\t${entry.id}\n`;
      const content = entry.content == null ? {} : object(entry.content);
      return `${content.__typename ?? ""}\t${content.title ?? ""}\t${content.number ?? ""}\t${content.repository ? object(content.repository).nameWithOwner : ""}\t${entry.id}\n`;
    }).join("");
    await emit({ [key]: entries, totalCount: page.totalCount }, plain); return 0;
  }
  if (["edit", "close", "delete", "mark-template", "copy"].includes(sub)) {
    let operation = "updateProjectV2";
    const input: Data = { projectId };
    if (sub === "edit") {
      if (flag("title") !== undefined) input.title = flag("title");
      if (flag("short-description") !== undefined || flag("description") !== undefined) input.shortDescription = flag("short-description") ?? flag("description");
      if (flag("readme") !== undefined) input.readme = flag("readme");
      if (flag("visibility") !== undefined) input.public = flag("visibility") === "PUBLIC";
      if (Object.keys(input).length === 1) throw new Error("no project changes specified");
    } else if (sub === "close") input.closed = !bool("undo");
    else if (sub === "delete") operation = "deleteProjectV2";
    else if (sub === "mark-template") operation = bool("undo") ? "unmarkProjectV2AsTemplate" : "markProjectV2AsTemplate";
    else {
      operation = "copyProjectV2";
      input.ownerId = id(await owner(flag("target-owner") ?? flag("owner")));
      input.title = flag("title"); input.includeDraftIssues = bool("drafts");
    }
    const result = await mutate(operation, input, `projectV2 { ${projectFields} }`);
    await emit(projectOutput(object(result.projectV2))); return 0;
  }
  if (sub === "field-create") {
    const dataType = flag("data-type")!.toUpperCase();
    const input: Data = { projectId, name: flag("name"), dataType };
    if (dataType === "SINGLE_SELECT") input.singleSelectOptions = getStringArrayFlag(parsed, "single-select-options").map(name => ({ name, color: "GRAY", description: "" }));
    const result = await mutate("createProjectV2Field", input, `projectV2Field { ${fieldFields} }`);
    await emit(fieldOutput(object(result.projectV2Field))); return 0;
  }
  if (sub === "link" || sub === "unlink") {
    const [owner, name] = flag("repo")!.split("/");
    const repository = object((await graphql("query ProjectRepository($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { id } }", { owner, name })).repository);
    await mutate(`${sub}ProjectV2${sub === "link" ? "To" : "From"}Repository`, { projectId, repositoryId: id(repository) }, "clientMutationId"); return 0;
  }
  let operation: string;
  let selection = "item";
  const input: Data = { projectId };
  if (sub === "item-create") {
    operation = "addProjectV2DraftIssue"; selection = "projectItem";
    input.title = flag("title"); input.body = flag("body") ?? "";
  } else if (sub === "item-add") {
    const url = new URL(flag("url")!);
    if (url.protocol !== "https:" || url.host !== host || url.username || url.password) throw new Error("item URL must use the configured GitHub host");
    const resource = object((await graphql("query ProjectResource($url: URI!) { resource(url: $url) { __typename ... on Issue { id } ... on PullRequest { id } } }", { url: url.href })).resource);
    if (!["Issue", "PullRequest"].includes(String(resource.__typename))) throw new Error("URL does not reference an issue or pull request");
    operation = "addProjectV2ItemById"; input.contentId = id(resource);
  } else {
    input.itemId = itemId;
    if (sub === "item-edit") {
      operation = bool("clear") ? "clearProjectV2ItemFieldValue" : "updateProjectV2ItemFieldValue"; selection = "projectV2Item";
      input.fieldId = flag("field-id");
      if (!bool("clear")) { const name = values[0]!; input.value = { [valueKeys[name]!]: name === "number" ? Number(flag(name)) : flag(name) }; }
    } else if (sub === "item-archive") operation = bool("undo") ? "unarchiveProjectV2Item" : "archiveProjectV2Item";
    else operation = "deleteProjectV2Item";
  }
  const result = await mutate(operation, input, operation === "deleteProjectV2Item" ? "deletedItemId" : `${selection} { ${itemFields} }`);
  if (operation === "deleteProjectV2Item") await emit({ id: id({ id: result.deletedItemId }) });
  else await emit(itemOutput(object(result[selection])));
  return 0;
}
