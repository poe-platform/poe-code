import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGhCommand, createGitHubBackend, type GhCommandOptions, type GhHttpRequest, type GhHttpResponse } from "./index.js";

const project = { id: "PVT_live", number: 7, title: "Roadmap", url: "https://github.com/orgs/team/projects/7", shortDescription: "Plans", readme: "Details", public: false, closed: false, owner: { __typename: "Organization", login: "team" }, items: { totalCount: 3 }, fields: { totalCount: 2 } };
const field = { __typename: "ProjectV2SingleSelectField", id: "PVTSSF_live", name: "Status", dataType: "SINGLE_SELECT", options: [{ id: "option", name: "Done" }] };
const item = { id: "PVTI_live", content: { __typename: "Issue", id: "I_live", title: "Bug", body: "Fix", number: 4, url: "https://github.com/team/repo/issues/4", repository: { nameWithOwner: "team/repo" } }, fieldValues: { nodes: [{ __typename: "ProjectV2ItemFieldSingleSelectValue", name: "Done", field: { id: field.id, name: "Status" } }] } };
function json(data: unknown, status = 200): GhHttpResponse { return { status, headers: {}, body: new TextEncoder().encode(JSON.stringify(data)) }; }
function connection(nodes: unknown[], totalCount = nodes.length, endCursor: string | null = null) { return { nodes, totalCount, pageInfo: { hasNextPage: endCursor !== null, endCursor } }; }
function harness(reply: (query: string, variables: Record<string, any>, request: GhHttpRequest) => GhHttpResponse = query => {
  if (query.includes("ProjectOwner")) return json({ data: { owner: { id: "O_live", __typename: "Organization", login: "team" } } });
  if (query.includes("ProjectByNumber")) return json({ data: { owner: { projectV2: project } } });
  throw new Error(`Unexpected query: ${query}`);
}, options: GhCommandOptions = {}) {
  const requests: Array<{ query: string; variables: Record<string, any>; request: GhHttpRequest }> = [];
  const backend = createGitHubBackend();
  const command = createGhCommand({ backend, ...options, http: async request => {
    const { query, variables } = JSON.parse(new TextDecoder().decode(request.body));
    requests.push({ query, variables, request });
    return reply(query, variables, request);
  } });
  return { backend, requests, async run(args: string[], env: Record<string, string> = {}, signal = new AbortController().signal) {
    let stdout = ""; let stderr = "";
    const result = await command.execute({ command: "gh", args: ["project", ...args], cwd: "/", env, fs: createMemoryFuseFileSystem(), signal,
      stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(backend.projects.size, 0, "HTTP must never mutate offline projects");
    return { ...result, stdout, stderr };
  } };
}
function fixture(query: string) {
  if (query.includes("ProjectOwner")) return json({ data: { owner: { id: "O_live", __typename: "Organization", login: "team" } } });
  if (query.includes("ProjectByNumber")) return json({ data: { owner: { projectV2: project } } });
  throw new Error(`Unexpected query: ${query}`);
}

test("project view uses real owner and project IDs with native JSON, jq and template output", async () => {
  const h = harness();
  const result = await h.run(["view", "7", "--owner", "team", "--format", "json"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { ...project, owner: { type: "Organization", login: "team" } });
  assert.deepEqual(h.requests[0]!.variables, { login: "team" });
  assert.deepEqual(h.requests[1]!.variables, { id: "O_live", number: 7 });
  assert.equal(h.requests[0]!.request.url, "https://api.github.com/graphql");
  assert.equal(h.requests[0]!.request.headers.authorization, undefined);
  assert.equal((await harness().run(["view", "7", "--format", "json", "--jq", ".owner.login"])).stdout, "team\n");
  assert.equal((await harness().run(["view", "7", "--format", "json", "--template", "{{.title}} {{.items.totalCount}}"])).stdout, "Roadmap 3\n");
});

test("project list uses cursor pages, closed filtering, totals and enterprise viewer", async () => {
  const h = harness((query, variables) => {
    if (query.includes("ProjectOwner")) { assert.ok(query.includes("viewer")); return json({ data: { owner: { id: "U_live", __typename: "User", login: "me" } } }); }
    assert.equal(variables.first, variables.after ? 1 : 2);
    return json({ data: { owner: { projectsV2: variables.after ? connection([{ ...project, number: 8 }], 9) : connection([{ ...project, closed: true }], 9, "next") } } });
  });
  const result = await h.run(["ls", "--owner", "@me", "--limit", "2", "--format", "json"], { GH_HOST: "git.example.com" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).projects.map((p: any) => p.number), [8]);
  assert.equal(JSON.parse(result.stdout).totalCount, 9);
  assert.equal(h.requests[2]!.variables.after, "next");
  assert.equal(h.requests[0]!.request.url, "https://git.example.com/api/graphql");
});

test("project fields and items retain native shapes and page without truncating totals", async () => {
  for (const sub of ["field-list", "item-list"]) {
    const h = harness((query, variables) => {
      if (query.includes("ProjectConnection")) return json({ data: { node: { [sub === "field-list" ? "fields" : "items"]: connection([sub === "field-list" ? field : item], 12, variables.after ? null : "next") } } });
      return fixture(query);
    });
    const result = await h.run([sub, "7", "--owner", "team", "-L", "2", "--format", "json"]);
    assert.equal(result.exitCode, 0, result.stderr);
    const data = JSON.parse(result.stdout);
    assert.equal(data.totalCount, 12);
    if (sub === "field-list") assert.deepEqual(data.fields, Array(2).fill({ id: field.id, name: "Status", type: field.__typename, options: field.options }));
    else assert.deepEqual(data.items, Array(2).fill({ id: item.id, content: { type: "Issue", title: "Bug", body: "Fix", number: 4, url: item.content.url, repository: "team/repo" }, status: "Done" }));
  }
});

test("project mutation forms send actual GraphQL inputs and return server results", async () => {
  const cases: Array<{ args: string[]; operation: string; input: Record<string, unknown>; payload: Record<string, unknown> }> = [
    { args: ["create", "--title", "New"], operation: "createProjectV2", input: { ownerId: "O_live", title: "New" }, payload: { projectV2: project } },
    { args: ["edit", "7", "--title", "New", "--description", "Desc", "--readme", "", "--visibility", "PUBLIC"], operation: "updateProjectV2", input: { projectId: project.id, title: "New", shortDescription: "Desc", readme: "", public: true }, payload: { projectV2: project } },
    { args: ["close", "7"], operation: "updateProjectV2", input: { projectId: project.id, closed: true }, payload: { projectV2: project } },
    { args: ["close", "7", "--undo"], operation: "updateProjectV2", input: { projectId: project.id, closed: false }, payload: { projectV2: project } },
    { args: ["delete", "7"], operation: "deleteProjectV2", input: { projectId: project.id }, payload: { projectV2: project } },
    { args: ["mark-template", "7"], operation: "markProjectV2AsTemplate", input: { projectId: project.id }, payload: { projectV2: project } },
    { args: ["mark-template", "7", "--undo"], operation: "unmarkProjectV2AsTemplate", input: { projectId: project.id }, payload: { projectV2: project } },
    { args: ["field-create", "7", "--name", "Status", "--data-type", "SINGLE_SELECT", "--single-select-options", "Todo,Done"], operation: "createProjectV2Field", input: { projectId: project.id, name: "Status", dataType: "SINGLE_SELECT", singleSelectOptions: [{ name: "Todo", color: "GRAY", description: "" }, { name: "Done", color: "GRAY", description: "" }] }, payload: { projectV2Field: field } },
    { args: ["field-delete", "--id", field.id], operation: "deleteProjectV2Field", input: { fieldId: field.id }, payload: { projectV2Field: field } },
    { args: ["item-create", "7", "--title", "Draft", "--body", "Body"], operation: "addProjectV2DraftIssue", input: { projectId: project.id, title: "Draft", body: "Body" }, payload: { projectItem: item } },
    { args: ["item-archive", "7", "--id", item.id], operation: "archiveProjectV2Item", input: { projectId: project.id, itemId: item.id }, payload: { item } },
    { args: ["item-archive", "7", "--id", item.id, "--undo"], operation: "unarchiveProjectV2Item", input: { projectId: project.id, itemId: item.id }, payload: { item } },
    { args: ["item-delete", "7", "--id", item.id], operation: "deleteProjectV2Item", input: { projectId: project.id, itemId: item.id }, payload: { deletedItemId: item.id } },
  ];
  for (const c of cases) {
    const h = harness((query, variables) => {
      if (!query.startsWith("mutation")) return fixture(query);
      assert.ok(query.includes(`${c.operation}(input: $input)`), query);
      assert.deepEqual(variables.input, c.input);
      return json({ data: { [c.operation]: c.payload } });
    });
    const result = await h.run([...c.args, "--owner", "team", "--format", "json"]);
    assert.equal(result.exitCode, 0, `${c.operation}: ${result.stderr}`);
    assert.equal(JSON.parse(result.stdout).id, c.payload.projectV2 ? project.id : c.payload.projectV2Field ? field.id : item.id);
    assert.equal(h.requests.filter(r => r.query.startsWith("mutation")).length, 1);
  }
});

test("project item-add resolves content URL and link/unlink resolve repository node IDs", async () => {
  for (const sub of ["item-add", "link", "unlink"]) {
    const h = harness((query, variables) => {
      if (query.includes("ProjectResource")) return json({ data: { resource: { __typename: "Issue", id: "I_live" } } });
      if (query.includes("ProjectRepository")) return json({ data: { repository: { id: "R_live" } } });
      if (query.startsWith("mutation")) {
        const operation = sub === "item-add" ? "addProjectV2ItemById" : `${sub}ProjectV2${sub === "link" ? "To" : "From"}Repository`;
        assert.ok(query.includes(operation));
        assert.deepEqual(variables.input, { projectId: project.id, [sub === "item-add" ? "contentId" : "repositoryId"]: sub === "item-add" ? "I_live" : "R_live" });
        return json({ data: { [operation]: sub === "item-add" ? { item } : { clientMutationId: null } } });
      }
      return fixture(query);
    });
    const result = await h.run([sub, "7", "--owner", "team", ...(sub === "item-add" ? ["--url", item.content.url, "--format", "json"] : ["--repo", "team/repo"])]);
    assert.equal(result.exitCode, 0, result.stderr);
    if (sub === "item-add") assert.deepEqual(JSON.parse(result.stdout), { id: item.id, type: "Issue", title: "Bug", body: "Fix", url: item.content.url });
    else assert.equal(result.stdout, "");
  }
});

test("project item-edit distinguishes draft IDs from project item IDs and edits one typed value", async () => {
  for (const [flag, value, key] of [["text", "", "text"], ["number", "0", "number"], ["date", "2026-12-11", "date"], ["single-select-option-id", "option", "singleSelectOptionId"], ["iteration-id", "iteration", "iterationId"], ["clear", "", ""]]) {
    const h = harness((query, variables) => {
      const operation = flag === "clear" ? "clearProjectV2ItemFieldValue" : "updateProjectV2ItemFieldValue";
      assert.ok(query.includes(operation));
      assert.deepEqual(variables.input, { projectId: project.id, itemId: item.id, fieldId: field.id, ...(flag === "clear" ? {} : { value: { [key!]: flag === "number" ? 0 : value } }) });
      return json({ data: { [operation]: { projectV2Item: item } } });
    });
    const result = await h.run(["item-edit", "--project-id", project.id, "--id", item.id, "--field-id", field.id, `--${flag}`, ...(flag === "clear" ? [] : [value!]), "--format", "json"]);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  const h = harness((query, variables) => {
    if (query.includes("ProjectDraft")) return json({ data: { node: { __typename: "ProjectV2Item", content: { __typename: "DraftIssue", id: "DI_live", title: "Before", body: "Body" } } } });
    assert.deepEqual(variables.input, { draftIssueId: "DI_live", title: "After", body: "Body" });
    return json({ data: { updateProjectV2DraftIssue: { draftIssue: { id: "DI_live", title: "After", body: "Body" } } } });
  });
  const result = await h.run(["item-edit", "--id", item.id, "--title", "After", "--format", "json"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { id: "DI_live", title: "After", body: "Body", type: "DraftIssue" });
});

test("project copy resolves the target owner separately", async () => {
  const h = harness((query, variables) => {
    if (query.includes("ProjectOwner") && variables.login === "target") return json({ data: { owner: { id: "U_target", __typename: "User", login: "target" } } });
    if (query.startsWith("mutation")) {
      assert.ok(query.includes("copyProjectV2"));
      assert.deepEqual(variables.input, { projectId: project.id, ownerId: "U_target", title: "Copy", includeDraftIssues: true });
      return json({ data: { copyProjectV2: { projectV2: { ...project, id: "PVT_copy" } } } });
    }
    return fixture(query);
  });
  const result = await h.run(["copy", "7", "--source-owner", "team", "--target-owner", "target", "--title", "Copy", "--drafts", "--format", "json"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).id, "PVT_copy");
});

test("project failures, invalid inputs, budgets, and cancellation never report success", async () => {
  for (const response of [json({ errors: [{ message: "Denied" }], data: { owner: null } }), json({ data: { owner: null } }), json({ message: "Forbidden" }, 403)]) {
    const result = await harness(() => response).run(["view", "7", "--owner", "team"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
  }
  for (const args of [["view", "not-a-number"], ["item-add", "7"], ["field-create", "7", "--name", "Field", "--data-type", "BOGUS"], ["item-edit", "--id", item.id, "--field-id", field.id, "--project-id", project.id, "--text", "x", "--number", "3"], ["view", "7", "--unknown"], ["view", "7", "--jq", ".id"]]) {
    const h = harness();
    const result = await h.run(args);
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(h.requests.length, 0, args.join(" "));
  }
  const bounded = harness(fixture, { limits: { maxHttpRequests: 1 } });
  assert.match((await bounded.run(["view", "7"])).stderr, /HTTP request limit/u);
  const controller = new AbortController();
  const cancelled = harness(() => { controller.abort(); return json({ data: {} }); });
  await assert.rejects(cancelled.run(["view", "7"], {}, controller.signal), { name: "AbortError" });
});

test("project pagination rejects missing and repeated cursors and obeys item and byte budgets", async () => {
  for (const endCursor of [null, "same"]) {
    const h = harness(query => query.includes("ProjectList") ? json({ data: { owner: { projectsV2: { nodes: [], totalCount: 10, pageInfo: { hasNextPage: true, endCursor } } } } }) : fixture(query));
    const result = await h.run(["list", "--format", "json"]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /pagination did not advance/u);
    assert.equal(result.stdout, "");
    assert.ok(h.requests.length <= 3);
  }
  const bounded = harness(query => query.includes("ProjectList") ? json({ data: { owner: { projectsV2: connection([project, project], 50, "more") } } }) : fixture(query), { limits: { maxItems: 1 } });
  const result = await bounded.run(["list", "-L", "100", "--format", "json"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).projects.length, 1);
  assert.equal(bounded.requests[1]!.variables.first, 1);
  const bytes = harness(fixture, { limits: { maxHttpBytes: 1 } });
  assert.match((await bytes.run(["view", "7"])).stderr, /HTTP byte limit/u);
  assert.equal(bytes.requests.length, 0);
  const output = harness(fixture, { limits: { maxOutputBytes: 8 } });
  assert.equal((await output.run(["view", "7", "--format", "json"])).exitCode, 1);
});

test("project item field values page and retain native scalar, list and iteration values", async () => {
  const fieldValue = (type: string, name: string, values: Record<string, unknown>) => ({ __typename: `ProjectV2ItemField${type}Value`, field: { id: name, name }, ...values });
  const initial = [
    fieldValue("Text", "Title", { text: "Bug" }), fieldValue("Number", "Estimate", { number: 0 }), fieldValue("Date", "Due", { date: "2026-12-11" }),
    fieldValue("Iteration", "Sprint", { title: "One", startDate: "2026-12-11", duration: 14, iterationId: "ITER" }),
    fieldValue("Milestone", "Milestone", { milestone: { title: "v1", description: "First", dueOn: null } }),
    fieldValue("Repository", "Repository", { repository: { url: "https://github.com/team/repo" } }),
    fieldValue("Label", "Labels", { labels: connection([{ name: "bug" }]) }),
    fieldValue("User", "Assignees", { users: connection([{ login: "human" }]) }),
    fieldValue("PullRequest", "Linked pull requests", { pullRequests: connection([{ url: "pull-url" }]) }),
  ];
  const h = harness(query => {
    if (query.includes("ProjectConnection")) return json({ data: { node: { items: connection([{ ...item, fieldValues: connection(initial, 10, "values-next") }]) } } });
    if (query.includes("ProjectItemValues")) return json({ data: { node: { fieldValues: connection([fieldValue("Reviewer", "Reviewers", { reviewers: connection([{ __typename: "Team", name: "Maintainers" }, { __typename: "User", login: "reviewer" }]) })]) } } });
    return fixture(query);
  });
  const result = await h.run(["item-list", "7", "--format", "json"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).items[0], { id: item.id, content: { type: "Issue", title: "Bug", body: "Fix", number: 4, url: item.content.url, repository: "team/repo" }, title: "Bug", estimate: 0, due: "2026-12-11", sprint: { title: "One", startDate: "2026-12-11", duration: 14, iterationId: "ITER" }, milestone: { title: "v1", description: "First", dueOn: null }, repository: "https://github.com/team/repo", labels: ["bug"], assignees: ["human"], "linked pull requests": ["pull-url"], reviewers: ["Maintainers", "reviewer"] });
  assert.deepEqual(h.requests.at(-1)!.variables, { id: item.id, first: 100, after: "values-next" });
});

test("project item field values reject overflow on initial and continuation pages without partial output", async () => {
  const text = (name: string) => ({ __typename: "ProjectV2ItemFieldTextValue", field: { id: name, name }, text: name });
  for (const [maxItems, initial, next, cursor] of [
    [1, [text("First"), text("Second")], [], null],
    [1, [text("First")], [text("Second")], "next"],
    [2, [text("First")], [text("Second"), text("Third")], "next"],
  ] as const) {
    const h = harness(query => {
      if (query.includes("ProjectConnection")) return json({ data: { node: { items: connection([{ ...item, fieldValues: connection([...initial], 3, cursor) }]) } } });
      if (query.includes("ProjectItemValues")) return json({ data: { node: { fieldValues: connection([...next]) } } });
      return fixture(query);
    }, { limits: { maxItems } });
    const result = await h.run(["item-list", "7", "--owner", "team", "--format", "json"]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /gh item limit exceeded/u);
    assert.equal(result.stdout, "");
    assert.equal(h.requests.length, maxItems === 1 ? 3 : 4);
  }
});

test("project item field value requests fit remaining capacity independently of item limit", async () => {
  for (const maxItems of [1, 3, Infinity]) {
    const text = (name: string) => ({ __typename: "ProjectV2ItemFieldTextValue", field: { id: name, name }, text: name });
    const h = harness((query, variables) => {
      if (query.includes("ProjectConnection")) {
        assert.ok(query.includes(`fieldValues(first: ${Math.min(100, maxItems)})`));
        return json({ data: { node: { items: connection([{ ...item, fieldValues: connection([text("First")], maxItems === 1 ? 1 : 3, maxItems === 1 ? null : "next") }]) } } });
      }
      if (query.includes("ProjectItemValues")) {
        assert.ok(query.includes("fieldValues(first: $first, after: $after)"));
        assert.equal(variables.first, Math.min(100, maxItems - (variables.after === "next" ? 1 : 2)));
        return json({ data: { node: { fieldValues: connection([text(variables.after === "next" ? "Second" : "Third")], 3, variables.after === "next" ? "last" : null) } } });
      }
      return fixture(query);
    }, { limits: { maxItems } });
    const result = await h.run(["item-list", "7", "--limit", "1", "--format", "json"]);
    assert.equal(result.exitCode, 0, result.stderr);
    const [entry] = JSON.parse(result.stdout).items;
    assert.equal(entry.first, "First");
    if (maxItems !== 1) {
      assert.equal(entry.second, "Second");
      assert.equal(entry.third, "Third");
    }
    assert.equal(h.requests.length, maxItems === 1 ? 3 : 5);
  }
});

test("project creation applies its accepted metadata flags to the created project", async () => {
  const h = harness((query, variables) => {
    if (query.includes("createProjectV2")) return json({ data: { createProjectV2: { projectV2: { ...project, id: "PVT_created" } } } });
    if (query.includes("updateProjectV2")) {
      assert.deepEqual(variables.input, { projectId: "PVT_created", shortDescription: "Summary", readme: "Readme", public: false });
      return json({ data: { updateProjectV2: { projectV2: { ...project, id: "PVT_created", shortDescription: "Summary" } } } });
    }
    return fixture(query);
  });
  const result = await h.run(["create", "--title", "New", "--short-description", "Summary", "--readme", "Readme", "--visibility", "PRIVATE", "--format", "json"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).shortDescription, "Summary");
});

test("project mutation errors and absent result IDs cannot become successful writes", async () => {
  for (const response of [json({ errors: [{ message: "Write denied" }] }), json({ data: { deleteProjectV2Item: { deletedItemId: null } } }), json({ data: { deleteProjectV2Item: null } })]) {
    const h = harness(query => query.startsWith("mutation") ? response : fixture(query));
    const result = await h.run(["item-delete", "7", "--id", item.id, "--format", "json"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
  }
});

test("project draft edits preserve omitted fields when passed a native draft issue ID", async () => {
  const h = harness((query, variables) => {
    if (query.includes("ProjectDraft")) return json({ data: { node: { __typename: "DraftIssue", id: "DI_live", title: "Before", body: "Body" } } });
    assert.deepEqual(variables.input, { draftIssueId: "DI_live", title: "Before", body: "" });
    return json({ data: { updateProjectV2DraftIssue: { draftIssue: { id: "DI_live", title: "Before", body: "" } } } });
  });
  const result = await h.run(["item-edit", "--id", "DI_live", "--body", ""]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "", "native non-interactive mutations are silent without --format json");
});

test("project item-list plain output includes native issue number column", async () => {
  const h = harness(query => query.includes("ProjectConnection") ? json({ data: { node: { items: connection([item, { id: "PVTI_draft", content: { __typename: "DraftIssue", id: "DI_live", title: "Draft", body: "" }, fieldValues: { nodes: [] } }]) } } }) : fixture(query));
  const result = await h.run(["item-list", "7"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "Issue\tBug\t4\tteam/repo\tPVTI_live\nDraftIssue\tDraft\t\t\tPVTI_draft\n");
});

test("project nested field connections collect every page independently of the item limit", async () => {
  const cases = [
    { type: "Label", key: "labels", selection: "name", entry: (n: number) => ({ name: `label${n}` }), output: (n: number) => `label${n}` },
    { type: "User", key: "users", selection: "login", entry: (n: number) => ({ login: `user${n}` }), output: (n: number) => `user${n}` },
    { type: "PullRequest", key: "pullRequests", selection: "url", entry: (n: number) => ({ url: `https://github.com/team/repo/pull/${n}` }), output: (n: number) => `https://github.com/team/repo/pull/${n}` },
    { type: "Reviewer", key: "reviewers", selection: "__typename ... on User { login } ... on Team { name }", entry: (n: number) => n % 2 ? { __typename: "User", login: `user${n}` } : { __typename: "Team", name: `team${n}` }, output: (n: number) => n % 2 ? `user${n}` : `team${n}` },
  ];
  for (const c of cases) {
    for (const maxItems of [20, 1, Infinity]) {
      const size = maxItems === 1 ? 1 : 11;
      const laterFieldPage = c.type !== "Label" && maxItems !== 1;
      const value = { __typename: `ProjectV2ItemField${c.type}Value`, field: { id: "FIELD_live", name: c.key }, [c.key]: connection(Array.from({ length: Math.min(10, size) }, (_, i) => c.entry(i + 1)), size, size > 10 ? "nested-next" : null) };
      const h = harness((query, variables) => {
        if (query.includes("ProjectConnection")) {
          assert.equal(variables.first, 1);
          return json({ data: { node: { items: connection([{ ...item, fieldValues: connection(laterFieldPage ? [] : [value], 1, laterFieldPage ? "fields-next" : null) }], 50) } } });
        }
        if (query.includes("ProjectItemValues")) return json({ data: { node: { fieldValues: connection([value]) } } });
        if (query.includes("ProjectFieldValue")) {
          assert.ok(query.includes(`... on ${value.__typename}`));
          assert.ok(query.includes(`${c.key}(first: $first, after: $after)`));
          assert.ok(query.includes(`nodes { ${c.selection} }`));
          assert.ok(query.includes("pageInfo { hasNextPage endCursor }"));
          assert.ok(query.includes("... on ProjectV2Item { fieldValueByName(name: $name)"));
          assert.deepEqual(variables, { id: item.id, name: c.key, first: Math.min(100, maxItems - 10), after: "nested-next" });
          return json({ data: { node: { fieldValueByName: { [c.key]: connection([c.entry(11)]) } } } });
        }
        return fixture(query);
      }, { limits: { maxItems } });
      const result = await h.run(["item-list", "7", "--owner", "team", "--limit", "1", "--format", "json"]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout).items[0][c.key], Array.from({ length: size }, (_, i) => c.output(i + 1)));
      assert.equal(JSON.parse(result.stdout).totalCount, 50);
      assert.ok(h.requests[2]!.query.includes(`... on ${value.__typename} { ${c.key}(first: ${Math.min(100, maxItems)})`));
      assert.equal(h.requests.length, 3 + Number(size > 10) + Number(laterFieldPage));
    }
  }
});

test("project nested field pagination rejects incomplete or over-budget results without output", async () => {
  const label = { name: "bug" };
  const cases = [
    { name: "initial overflow", maxItems: 1, initial: connection([label, label]), next: connection([]), error: /item limit/, requests: 3 },
    { name: "capacity exhausted", maxItems: 1, initial: connection([label], 2, "next"), next: connection([]), error: /item limit/, requests: 3 },
    { name: "continuation overflow", maxItems: 2, initial: connection([label], 3, "next"), next: connection([label, label]), error: /item limit/, requests: 4 },
    { name: "missing cursor", initial: { ...connection([label]), pageInfo: { hasNextPage: true, endCursor: null } }, next: connection([]), error: /pagination did not advance/, requests: 3 },
    { name: "invalid cursor", initial: { ...connection([label]), pageInfo: { hasNextPage: true, endCursor: 1 } }, next: connection([]), error: /pagination did not advance/, requests: 3 },
    { name: "repeated cursor", initial: connection([], 1, "same"), next: connection([], 1, "same"), error: /pagination did not advance/, requests: 4 },
    { name: "missing metadata", initial: { nodes: [label] }, next: connection([]), error: /invalid or missing/, requests: 3 },
    { name: "HTTP failure", initial: connection([label], 2, "next"), response: json({ message: "Denied" }, 403), error: /HTTP 403/, requests: 4 },
    { name: "GraphQL failure", initial: connection([label], 2, "next"), response: json({ errors: [{ message: "Denied" }], data: { node: { fieldValueByName: { labels: connection([label]) } } } }), error: /GraphQL: Denied/, requests: 4 },
    { name: "request budget", initial: connection([label], 2, "next"), next: connection([label]), maxHttpRequests: 3, error: /HTTP request limit/, requests: 3 },
    { name: "byte budget", initial: connection([label], 2, "next"), response: json({ data: { node: { fieldValueByName: { labels: connection([{ name: "x".repeat(20000) }]) } } } }), maxHttpBytes: 16000, error: /HTTP byte limit/, requests: 4 },
  ];
  for (const c of cases) {
    const h = harness(query => {
      if (query.includes("ProjectConnection")) return json({ data: { node: { items: connection([{ ...item, fieldValues: connection([{ __typename: "ProjectV2ItemFieldLabelValue", field: { name: "Labels" }, labels: c.initial }]) }]) } } });
      if (query.includes("ProjectFieldValue")) return c.response ?? json({ data: { node: { fieldValueByName: { labels: c.next } } } });
      return fixture(query);
    }, { limits: { maxItems: c.maxItems ?? 20, ...(c.maxHttpRequests && { maxHttpRequests: c.maxHttpRequests }), ...(c.maxHttpBytes && { maxHttpBytes: c.maxHttpBytes }) } });
    const result = await h.run(["item-list", "7", "--format", "json"]);
    assert.equal(result.exitCode, 1, c.name);
    assert.match(result.stderr, c.error, c.name);
    assert.equal(result.stdout, "", c.name);
    assert.equal(h.requests.length, c.requests, c.name);
  }
});

test("project nested field pagination observes cancellation between pages", async () => {
  const controller = new AbortController();
  const h = harness(query => {
    if (query.includes("ProjectConnection")) return json({ data: { node: { items: connection([{ ...item, fieldValues: connection([{ __typename: "ProjectV2ItemFieldLabelValue", field: { name: "Labels" }, labels: connection([{ name: "first" }], 3, "next") }]) }]) } } });
    if (query.includes("ProjectFieldValue")) {
      controller.abort();
      return json({ data: { node: { fieldValueByName: { labels: connection([{ name: "second" }], 3, "last") } } } });
    }
    return fixture(query);
  });
  await assert.rejects(h.run(["item-list", "7", "--format", "json"], {}, controller.signal), { name: "AbortError" });
  assert.equal(h.requests.length, 4);
});
