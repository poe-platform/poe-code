import { resolvePath } from "@poe-code/safe-fs/core";
import { isWordPackage } from "./docx-parts.js";
import { pdfaPart } from "./pdfa-part.js";
import type { SofficeCliResult } from "./command.js";

export interface SofficeArguments {
  readonly convertSpec: string | undefined;
  readonly catMode: boolean;
  readonly outdir: string;
  readonly inputs: readonly string[];
}

export function parseSofficeArguments(argv: readonly string[], cwd: string): SofficeArguments | SofficeCliResult {
  let convertSpec: string | undefined;
  let catMode = false;
  let outdir = cwd;
  const inputs: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      inputs.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "--help" || arg === "-h") {
      return {
        exitCode: 0,
        stdout: "LibreOffice 24.8 (@poe-code/pdf-ast)\nUsage: soffice --headless --convert-to <format> [--outdir <dir>] <files...>\n",
        stderr: ""
      };
    }
    if (arg === "--version") {
      return {
        exitCode: 0,
        stdout: "LibreOffice 24.8.0.0 (@poe-code/pdf-ast)\n",
        stderr: ""
      };
    }
    if (arg === "--cat" || arg === "-cat") {
      catMode = true;
      continue;
    }
    if (arg.startsWith("-env:UserInstallation=")) {
      const value = arg.slice("-env:UserInstallation=".length);
      try {
        const uri = new URL(value);
        const decoded = decodeURIComponent(value);
        if (value.startsWith("file:///") && !uri.hostname &&
            !value.includes("?") && !value.includes("#") && !value.includes("\\") &&
            !Array.from(decoded).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) {
          // Each invocation already has caller-owned state; no profile is opened or created.
          continue;
        }
      } catch {
        // Invalid URLs and percent escapes use the ordinary unsupported-option error.
      }
      return { exitCode: 1, stdout: "", stderr: `Error in option: ${arg}\n` };
    }
    const option = arg.startsWith("--") ? arg.slice(2) : arg.startsWith("-") ? arg.slice(1) : "";
    const equals = option.indexOf("=");
    const name = equals < 0 ? option : option.slice(0, equals);
    if (["convert-to", "outdir", "infilter", "pidfile", "language"].includes(name)) {
      const value = equals < 0 ? argv[++i] : option.slice(equals + 1);
      if (!value || (equals < 0 && value.startsWith("-"))) {
        return { exitCode: 1, stdout: "", stderr: `Error: ${arg} requires a value\n` };
      }
      if (["infilter", "pidfile", "language"].includes(name)) {
        return { exitCode: 1, stdout: "", stderr: `Error: --${name} is not supported\n` };
      }
      if (name === "convert-to") convertSpec = value;
      if (name === "outdir") outdir = value;
    } else if (equals < 0 && ["headless", "invisible", "nologo", "nodefault", "nolockcheck", "norestore", "nofirststartwizard"].includes(name)) {
      continue;
    } else if (arg.startsWith("-")) {
      return { exitCode: 1, stdout: "", stderr: `Error in option: ${arg}\n` };
    } else {
      inputs.push(arg);
    }
  }

  if (convertSpec) {
    const [extension, filter] = convertSpec.split(":");
    const format = extension!.toLowerCase();
    const optionsStart = convertSpec.indexOf(":", convertSpec.indexOf(":") + 1);
    let singlePageSheets = false;
    if (format === "pdf" && optionsStart >= 0) {
      try {
        const filterData = JSON.parse(convertSpec.slice(optionsStart + 1));
        const unwrap = (key: string) => {
          const value = filterData?.[key];
          return value && typeof value === "object" && "value" in value ? value.value : value;
        };
        const encrypt = unwrap("EncryptFile"), password = unwrap("DocumentOpenPassword");
        if (!pdfaPart(convertSpec.slice(optionsStart + 1)) && ((encrypt !== undefined && encrypt !== false && encrypt !== "false") ||
            (password !== undefined && password !== ""))) {
          return { exitCode: 1, stdout: "", stderr: "Error: PDF password encryption (EncryptFile/DocumentOpenPassword) is not supported; use a PDF encryption tool to protect the output.\n" };
        }
        const option = filterData?.SinglePageSheets;
        singlePageSheets = option?.type === "boolean" && (option.value === "true" || option.value === true);
      } catch {
        // Invalid JSON FilterData keeps LibreOffice's default export behavior.
      }
    }
    for (const input of inputs) {
      const lower = input.toLowerCase();
      const spreadsheet = [".xls", ".xlsx", ".csv", ".ods", ".fods"].some(extension => lower.endsWith(extension));
      if (spreadsheet && singlePageSheets) {
        return { exitCode: 1, stdout: "", stderr: "Error: PDF SinglePageSheets export is not supported\n" };
      }
      const presentation = [".pptx", ".odp"].some(extension => lower.endsWith(extension));
      const filters = format === "pdf"
        ? spreadsheet ? ["calc_pdf_Export", "writer_pdf_Export"] : [presentation ? "impress_pdf_Export" : "writer_pdf_Export"]
        : format === "csv" ? ["Text - txt - csv (StarCalc)"]
        : format === "txt" ? ["txt_Export", "Text", "Text (encoded)"]
        : format === "xlsx" ? ["xlsx_Export", "Calc MS Excel 2007 XML", "Calc Office Open XML"]
        : format === "ods" ? ["calc8"]
        : format === "xls" ? ["MS Excel 97"]
        : format === "fods" ? ["OpenDocument Spreadsheet Flat XML"]
        : format === "pptx" ? ["Impress MS PowerPoint 2007 XML", "Impress Office Open XML"]
        : format === "odp" ? ["impress8"]
        : format === "doc" ? ["MS Word 97"]
        : format === "rtf" ? ["Rich Text Format"]
        : format === "odt" ? ["writer8"]
        : format === "docx" ? ["docx_Export", "Office Open XML Text", "MS Word 2007 XML"]
        : format === "html" ? ["html_Export", spreadsheet ? "HTML (StarCalc)" : presentation ? "impress_html_Export" : "HTML (StarWriter)"]
        : [`${format}_Export`];
      if ((!filter || filters.includes(filter)) &&
          (["pdf", "docx", "html", "txt", "md"].includes(format) ||
          (format === "rtf" && (isWordPackage(lower) || lower.endsWith(".doc"))) ||
          (["odt", "doc"].includes(format) && !spreadsheet && !presentation && !lower.endsWith(".pdf")) ||
          (["pptx", "odp"].includes(format) && presentation) ||
          (format === "rtf" && lower.endsWith(".odt")) ||
          (["ods", "xls", "fods"].includes(format) && spreadsheet) ||
          (["csv", "xlsx"].includes(format) && !isWordPackage(lower) && ![".odt", ".odp", ".rtf", ".pptx"].some(extension => lower.endsWith(extension))) ||
          (format === "png" && lower.endsWith(".pdf")))) continue;
      const basename = input.split("/").at(-1) ?? "document", dot = basename.lastIndexOf(".");
      const stem = dot >= 0 && dot < basename.length - 1 ? basename.slice(0, dot) : basename;
      const output = resolvePath(cwd, outdir, `${stem}.${format}`);
      return { exitCode: 1, stdout: "", stderr: `Error: no export filter for ${output} found, aborting.\n` };
    }
  }

  return { convertSpec, catMode, outdir, inputs };
}

