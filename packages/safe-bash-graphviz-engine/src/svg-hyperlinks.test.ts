import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { layoutCommand, renderGraph, settings } from "./index.js";

const source = String.raw`digraph G {
  URL="/graph/\G";
  subgraph cluster_one { URL="/cluster/\G"; a [URL="/node/\G/\N/\L", label="Alpha", target="_blank"] }
  a -> b [URL="/edge/\G/\T/\H/\E/\L", label="Edge"];
  b [href="/literal/\\N"];
}`;
const hrefs = ["/graph/G", "/cluster/cluster_one", "/node/G/a/Alpha", "/edge/G/a/b/a-&gt;b/Edge", String.raw`/literal/\N`];

test.each(["svg", "svg_inline"])("%s expands links through rendering and file/stdin commands", async format => {
  const direct = new TextDecoder().decode(await renderGraph(source, format, "dot", {}, settings({})));
  for (const href of hrefs) expect(direct).toContain(`href="${href}"`);
  expect(direct).toContain('target="_blank"');
  for (const command of ["dot", "neato"] as const) {
    for (const input of ["file", "stdin"]) {
      const fs = createMemoryFuseFileSystem();
      const bytes = new TextEncoder().encode(source);
      await writeFuseFile(fs, "/graph.dot", bytes);
      let output = "", errors = "";
      const result = await layoutCommand(command, {}).execute({
        command,
        args: createCommandArguments([`-T${format}`, ...(input === "file" ? ["/graph.dot"] : [])]).args,
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: toByteSource(input === "stdin" ? source : ""),
        stdout: { async write(value) { output += new TextDecoder().decode(value); } },
        stderr: { async write(value) { errors += new TextDecoder().decode(value); } }
      });
      expect(result.exitCode, errors).toBe(0);
      for (const href of hrefs) expect(output).toContain(`href="${href}"`);
      expect(await readFuseFile(fs, "/graph.dot")).toEqual(bytes);
    }
  }
});
