import { expect, test } from "vitest";
import { parseDot, type Attributes, type Statement } from "@poe-code/graphviz-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { layoutCommand, renderGraph, settings } from "./index.js";
import { xdotAttributes } from "./xdot-input.js";
import type { Operation } from "./structured-output.js";
import reference from "./fixtures/xdot14-16.1.3.json" with { type: "json" };

function attributes(statements: Statement[]): Attributes[] {
  return statements.flatMap((statement): Attributes[] =>
    statement.kind === "subgraph" ? attributes(statement.statements) : [statement.attributes]
  );
}

function operations(values: Attributes[], key: string): Operation[] {
  return values.flatMap((value) => (xdotAttributes(value)[key] as Operation[] | undefined) ?? []);
}

test.each(reference.cases)(
  "xdot1.4 preserves recorded upstream $name semantics",
  async ({ source, output }) => {
    const actual = parseDot(
      new TextDecoder().decode(await renderGraph(source, "xdot1.4", "dot", {}, settings({})))
    );
    const expected = parseDot(output);
    expect(actual).toMatchObject({ id: expected.id, directed: expected.directed });
    const values = attributes(actual.statements);
    const upstream = attributes(expected.statements);
    expect(values[0]!.xdotversion).toBe(upstream[0]!.xdotversion);
    expect(values[0]!.xdotversion).toBe("1.4");
    const labels = operations(values, "_ldraw_");
    expect(labels.some((operation) => operation.op === "t")).toBe(false);
    expect(
      labels
        .filter((operation) => operation.op === "T" && operation.text !== "")
        .map((operation) => operation.text)
        .sort()
    ).toEqual(
      operations(upstream, "_ldraw_")
        .filter((operation) => operation.op === "T" && operation.text !== "")
        .map((operation) => operation.text)
        .sort()
    );
    // Layout coordinates vary; drawing grammar and filled/unfilled curve semantics do not.
    for (const key of ["_draw_", "_hdraw_"])
      expect(
        [
          ...new Set(
            operations(values, key)
              .filter((operation) => ["b", "B", "P", "p", "e"].includes(operation.op))
              .map((operation) => operation.op)
          )
        ].sort()
      ).toEqual(
        [
          ...new Set(
            operations(upstream, key)
              .filter((operation) => ["b", "B", "P", "p", "e"].includes(operation.op))
              .map((operation) => operation.op)
          )
        ].sort()
      );
  }
);

test("xdot keeps the newer font dialect alongside xdot1.4", async () => {
  const { source, neighbor } = reference.cases[1]!;
  const actual = attributes(
    parseDot(new TextDecoder().decode(await renderGraph(source, "xdot", "dot", {}, settings({}))))
      .statements
  );
  const upstream = attributes(parseDot(neighbor).statements);
  expect(actual[0]!.xdotversion).toBe(upstream[0]!.xdotversion);
  for (const values of [actual, upstream])
    expect(operations(values, "_ldraw_")).toContainEqual({ op: "t", fontchar: 1 });
});

test.each(["xdot1.4", "xdot1.4:dot:core", "xdot1.4:"])(
  "%s selects or diagnoses the dialect without partial publication",
  async (selector) => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "",
      stderr = "",
      live = 0;
    const context = {
      command: "dot",
      args: createCommandArguments([`-T${selector}`, "-o", "/out"]).args,
      cwd: "/",
      env: {},
      fs,
      signal: new AbortController().signal,
      stdin: toByteSource(reference.cases[0]!.source),
      stdout: {
        async write(bytes: Uint8Array) {
          stdout += new TextDecoder().decode(bytes);
        }
      },
      stderr: {
        async write(bytes: Uint8Array) {
          stderr += new TextDecoder().decode(bytes);
        }
      },
      memoryBudget: {
        reserve(bytes: number) {
          live += bytes;
          return () => {
            live -= bytes;
          };
        }
      }
    };
    for (const maxOutputBytes of [16777216, 1]) {
      await writeFuseFile(fs, "/out", new TextEncoder().encode("keep"));
      stdout = stderr = "";
      const result = await layoutCommand("dot", { limits: { maxOutputBytes } }).execute({
        ...context,
        stdin: toByteSource(reference.cases[0]!.source)
      });
      const output = new TextDecoder().decode(await readFuseFile(fs, "/out"));
      expect(live).toBe(0);
      expect(stdout).toBe("");
      if (selector.endsWith(":")) {
        expect(result.exitCode).toBe(1);
        expect(stderr).toContain("use xdot1.4:dot:core");
        expect(output).toBe("keep");
      } else if (maxOutputBytes === 1) {
        expect(result.exitCode).toBe(1);
        expect(stderr).toContain("output byte limit");
        expect(output).toBe("keep");
      } else {
        expect(result.exitCode, stderr).toBe(0);
        expect(attributes(parseDot(output).statements)[0]!.xdotversion).toBe("1.4");
      }
    }
  }
);
