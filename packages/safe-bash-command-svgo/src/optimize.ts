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
    datauri?: string;
    eol?: string;
    finalNewline?: boolean;
    quiet?: boolean;
    stringInput?: boolean;
    path?: string;
    showPlugins: boolean;
  },
  reserve: (bytes: number) => void
): Promise<{ data: string; info: string }> {
  context.checkBudget?.();
  // JSON can escape each output byte as six characters, plus small status metadata.
  const transportBytes = limits.maxOutputBytes * 6 + 4096;
  // QuickJS owns the AST and all multipass intermediates within this heap cap.
  reserve(64 * 1024 * 1024);
  // JSON escaping, script concatenation and the guest-source bridge can coexist.
  // The static runtime is borrowed, but its encoded bridge copies are owned.
  const optionCharacters = Object.values(options).reduce<number>((size, value) => size + (typeof value === "string" ? value.length : 32), 0);
  reserve(65536 + 64 * (source.length + optionCharacters) + runtime.length * 6);
  const node = createNodeCommand({
    limits: {
      memoryBytes: 64 * 1024 * 1024,
      cpuTimeMs: 1000,
      timeoutMs: 5000,
      fileBytes: Math.max(1, limits.maxInputBytes),
      outputBytes: transportBytes
    },
    libraries: [
      {
        svgo: async () => ({
          source: runtime,
          names: ["optimize", "builtinPlugins", "decodeSVGDatauri", "encodeSVGDatauri"]
        })
      }
    ]
  });
  const script = `
    import { optimize, builtinPlugins, decodeSVGDatauri, encodeSVGDatauri } from "svgo";
    import fs from "node:fs";
    import path from "node:path";
    const options = ${JSON.stringify(options)};
    function emit(result) {
      const text = JSON.stringify(result);
      // Stdio encoding shares the guest file-byte bound. Chunk the transport
      // without enlarging config-file access or splitting surrogate pairs.
      for (let offset = 0; offset < text.length;) {
        let end = Math.min(text.length, offset + ${Math.max(2, Math.floor(limits.maxInputBytes / 3))});
        if (end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end--;
        process.stdout.write(text.slice(offset, end));
        offset = end;
      }
    }
    if (options.showPlugins) {
      emit({info: "", data: "Currently available plugins:\\n" + builtinPlugins.map(plugin => " [ " + plugin.name + " ] " + (plugin.description ?? "default optimization preset")).join("\\n") + "\\n"});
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
      for (const key of ["multipass", "path", "datauri", "quiet"]) if (options[key] !== undefined) settings[key] = options[key];
      if (options.precision !== undefined) settings.floatPrecision = options.precision;
      for (const key of ["pretty", "indent", "eol", "finalNewline"]) if (options[key] !== undefined) settings.js2svg[key] = options[key];
      if (typeof settings.js2svg.indent === "number" && settings.js2svg.indent > ${limits.maxOutputBytes}) throw new Error("output byte limit exceeded");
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
      let source = ${JSON.stringify(source)};
      if (options.stringInput) source = decodeSVGDatauri(source);
      const start = Date.now();
      let {data} = optimize(source, settings);
      // SVGO 4 CLI applies its data-URI option once more after optimize().
      if (settings.datauri) data = encodeSVGDatauri(data, settings.datauri);
      const elapsed = Date.now() - start;
      const inputBytes = Buffer.byteLength(source);
      const outputBytes = Buffer.byteLength(data);
      if (outputBytes > ${limits.maxOutputBytes}) throw new Error("output byte limit exceeded");
      const profit = 100 - outputBytes * 100 / inputBytes;
      const info = settings.quiet ? "" : "Done in " + elapsed + " ms!\\n" +
        Math.round(inputBytes / 1024 * 1000) / 1000 + " KiB " + (profit < 0 ? "+" : "-") + " " +
        Math.abs(Math.round(profit * 10) / 10) + "% = " + Math.round(outputBytes / 1024 * 1000) / 1000 + " KiB\\n";
      emit({data, info});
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
        context.checkBudget?.();
        bytes += chunk.length;
        if (bytes > transportBytes) throw new UsageError("output byte limit exceeded");
        // Decoded transport, flattened JSON and parsed strings overlap until output.
        reserve(chunk.length * 6 + 64);
        result += decoder.decode(chunk, { stream: true });
      }
    },
    stderr: {
      async write(chunk) {
        reserve(chunk.length * 6 + 64);
        error += new TextDecoder().decode(chunk);
      }
    }
  });
  context.checkBudget?.();
  if (status.exitCode !== 0) throw new UsageError(error.trim() || "optimizer failed");
  if (error) await writeText(context.stderr, error);
  return JSON.parse(result + decoder.decode());
}
