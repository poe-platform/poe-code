import { createNodeCommand } from "safe-bash-command-node";
import { createCommandArguments, writeText, type CommandContext } from "safe-bash-contracts";
import { UsageError, type GraphvizLimits } from "safe-bash-graphviz-engine";
import runtime from "#svgo-runtime";

export async function optimize(
  context: CommandContext,
  limits: GraphvizLimits,
  source: string,
  options: {
    config?: string;
    precision?: number;
    pretty?: boolean;
    indent?: number;
    multipass?: boolean;
    path?: string;
    showPlugins: boolean;
  }
): Promise<string> {
  const node = createNodeCommand({
    limits: {
      memoryBytes: 64 * 1024 * 1024,
      cpuTimeMs: 1000,
      timeoutMs: 5000,
      fileBytes: Math.max(1, limits.maxInputBytes),
      outputBytes: Math.max(4096, limits.maxOutputBytes)
    },
    libraries: [{ svgo: async () => ({ source: runtime, names: ["optimize", "builtinPlugins"] }) }]
  });
  const script = `
    import { optimize, builtinPlugins } from "svgo";
    import fs from "node:fs";
    import path from "node:path";
    const options = ${JSON.stringify(options)};
    if (options.showPlugins) {
      console.log("Currently available plugins:\\n" + builtinPlugins.map(plugin => " [ " + plugin.name + " ] " + (plugin.description ?? "default optimization preset")).join("\\n"));
    } else {
      let file = options.config && path.resolve(options.config);
      if (!file) {
        let dir = process.cwd();
        while (true) {
          for (const name of ["svgo.config.js", "svgo.config.mjs", "svgo.config.cjs"]) {
            const candidate = path.join(dir, name);
            try { if (fs.statSync(candidate).isFile()) { file = candidate; break; } }
            catch (error) { if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error; }
          }
          if (file || path.dirname(dir) === dir) break;
          dir = path.dirname(dir);
        }
      }
      const config = file ? (await import(file)).default : {};
      if (config == null || typeof config !== "object" || Array.isArray(config)) throw new Error("Invalid config file " + file);
      const settings = {...config, js2svg: {...config.js2svg}};
      for (const key of ["multipass", "path"]) if (options[key] !== undefined) settings[key] = options[key];
      if (options.precision !== undefined) settings.floatPrecision = options.precision;
      for (const key of ["pretty", "indent"]) if (options[key] !== undefined) settings.js2svg[key] = options[key];
      const guard = {name: "safe-svg-limits", fn(root) {
        const pending = root.children.map(node => [node, 1]);
        while (pending.length) {
          const [node, depth] = pending.pop();
          if (node.type === "doctype" && node.data.doctype.includes("[")) throw new Error("DTD entities are not supported");
          if (node.type !== "element") continue;
          if (depth === 1 && node.name !== "svg") throw new Error("Expected SVG root");
          if (depth > 256) throw new Error("XML nesting exceeds 256");
          for (const child of node.children) pending.push([child, depth + 1]);
        }
      }};
      settings.plugins = [guard, ...(settings.plugins ?? ["preset-default"])];
      process.stdout.write(optimize(${JSON.stringify(source)}, settings).data);
    }
  `;
  let result = "",
    error = "",
    bytes = 0;
  const decoder = new TextDecoder();
  const arguments_ = createCommandArguments(["--input-type=module", "-e", script]);
  const status = await node.execute({
    ...context,
    args: arguments_.args,
    argumentValues: arguments_,
    stdout: {
      async write(chunk) {
        bytes += chunk.length;
        if (bytes > limits.maxOutputBytes) throw new UsageError("output byte limit exceeded");
        result += decoder.decode(chunk, { stream: true });
      }
    },
    stderr: {
      async write(chunk) {
        error += new TextDecoder().decode(chunk);
      }
    }
  });
  if (status.exitCode !== 0) throw new UsageError(error.trim() || "optimizer failed");
  if (error) await writeText(context.stderr, error);
  return result + decoder.decode();
}
