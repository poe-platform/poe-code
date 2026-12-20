import { expect, test } from "vitest";
import { createMemoryFuseFileSystem, toByteSource } from "@poe-code/safe-fs/core";
import { writeFuseFile, readFuseFile, mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { createSvgoCommand } from "./index.js";

const svg =
  '<svg xmlns="http://www.w3.org/2000/svg"><metadata>keep</metadata><rect width="10" height="20"/></svg>';

const command = createSvgoCommand();

async function run(args: string[], files: Record<string, string> = {}, cwd = "/") {
  const fs = createMemoryFuseFileSystem();
  let stdout = "",
    stderr = "";
  try {
    if (cwd !== "/") await mkdirFusePath(fs, cwd);
    for (const [path, source] of Object.entries(files))
      await writeFuseFile(fs, path, new TextEncoder().encode(source));
    const result = await command.execute({
      command: "svgo",
      args,
      fs,
      cwd,
      env: {},
      signal: new AbortController().signal,
      stdin: toByteSource(svg),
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
    const contents: Record<string, string> = {};
    for (const path of Object.keys(files))
      contents[path] = new TextDecoder().decode(await readFuseFile(fs, path));
    return { ...result, stdout, stderr, contents };
  } finally {
    await fs.destroy();
  }
}

test("explicit config disables the preset without changing the input file", async () => {
  const result = await run(["input.svg", "--config", "custom.mjs", "-o", "-"], {
    "/input.svg": svg,
    "/custom.mjs": "export default { plugins: [] };"
  });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toBe(svg);
  expect(result.contents["/input.svg"]).toBe(svg);
});

test.each(["js", "mjs", "cjs"])(
  "discovers svgo.config.%s and applies built-in parameters",
  async (extension) => {
    const config = '{plugins: [{name: "removeAttrs", params: {attrs: "width"}}]}';
    const result = await run([], {
      [`/svgo.config.${extension}`]: `${extension === "cjs" ? "module.exports =" : "export default"} ${config};`
    });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toBe(svg.replace(' width="10"', ""));
  }
);

test("imports a custom visitor plugin relative to the config", async () => {
  const result = await run([], {
    "/svgo.config.mjs": 'import plugin from "./plugin.mjs"; export default {plugins: [plugin]};',
    "/plugin.mjs":
      'export default {name: "mark", fn: () => ({element: {enter(node) {if (node.name === "svg") node.attributes["data-custom"] = "yes";}}})};'
  });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toContain('data-custom="yes"');
  expect(result.stdout).toContain("<metadata>keep</metadata>");
});

test("lists the upstream built-in plugins without reading SVG input", async () => {
  const result = await run(["--show-plugins", "missing.svg"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toContain("Currently available plugins:");
  expect(result.stdout).toContain("[ preset-default ]");
  expect(result.stdout).toContain("[ removeAttrs ]");
  expect(result.stdout).not.toContain("undefined");
});

test("default optimization still removes metadata", async () => {
  const result = await run([]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).not.toContain("metadata");
  expect(result.stdout).toContain("<svg");
});

test("config errors do not overwrite the input", async () => {
  const result = await run(["input.svg", "--config", "bad.mjs"], {
    "/input.svg": svg,
    "/bad.mjs": 'export default {plugins: ["no-such-plugin"]};'
  });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("no-such-plugin");
  expect(result.stdout).toBe("");
  expect(result.contents["/input.svg"]).toBe(svg);
});

test("discovers parent configs and explicit config overrides discovery", async () => {
  const files = {
    "/svgo.config.mjs": "export default {plugins: []};",
    "/explicit.mjs": 'export default {plugins: ["removeMetadata"]};'
  };
  const inherited = await run([], files, "/nested");
  expect(inherited.exitCode, inherited.stderr).toBe(0);
  expect(inherited.stdout).toBe(svg);
  const explicit = await run(["--config", "../explicit.mjs"], files, "/nested");
  expect(explicit.exitCode, explicit.stderr).toBe(0);
  expect(explicit.stdout).not.toContain("metadata");
});

test("preset overrides retain metadata and CLI precision overrides config", async () => {
  const result = await run(
    ["-s", '<svg><metadata>keep</metadata><text x="1.23456">text</text></svg>', "-p", "2"],
    {
      "/svgo.config.mjs":
        'export default {floatPrecision: 4, plugins: [{name: "preset-default", params: {overrides: {removeMetadata: false}}}]};'
    }
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toBe('<svg><metadata>keep</metadata><text x="1.23">text</text></svg>');
});

test.each([
  ["invalid.mjs", "export default null;", "Invalid config"],
  ["loop.mjs", "while (true) {}", "execution time limit"],
  [
    "host.mjs",
    'import fs from "node:fs"; export default JSON.parse(fs.readFileSync("/etc/passwd", "utf8"));',
    "ENOENT"
  ]
])("rejects %s without host access or input replacement", async (name, config, error) => {
  const result = await run(["input.svg", "--config", name!], {
    "/input.svg": svg,
    ["/" + name]: config!
  });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(result.contents["/input.svg"]).toBe(svg);
});

test.each([
  '<!DOCTYPE svg [<!ENTITY custom "expanded">]><svg><text>&custom;</text></svg>',
  "<svg>" + "<g>".repeat(256) + "</g>".repeat(256) + "</svg>"
])("retains SVG parser boundaries with plugins disabled", async (source) => {
  const result = await run(["-s", source], { "/svgo.config.mjs": "export default {plugins: []};" });
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toMatch(/DTD entities|XML nesting/);
});

// Recorded SVGO CLI 4.0.0: one config import per command; batch order is unspecified.
test.each([{ expected: [1, 2] }, { expected: [1, 2, 3, 4] }])(
  "shares config module state across $expected",
  async ({ expected }) => {
    const files = Object.fromEntries(
      expected.map((_, index) => [`/${index}.svg`, '<svg><circle r="1"/></svg>'])
    );
    const result = await run(["-q", ...expected.map((_, index) => `${index}.svg`)], {
      ...files,
      "/svgo.config.mjs":
        'let serial = 0; export default {plugins: [{name: "number", fn(root) {root.children[0].attributes["data-index"] = String(++serial);}}]};'
    });
    expect(result.exitCode, result.stderr).toBe(0);
    const indices = Object.keys(files).map((path) =>
      Number(result.contents[path]!.split('data-index="')[1]!.split('"')[0])
    );
    expect(indices.sort((a, b) => a - b)).toEqual(expected);
  }
);

test("starts config state fresh in independent single-file invocations", async () => {
  for (let invocation = 0; invocation < 2; invocation++) {
    const result = await run(["-q", "0.svg"], {
      "/0.svg": '<svg><circle r="1"/></svg>',
      "/svgo.config.mjs":
        'let serial = 0; export default {plugins: [{name: "number", fn(root) {root.children[0].attributes["data-index"] = String(++serial);}}]};'
    });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.contents["/0.svg"]).toBe('<svg data-index="1"><circle r="1"/></svg>');
  }
});

test("a later plugin failure preserves the failed file and earlier batch output", async () => {
  const result = await run(["-q", "0.svg", "1.svg"], {
    "/0.svg": '<svg><circle r="1"/></svg>',
    "/1.svg": '<svg><circle r="1"/></svg>',
    "/svgo.config.mjs":
      'let serial = 0; export default {plugins: [{name: "number", fn(root) {if (++serial === 2) throw new Error("second file"); root.children[0].attributes["data-index"] = String(serial);}}]};'
  });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("second file");
  expect(result.contents["/0.svg"]).toContain('data-index="1"');
  expect(result.contents["/1.svg"]).toBe('<svg><circle r="1"/></svg>');
});

// Recorded SVGO CLI 4.0.0 file bytes, including LF/CRLF and compact controls.
test.each(
  [
    {
      name: "pretty",
      config: "export default {plugins:[],js2svg:{pretty:true,indent:3}}",
      expected: [
        '<svg>\n   <g>\n      <circle r="5"/>\n   </g>\n</svg>\n',
        '<svg>\n   <g>\n      <circle r="5"/>\n   </g>\n</svg>\n',
        '<svg>\n   <g>\n      <circle r="5"/>\n   </g>\n</svg>\n',
        '<svg>\n  <g>\n    <circle r="5"/>\n  </g>\n</svg>\n'
      ]
    },
    {
      name: "compact",
      config: "export default {plugins:[],js2svg:{pretty:false,finalNewline:true}}",
      expected: [
        '<svg><g><circle r="5"/></g></svg>\n',
        '<svg><g><circle r="5"/></g></svg>\n',
        '<svg>\n    <g>\n        <circle r="5"/>\n    </g>\n</svg>\n',
        '<svg>\n  <g>\n    <circle r="5"/>\n  </g>\n</svg>\n'
      ]
    },
    {
      name: "crlf",
      config: 'export default {plugins:[],js2svg:{pretty:true,eol:"crlf",indent:1}}',
      expected: [
        '<svg>\r\n <g>\r\n  <circle r="5"/>\r\n </g>\r\n</svg>\r\n',
        '<svg>\r\n <g>\r\n  <circle r="5"/>\r\n </g>\r\n</svg>\r\n',
        '<svg>\r\n <g>\r\n  <circle r="5"/>\r\n </g>\r\n</svg>\r\n',
        '<svg>\r\n  <g>\r\n    <circle r="5"/>\r\n  </g>\r\n</svg>\r\n'
      ]
    }
  ].flatMap(({ name, config, expected }) =>
    [[], ["--indent", "6"], ["--pretty"], ["--pretty", "--indent", "2"]].map((args, index) => ({
      name: `${name} ${args.join(" ") || "default"}`,
      args,
      config,
      expected: expected[index]!
    }))
  )
)("matches recorded config indentation: $name", async ({ args, config, expected }) => {
  const result = await run(["-q", "a.svg", ...args], {
    "/a.svg": '<svg><g><circle r="5"/></g></svg>',
    "/svgo.config.mjs": config
  });
  expect(result).toEqual({
    exitCode: 0,
    stdout: "",
    stderr: "",
    contents: { "/a.svg": expected, "/svgo.config.mjs": config }
  });
});
