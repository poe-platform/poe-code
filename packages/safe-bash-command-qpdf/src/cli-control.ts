import { PdfError } from "@poe-code/pdf-ast";

const topics: Record<string, { description: string; options: string }> = {
  usage: { description: "Usage: qpdf [options] infile [outfile]\nUse --empty instead of infile, --replace-input instead of outfile, and - for PDF stdin/stdout.\n@filename reads one argument per line; @- reads argument lines from stdin.\n--job-json-file=file applies a JSON job at that point in the argument list. Later options override earlier ones.", options: "empty replace-input job-json-file" },
  help: { description: "Use --help=topic or --help=--option for details. Help does not read PDF input.", options: "help version copyright show-crypto job-json-help" },
  "exit-status": { description: "0: success\n2: error (no completed output)\n3: success with warnings; --warning-exit-0 changes this to 0.\n--no-warn hides warnings without changing the exit status.", options: "warning-exit-0 no-warn" },
  general: { description: "Control passwords, warnings, and progress. Password files use their first line; - reads stdin. Progress is written to stderr so PDF stdout stays binary-safe.", options: "password password-file verbose progress no-warn warning-exit-0 allow-weak-crypto" },
  "advanced-control": { description: "--suppress-recovery stops on damaged cross-reference data or stream lengths.\n--password-is-hex-key interprets --password as the file encryption key.\n--password-mode accepts auto, bytes, unicode, or hex-bytes.", options: "suppress-recovery password-is-hex-key password-mode" },
  transformation: { description: "Rewrite a PDF's structure. --deterministic-id derives the document ID from output content for repeatable unencrypted rewrites, independent of time and output filename. --object-streams accepts preserve, disable, or generate; --stream-data accepts preserve, compress, or uncompress. --decode-level accepts none, generalized, specialized, or all.", options: "linearize decrypt qdf deterministic-id object-streams stream-data compress-streams recompress-flate compression-level decode-level coalesce-contents normalize-content min-version force-version preserve-unreferenced" },
  inspection: { description: "Inspect the input PDF without specifying an output file. --check validates structure and streams. --show-object takes an object number, number,generation, or trailer.", options: "check check-linearization show-linearization show-npages show-pages with-images show-xref show-object raw-stream-data filtered-stream-data show-encryption show-encryption-key is-encrypted requires-password list-attachments show-attachment" },
  "page-selection": { description: "--pages file [range] [--password=password] ... -- selects pages. Use . for the main input. Ranges are 1-based: 1-3, z for the last page, r1 for the last page, and :odd/:even. --collate interleaves source groups.", options: "pages collate split-pages" },
  modification: { description: "Change page content, rotation, annotations, labels, metadata, and resources. --rotate=angle:range accepts absolute angles or signed relative angles.", options: "rotate flatten-rotation flatten-annotations generate-appearances remove-info remove-metadata remove-structure remove-acroform remove-page-labels set-page-labels remove-unreferenced-resources preserve-unreferenced-resources externalize-inline-images ii-min-bytes optimize-images keep-inline-images oi-min-width oi-min-height oi-min-area" },
  "overlay-underlay": { description: "--overlay file [--from=range] [--to=range] [--repeat=range] [--password=password] -- adds pages over existing content; --underlay places them beneath it.", options: "overlay underlay" },
  attachments: { description: "--add-attachment file [--key=name] [--filename=name] [--description=text] [--replace] -- attaches bytes. --copy-attachments-from file [--prefix=text] [--password=password] -- copies attachments.", options: "add-attachment copy-attachments-from remove-attachment list-attachments show-attachment" },
  encryption: { description: "--encrypt user-password owner-password 256 -- creates AES-256 output. 40/128-bit RC4 requires --allow-weak-crypto. --copy-encryption=file reuses encryption settings, with --encryption-file-password=password if needed.", options: "encrypt decrypt copy-encryption encryption-file-password allow-weak-crypto password-mode" },
  json: { description: "--json[=version] inspects PDF objects. --json-key and --json-object select output. --json-stream-data accepts none, inline, or file. --json-input and --update-from-json consume PDF JSON, which is different from job JSON.", options: "json json-key json-object json-stream-data json-stream-prefix json-input json-output update-from-json" },
};

export const jobJsonHelp = `A job is a JSON object. Keys use camelCase versions of CLI options.\nUse strings for values and an empty string for flags. For example:\n{ "inputFile": "in.pdf", "outputFile": "out.pdf", "linearize": "" }\n{ "inputFile": "in.pdf", "showNpages": "" }\n{ "empty": "", "outputFile": "out.pdf", "pages": [{ "file": "in.pdf", "range": "1-z" }] }\nUse "deterministicId": "" for repeatable unencrypted rewrites.\nRepeated jsonKey, jsonObject, removeAttachment, rotate, and setPageLabels values are arrays of strings. rotate also accepts a single string.\nPages, overlay, underlay, addAttachment, and copyAttachmentsFrom are arrays of objects.\nEach object has a file and the options for that CLI group (for example password, range, from, to, repeat, key, filename, description, or prefix).\nEncryption uses { "userPassword": "user", "ownerPassword": "owner", "256bit": {} }; 40bit and 128bit also accept encryption options.\nJob files may be repeated and mixed with CLI options; later values take precedence.\nAll files are read from the supplied filesystem and remain subject to command limits.\n`;

