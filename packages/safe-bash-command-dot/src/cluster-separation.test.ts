import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { createDotCommand } from "./index.js";

test.each(["LR", "RL", "TB", "BT"])("dot keeps cluster nonmembers separate in JSON and SVG (%s)", async rankdir => {
  for (const format of ["json", "json0", "svg"]) {
    let stdout = "", stderr = "";
    const result = await createDotCommand().execute({
      command: "dot", args: createCommandArguments([`-T${format}`]).args,
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      signal: new AbortController().signal,
      stdin: toByteSource(`digraph { rankdir=${rankdir}; subgraph cluster_c { label="Jobs"; a -> b; } x; }`),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    let left: number, top: number, right: number, bottom: number;
    let x: number, y: number, rx: number, ry: number;
    if (format === "svg") {
      const cluster = stdout.match(/<g class="cluster"><title>cluster_c<\/title><rect[^>]*>/)![0];
      const node = stdout.match(/<g class="node"><title>x<\/title><ellipse[^>]*>/)![0];
      const attribute = (element: string, name: string) => Number(element.match(new RegExp(` ${name}="([^"]+)"`))![1]);
      left = attribute(cluster, "x"); top = attribute(cluster, "y");
      right = left + attribute(cluster, "width"); bottom = top + attribute(cluster, "height");
      x = attribute(node, "cx"); y = attribute(node, "cy");
      rx = attribute(node, "rx"); ry = attribute(node, "ry");
      expect(stdout).toContain('<title>a-&gt;b</title>');
      expect(stdout).toContain('>Jobs</text>');
    } else {
      const graph = JSON.parse(stdout);
      const cluster = graph.objects.find((object: { name: string }) => object.name === "cluster_c");
      const node = graph.objects.find((object: { name: string }) => object.name === "x");
      [left, top, right, bottom] = cluster.bb.split(",").map(Number);
      [x, y] = node.pos.split(",").map(Number);
      rx = Number(node.width) * 36; ry = Number(node.height) * 36;
      expect(cluster.nodes.map((id: number) => graph.objects.find((object: { _gvid: number }) => object._gvid === id).name)).toEqual(["a", "b"]);
      expect(cluster.nodes).not.toContain(node._gvid);
      expect(graph.edges).toHaveLength(1);
      expect(graph.edges[0]).toMatchObject({ tail: cluster.nodes[0], head: cluster.nodes[1] });
    }
    expect(x + rx <= left || x - rx >= right || y + ry <= top || y - ry >= bottom).toBe(true);
  }
});
