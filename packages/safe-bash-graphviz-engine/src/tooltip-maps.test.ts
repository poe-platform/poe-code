import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { layoutCommand, renderGraph, settings } from "./index.js";

// Graphviz 16.1.3 (@viz-js/viz 3.32.0) reference titles, independent of layout.
const source = String.raw`digraph Places {
  graph [label="Graph",URL="/home",tooltip="Visit \G"];
  a [shape=box,id="first",URL="/a",label="Alpha",tooltip="Look at \N in \G",target="win"];
}`;

test.each(["cmap", "cmapx", "cmapx_np"])(
  "%s decodes node and graph tooltip escapes separately from URL substitutions",
  async (format) => {
    for (const [input, titles] of [
      [source, ["Look at N in G", "Visit G"]],
      [
        String.raw`digraph Places {
          a [shape=box,label="Alpha",URL="/\G/\N/\L",tooltip="\N & <\G> \L"];
          b [URL="/b",label="Beta"];
        }`,
        ["N & <G> L", "Beta"]
      ],
      [
        String.raw`digraph Places {
          graph [label="Graph",URL="/g",tooltip="\\G/\\L/\\N"];
          a [URL="/a",label="Alpha",tooltip="\\N/\\G/\\L/\\\\N"];
        }`,
        ["a/Places/Alpha/\\N", "Places/Graph/\\N"]
      ]
    ] as const) {
      const output = new TextDecoder().decode(
        await renderGraph(input, format, "neato", {}, settings({}))
      );
      // cmap emits HTML void elements; close them before XML decoding.
      const map = parseXml(
        format === "cmap" ? `<map>${output.split(">\n").join("/>\n")}</map>` : output
      );
      const areas = map.children.map((area) =>
        Object.fromEntries(area.attributes.map(({ name, value }) => [name, value]))
      );
      expect(areas.map((area) => area.title)).toEqual(titles);
      expect(areas[0]).toMatchObject({
        href: input.includes("/\\G/\\N/\\L") ? "/Places/a/Alpha" : "/a"
      });
      if (input === source) expect(areas[0]).toHaveProperty("target", "win");
    }
  }
);

test("ismap decodes the tooltip used as a server-map description", async () => {
  const output = new TextDecoder().decode(
    await renderGraph(source, "ismap", "neato", {}, settings({}))
  );
  expect(output.split("\n")[0]?.endsWith(" /a Look at N in G")).toBe(true);
  expect(output).toContain("default /home Places\n");
});

// Recorded controls retain doubled backslashes and decode Graphviz line breaks.
test("tooltip line breaks and literal backslashes stay distinct", async () => {
  const input = String.raw`digraph { a [URL="/a",tooltip="one\ntwo\lthree\rfour \\q \\ & <é>"] }`;
  const output = new TextDecoder().decode(
    await renderGraph(input, "cmapx", "neato", {}, settings({}))
  );
  const title = parseXml(output).children[0]!.attributes.find(
    ({ name }) => name === "title"
  )!.value;
  expect(title).toBe("one two three four \\q \\ & <é>");
  const server = new TextDecoder().decode(
    await renderGraph(input, "ismap", "neato", {}, settings({}))
  );
  expect(server.split("\n")).toHaveLength(2);
  expect(server.endsWith(" /a one two three four \\q \\ & <é>\n")).toBe(true);
});

test("neato renders tooltip text through the command's memory filesystem", async () => {
  let stdout = "";
  let stderr = "";
  const result = await layoutCommand("neato", {}).execute({
    command: "neato",
    args: createCommandArguments(["-Tcmapx"]).args,
    cwd: "/",
    env: {},
    fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    stdin: toByteSource(source),
    stdout: {
      async write(bytes) {
        stdout += new TextDecoder().decode(bytes);
      }
    },
    stderr: {
      async write(bytes) {
        stderr += new TextDecoder().decode(bytes);
      }
    }
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  expect(parseXml(stdout).children[0]!.attributes).toContainEqual(
    expect.objectContaining({ name: "title", value: "Look at N in G" })
  );
});

test("tooltip maps preserve DPI, exact output limits and cancellation", async () => {
  const render = (dpi: number, maxOutputBytes?: number, signal?: AbortSignal) =>
    renderGraph(
      source.replace("{", `{ dpi=${dpi};`),
      "cmapx",
      "neato",
      {},
      settings({ limits: { ...(maxOutputBytes === undefined ? {} : { maxOutputBytes }) } }),
      signal
    );
  const normal = await render(72);
  const scaled = await render(144);
  const coordinates = (bytes: Uint8Array) =>
    parseXml(new TextDecoder().decode(bytes)).children.flatMap((area) =>
      area.attributes
        .find(({ name }) => name === "coords")!
        .value.split(",")
        .map(Number)
    );
  const before = coordinates(normal);
  coordinates(scaled).forEach((value, i) =>
    expect(Math.abs(value - 2 * before[i]!)).toBeLessThanOrEqual(1)
  );
  await expect(render(72, normal.length - 1)).rejects.toThrow("output byte limit exceeded");
  expect(await render(72, normal.length)).toEqual(normal);
  const reason = new Error("cancel tooltip map");
  await expect(render(72, undefined, AbortSignal.abort(reason))).rejects.toBe(reason);
});
