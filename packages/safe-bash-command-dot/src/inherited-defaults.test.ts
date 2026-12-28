import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { describe, expect, test } from "vitest";
import { createDotCommand } from "./index.js";
import cases from "../../graphviz-ast/src/fixtures/inherited-defaults.json" with { type: "json" };

// Static projections recorded from Graphviz 2.43.0 and 16.1.3; omit geometry.
describe.each(["json", "json0", "dot_json", "xdot_json"])("%s reopened defaults", format => {
  test.each(cases)("$name", async ({ source, expected }) => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "";
    try {
      const result = await createDotCommand().execute({
        command: "dot", args: createCommandArguments([`-T${format}`]).args,
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: toByteSource(source),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      expect(result.exitCode, stderr).toBe(0);
      expect(stderr).toBe("");
      const graph = JSON.parse(stdout);
      const project = (object: Record<string, unknown>) => ({
        ...Object.fromEntries(Object.entries(object).filter(([key]) =>
          ["_gvid", "name", "nodes", "edges", "tail", "head"].includes(key))),
        color: object.color ?? "", tag: object.tag ?? ""
      });
      expect({
        _subgraph_cnt: graph._subgraph_cnt,
        objects: graph.objects.map(project), edges: (graph.edges ?? []).map(project)
      }).toEqual(expected);
    } finally {
      await fs.destroy();
    }
  });
});