export function qpdfHelp(topic = ""): { exitCode: number; stdout: string; stderr: string } {
  const names = Object.keys(topics);
  const selected = topic.startsWith("--") ? names.find(name => topics[name]!.options.split(" ").includes(topic.slice(2))) : topic;
  const entry = selected ? topics[selected] : undefined;
  if (topic && topic !== "all" && !entry) return { exitCode: 2, stdout: "", stderr: `qpdf: unknown help topic ${topic}\n` };
  const stdout = entry ? `${entry.description}\nOptions:\n${entry.options.split(" ").map(option => `  --${option}`).join("\n")}\n`
    : topic === "all" ? names.map(name => `${name}:\n${qpdfHelp(name).stdout}`).join("\n")
    : `Usage: qpdf [options] infile [outfile]\nUse --help=topic or --help=--option for details.\nTopics:\n${names.map(name => `  ${name}`).join("\n")}\n`;
  const lines: string[] = [];
  for (const paragraph of stdout.trimEnd().split("\n")) {
    let line = "";
    for (const word of paragraph.split(" ")) {
      if (line.length + word.length + 1 > 78) { lines.push(line); line = word; }
      else line += (line ? " " : "") + word;
    }
    lines.push(line);
  }
  return { exitCode: 0, stdout: lines.join("\n") + "\n", stderr: "" };
}

function optionName(key: string): string {
  let name = "--";
  for (const char of key) name += char >= "A" && char <= "Z" ? `-${char.toLowerCase()}` : char;
  return name;
}

export function jobArguments(text: string): string[] {
  const job: unknown = JSON.parse(text);
  const args: string[] = [];
  function object(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("job JSON requires an object");
    return value as Record<string, unknown>;
  }
  function string(value: unknown, key: string): string {
    if (typeof value !== "string") throw new Error(`job JSON ${key} must be a string`);
    return value;
  }
  function option(key: string, value: unknown) {
    const text = string(value, key);
    args.push(optionName(key) + (text === "" ? "" : `=${text}`));
  }
  const root = object(job);
  // Filenames have fixed roles regardless of the JSON object's property order.
  if (root.inputFile !== undefined) args.push(string(root.inputFile, "inputFile"));
  for (const [key, value] of Object.entries(root)) {
    if (key === "inputFile" || key === "outputFile") continue;
    if (["pages", "overlay", "underlay", "addAttachment", "copyAttachmentsFrom"].includes(key)) {
      if (!Array.isArray(value)) throw new Error(`job JSON ${key} must be an array`);
      if (key === "pages") args.push("--pages");
      for (const item of value) {
        const group = object(item);
        if (key !== "pages") args.push(optionName(key));
        const file = string(group.file, `${key}.file`);
        args.push(file);
        if (key === "pages" && group.range !== undefined) args.push(string(group.range, "pages.range"));
        for (const [name, setting] of Object.entries(group)) {
          if (name === "file" || key === "pages" && name === "range") continue;
          const allowed = key === "pages" ? ["password"] : key === "copyAttachmentsFrom" ? ["password", "prefix"] : key === "addAttachment" ? ["key", "filename", "description", "creationdate", "moddate", "mimetype", "replace"] : ["password", "from", "to", "repeat"];
          if (!allowed.includes(name)) throw new Error(`unknown job JSON ${key} key ${name}`);
          option(name, setting);
        }
        if (key !== "pages") args.push("--");
      }
      if (key === "pages") args.push("--");
    } else if (key === "encrypt") {
      const encryption = object(value);
      const modes = ["40bit", "128bit", "256bit"].filter(mode => encryption[mode] !== undefined);
      if (modes.length !== 1) throw new Error("job JSON encrypt requires exactly one of 40bit, 128bit, or 256bit");
      for (const name of Object.keys(encryption)) if (!["userPassword", "ownerPassword", ...modes].includes(name)) throw new Error(`unknown job JSON encrypt key ${name}`);
      args.push("--encrypt", string(encryption.userPassword, "userPassword"), string(encryption.ownerPassword, "ownerPassword"), modes[0]!.slice(0, -3));
      for (const [name, setting] of Object.entries(object(encryption[modes[0]!]))) option(name, setting);
      args.push("--");
    } else if (["jsonKey", "jsonObject", "removeAttachment", "setPageLabels"].includes(key) || key === "rotate" && Array.isArray(value)) {
      if (!Array.isArray(value)) throw new Error(`job JSON ${key} must be an array`);
      if (key === "setPageLabels") args.push("--set-page-labels", ...value.map(item => string(item, key)), "--");
      else for (const item of value) option(key, item);
    } else {
      option(key, value);
    }
  }
  if (root.outputFile !== undefined) args.push(string(root.outputFile, "outputFile"));
  return args;
}

export function checkRecoveryWarning(message: string, suppress: boolean): void {
  if (suppress && message.startsWith("Recovered stream length")) throw new PdfError("E_PARSE", message.replace("Recovered", "Invalid"));
}
