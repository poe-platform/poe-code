import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGhCommand } from "./index.js";
import { loadGraphqlFields } from "./graphql.js";

for (const state of ["FAILURE", "PENDING", "SUCCESS"]) {
  for (const required of [false, true]) {
    for (const maxItems of [1, 2]) {
      test(`HTTP checks ${state}, required=${required}, maxItems=${maxItems}`, async () => {
        const queries: string[] = [];
        let stdout = "";
        let stderr = "";
        const command = createGhCommand({
          limits: { maxItems },
          http: async request => {
            let data: unknown = { number: 1, node_id: "P1" };
            if (request.url.endsWith("/graphql")) {
              const { query } = JSON.parse(new TextDecoder().decode(request.body));
              queries.push(query);
              const next = query.includes('after:"next"');
              const check = next
                ? { context: "required", state, isRequired: true }
                : { context: "first", state: "SUCCESS", isRequired: !required };
              data = { data: { repository: { pullRequest: { checks: { nodes: [{ commit: { statusCheckRollup: { contexts: {
                nodes: [{ __typename: "StatusContext", ...check }],
                pageInfo: { hasNextPage: !next, endCursor: next ? null : "next" },
              } } } }] } } } } };
            }
            return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(data)) };
          },
        });
        const result = await command.execute({
          command: "gh", args: ["pr", "checks", "1", "-R", "owner/repo", ...(required ? ["--required"] : []), "--json", "name,bucket"],
          cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
          stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(queries.length, maxItems);
        if (maxItems === 1) {
          assert.equal(result.exitCode, 1);
          assert.ok(stderr.includes("incomplete") && stderr.includes("maxItems"), stderr);
          assert.equal(stdout, "");
        } else {
          assert.equal(result.exitCode, state === "FAILURE" ? 1 : state === "PENDING" ? 8 : 0, stderr);
          assert.equal(stderr, "");
          assert.deepEqual(JSON.parse(stdout), [
            ...(!required ? [{ name: "first", bucket: "pass" }] : []),
            { name: "required", bucket: state === "FAILURE" ? "fail" : state === "PENDING" ? "pending" : "pass" },
          ]);
        }
      });
    }
  }
}

for (const required of [false, true]) {
  test(`HTTP checks watch stops at the item cap without polling, required=${required}`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const sleep = t.mock.method(globalThis, "setTimeout");
    let requests = 0;
    let stderr = "";
    let stdout = "";
    const command = createGhCommand({
      limits: { maxItems: 1 },
      http: async request => {
        requests++;
        assert.ok(requests <= 2, "must not fetch another page or poll");
        const data = request.url.endsWith("/graphql")
          ? { data: { repository: { pullRequest: { checks: { nodes: [{ commit: { statusCheckRollup: { contexts: {
            nodes: [{ __typename: "StatusContext", context: "first", state: required ? "PENDING" : "SUCCESS", isRequired: true }],
            pageInfo: { hasNextPage: true, endCursor: "next" },
          } } } }] } } } } }
          : { number: 1, node_id: "P1" };
        return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(data)) };
      },
    });
    const pending = command.execute({
      command: "gh", args: ["pr", "checks", "1", "-R", "owner/repo", "--watch", ...(required ? ["--required"] : [])],
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(sleep.mock.callCount(), 0, "must fail before scheduling a watch sleep");
    const result = await pending;
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes("incomplete") && stderr.includes("maxItems"), stderr);
    assert.equal(stdout, "");
    assert.equal(requests, 2);
  });
}

for (const pages of [[2], [1, 2]]) {
  test(`HTTP checks reject nodes truncated within page ${pages.length}`, async () => {
    let requests = 0;
    await assert.rejects(loadGraphqlFields(async () => {
      const count = pages[requests++]!;
      return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({
        data: { repository: { pullRequest: { checks: { nodes: [{ commit: { statusCheckRollup: { contexts: {
          nodes: Array.from({ length: count }, () => ({ __typename: "StatusContext", state: "SUCCESS" })),
          pageInfo: { hasNextPage: requests < pages.length, endCursor: "next" },
        } } } }] } } } },
      })) };
    }, "https://api.github.com/graphql", "owner/repo", "pr", 1, ["checks"], pages.length, "P1"), {
      message: "PR checks incomplete: maxItems limit exceeded",
    });
    assert.equal(requests, pages.length);
  });
}
