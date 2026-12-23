import { createNodeCommand } from "safe-bash-command-node";
import { createCommandArguments, writeText, type CommandContext } from "safe-bash-contracts";
import { UsageError, type GraphvizLimits } from "safe-bash-graphviz-engine/common";
import runtime from "#svgo-runtime";

export async function optimize(
  context: CommandContext,
  limits: GraphvizLimits,
  sources: (recursive: boolean, quiet: boolean) => AsyncIterable<{ source: string; path?: string; last: boolean }>,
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
    showPlugins: boolean;
  },
  reserve: (bytes: number) => void,
  retain: (bytes: number) => void,
  publish: (result: { data: string; info: string }) => Promise<void>
): Promise<void> {
  context.checkBudget?.();
  // JSON can escape each output byte as six characters, plus small status metadata.
  const transportBytes = limits.maxOutputBytes * 6 + 4096;
  // Plugin discovery runs no config or SVG input; its encoding is output-bound.
  const fileBytes = options.showPlugins ? transportBytes : Math.max(1, limits.maxInputBytes);
  // QuickJS owns the AST and all multipass intermediates within this heap cap.
  retain(64 * 1024 * 1024);
  // JSON escaping, script concatenation and the guest-source bridge can coexist.
  // The static runtime is borrowed, but its encoded bridge copies are owned.
  const optionCharacters = Object.values(options).reduce<number>(
    (size, value) => size + (typeof value === "string" ? value.length : 32),
    0
  );
  retain(65536 + 64 * optionCharacters + runtime.length * 6);
  let resetLimits!: () => void;
  const node = createNodeCommand({
    onExecution(reset) {
      resetLimits = reset;
    },
    limits: {
      memoryBytes: 64 * 1024 * 1024,
      cpuTimeMs: 1000,
      timeoutMs: 5000,
      fileBytes,
      inputBytes: limits.maxInputBytes * 6 + 65536,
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
    function optimizeSvg(source, options, config, maxOutputBytes) {
      const settings = {...config, js2svg: {...config.js2svg}};
      for (const key of ["multipass", "path", "datauri", "quiet"]) if (options[key] !== undefined) settings[key] = options[key];
      if (options.precision !== undefined) settings.floatPrecision = options.precision;
      for (const key of ["pretty", "indent", "eol", "finalNewline"]) if (options[key] !== undefined) settings.js2svg[key] = options[key];
      if (typeof settings.js2svg.indent === "number" && settings.js2svg.indent > maxOutputBytes) throw new Error("output byte limit exceeded");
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
      if (options.stringInput) source = decodeSVGDatauri(source);
      const start = Date.now();
      let {data} = optimize(source, settings);
      // SVGO 4 CLI applies its data-URI option once more after optimize().
      if (settings.datauri) data = encodeSVGDatauri(data, settings.datauri);
      const elapsed = Date.now() - start;
      const inputBytes = Buffer.byteLength(source);
      const outputBytes = Buffer.byteLength(data);
      if (outputBytes > maxOutputBytes) throw new Error("output byte limit exceeded");
      const profit = 100 - outputBytes * 100 / inputBytes;
      const info = settings.quiet ? "" : "Done in " + elapsed + " ms!\\n" +
        Math.round(inputBytes / 1024 * 1000) / 1000 + " KiB " + (profit < 0 ? "+" : "-") + " " +
        Math.abs(Math.round(profit * 10) / 10) + "% = " + Math.round(outputBytes / 1024 * 1000) / 1000 + " KiB\\n";
      return {data, info};
}
    const options = ${JSON.stringify(options)};
    const input = Buffer.alloc(${Math.max(1, Math.min(65536, limits.maxInputBytes))});
    const decoder = new TextDecoder();
    let pending = "";
    function next() {
      while (!pending.includes("\\n")) {
        const count = fs.readSync(0, input);
        if (!count) {
          if (pending) throw new Error("Incomplete optimization input");
          return;
        }
        pending += decoder.decode(input.subarray(0, count), {stream: true});
      }
      const end = pending.indexOf("\\n");
      const request = JSON.parse(pending.slice(0, end));
      pending = pending.slice(end + 1);
      return request;
    }
    function emit(result) {
      const text = JSON.stringify(result);
      // Stdio encoding shares the guest file-byte bound. Chunk the transport
      // without enlarging config-file access or splitting surrogate pairs.
      for (let offset = 0; offset < text.length;) {
        let end = Math.min(text.length, offset + ${Math.max(2, Math.floor(fileBytes / 3))});
        if (end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end--;
        process.stdout.write(text.slice(offset, end));
        offset = end;
      }
      process.stdout.write("\\n");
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
      // One byte keeps the handshake within even the smallest file-byte budget.
      emit((config.recursive ? 1 : 0) | ((options.quiet ?? config.quiet) ? 2 : 0));
      for (let request = next(); request; request = next()) {
        emit(optimizeSvg(request.source, {...options, path: request.path}, config, ${limits.maxOutputBytes}));
        if (request.last) break;
      }
    }
  `;
  let result = "",
    error = "",
    bytes = 0;
  const decoder = new TextDecoder();
  const arguments_ = createCommandArguments(["--input-type=module", "-e", script]);
  let configFlags: number | undefined;
  let last = options.showPlugins;
  let finalResult: { data: string; info: string } | undefined;
  let hostFailure: { reason: unknown } | undefined;
  const status = await node.execute({
    ...context,
    checkBudget() {
      if (hostFailure) throw hostFailure.reason;
      context.checkBudget?.();
    },
    stdin: (async function* () {
      try {
        // The guest emits discovery settings before requesting its first SVG.
        if (configFlags === undefined) throw new UsageError("missing optimizer config");
        for await (const request of sources((configFlags & 1) !== 0, (configFlags & 2) !== 0)) {
          last = request.last;
          resetLimits();
          reserve(65536 + 64 * (request.source.length + (request.path?.length ?? 0)));
          yield new TextEncoder().encode(JSON.stringify(request) + "\n");
        }
      } catch (reason) {
        hostFailure = { reason };
        throw reason;
      }
    })(),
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
        if (result.endsWith("\n")) {
          if (!options.showPlugins && configFlags === undefined) configFlags = JSON.parse(result);
          else if (last) finalResult = JSON.parse(result);
          else {
            try {
              await publish(JSON.parse(result));
            } catch (reason) {
              hostFailure = { reason };
              throw reason;
            }
          }
          result = "";
          bytes = 0;
        }
      }
    },
    stderr: {
      async write(chunk) {
        reserve(chunk.length * 6 + 64);
        error += new TextDecoder().decode(chunk);
      }
    }
  });
  if (hostFailure) throw hostFailure.reason;
  context.checkBudget?.();
  if (status.exitCode !== 0) throw new UsageError(error.trim() || "optimizer failed");
  if (error) await writeText(context.stderr, error);
  if (result + decoder.decode() || !finalResult)
    throw new UsageError("incomplete optimizer output");
  await publish(finalResult);
}
