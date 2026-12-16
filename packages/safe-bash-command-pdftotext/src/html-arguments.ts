import { parseStrictIntArg } from "./integer-argument.js";

export const SUPPORTED_ENCODINGS = new Set([
  "ASCII7",
  "Latin1",
  "UTF-8",
  "UTF-16",
  "Symbol",
  "ZapfDingbats"
]);

export interface HtmlPlan {
  readonly inputPath: string; readonly outPath: string; readonly companionPath: string | undefined; readonly imageDirectory: string; readonly imageBase: string;
  readonly noMerge: boolean;
  readonly convertPdfLinks: boolean; readonly singleDocument: boolean; readonly complex: boolean; readonly noframes: boolean; readonly quiet: boolean; readonly fontFullName: boolean; readonly hidden: boolean; readonly noRoundCoord: boolean; readonly xmlMode: boolean; readonly stdoutOutput: boolean; readonly ignoreImages: boolean; readonly dataUrls: boolean; readonly nodrm: boolean;
  readonly firstPage: number; readonly lastPage: number; readonly zoom: number; readonly wordBreakThreshold: number;
  readonly imageFmt: "png" | "jpg"; readonly encoding: string; readonly userPassword: string | undefined; readonly ownerPassword: string | undefined;
}
export function parseHtmlArguments(argv: readonly string[], hasStdin = false): HtmlPlan | { exitCode: number; stdout: string; stderr: string } {
    let noMerge = false;
    let convertPdfLinks = false;
    let singleDocument = false;
    let complex = false;
    let noframes = false;
    let quiet = false;
    let fontFullName = false;
    let hidden = false;
    let xmlMode = false;
    let noRoundCoord = false;
    let toStdout = false;
    let ignoreImages = false;
    let dataUrls = false;
    let nodrm = false;
    let firstPage = 1;
    let lastPage = 0;
    let zoom = 1.5;
    let wordBreakThreshold = 0.1;
    let imageFmt: "png" | "jpg" = "png";
    let encoding = "UTF-8";
    let userPassword: string | undefined;
    let ownerPassword: string | undefined;
    const positionals: string[] = [];
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]!;
        if (arg === "--") {
            positionals.push(...argv.slice(i + 1));
            break;
        }
        if (arg === "-v" || arg === "--version") {
            return { exitCode: 0, stdout: "pdftohtml version 24.08.0\n", stderr: "" };
        }
        if (arg === "-h" || arg === "-help" || arg === "--help" || arg === "-?") {
            return {
                exitCode: 0,
                stdout: "Usage: pdftohtml [options] <PDF-file> [<html-file>|<xml-file>]\n  -xml / -stdout / -s / -i / -noframes / -c / -f <int> / -l <int>\n",
                stderr: ""
            };
        }
        if (arg === "-c") complex = true;
        else if (arg === "-noframes") noframes = true;
        else if (arg === "-q") quiet = true;
        else if (arg === "-s") singleDocument = true;
        else if (arg === "-xml")
            xmlMode = true;
        else if (arg === "-fontfullname")
            fontFullName = true;
        else if (arg === "-hidden")
            hidden = true;
        else if (arg === "-noroundcoord")
            noRoundCoord = true;
        else if (arg === "-stdout")
            toStdout = true;
        else if (arg === "-i")
            ignoreImages = true;
        else if (arg === "-nodrm")
            nodrm = true;
        else if (arg === "-dataurls")
            dataUrls = true;
        else if (arg === "-f" || arg === "-l") {
            const page = parseStrictIntArg(argv[++i]);
            if (page === undefined) return { exitCode: 1, stdout: "", stderr: `Command Line Error: Invalid ${arg} page number\n` };
            if (arg === "-f") firstPage = Math.max(1, page);
            else lastPage = Math.max(0, page);
        }
        else if (arg === "-zoom") {
            const z = Number.parseFloat(argv[++i] ?? "1");
            if (Number.isFinite(z) && z > 0)
                zoom = z;
        }
        else if (arg === "-wbt") {
            const threshold = Number.parseFloat(argv[++i] ?? "");
            if (!Number.isFinite(threshold)) return { exitCode: 99, stdout: "", stderr: "Command Line Error: Invalid word break threshold\n" };
            wordBreakThreshold = threshold / 100;
        }
        else if (arg === "-fmt") {
            const fmtVal = (argv[++i] ?? "").toLowerCase();
            if (fmtVal === "png")
                imageFmt = "png";
            else if (fmtVal === "jpg" || fmtVal === "jpeg")
                imageFmt = "jpg";
            else {
                return { exitCode: 99, stdout: "", stderr: `Command Line Error: Invalid image format '${fmtVal}'\n` };
            }
        }
        else if (arg === "-enc") {
            const nextEnc = argv[++i] ?? "";
            if (!SUPPORTED_ENCODINGS.has(nextEnc)) {
                return { exitCode: 99, stdout: "", stderr: `Command Line Error: Unknown encoding '${nextEnc}'\n` };
            }
            encoding = nextEnc;
        }
        else if (arg === "-upw")
            userPassword = argv[++i] ?? "";
        else if (arg === "-opw")
            ownerPassword = argv[++i] ?? "";
        else if (arg === "-p") convertPdfLinks = true;
        else if (arg === "-nomerge") noMerge = true;
        else if (!arg.startsWith("-") || arg === "-") {
            positionals.push(arg);
        }
        else {
            return { exitCode: 1, stdout: "", stderr: `Command Line Error: Unknown option '${arg}'\n` };
        }
    }
    const inputPath = positionals[0] ?? (hasStdin ? "-" : undefined);
    if (!inputPath || positionals.length > 2) {
        return { exitCode: positionals.length > 2 ? 1 : 99, stdout: "", stderr: "Usage: pdftohtml [options] <PDF-file> [<html-file>]\n" };
    }
    const explicitOut = positionals[1];
    const complexPages = complex && !xmlMode && !singleDocument;
    const stdoutOutput = !complexPages && (toStdout || explicitOut === "-" || (inputPath === "-" && !explicitOut));
    const defaultExt = xmlMode ? ".xml" : ".html";
    const inputStem = inputPath.toLowerCase().endsWith(".pdf") ? inputPath.slice(0, -4) : inputPath;
    let outPath = explicitOut
        ? explicitOut.endsWith(".xml") || (!xmlMode && explicitOut.endsWith(".html"))
            ? explicitOut
            : `${explicitOut}${defaultExt}`
        : inputStem + defaultExt;
    let companionPath: string | undefined;
    if (singleDocument && !xmlMode && !noframes && !stdoutOutput) {
        const stem = explicitOut
            ? explicitOut.endsWith(".html") || explicitOut.endsWith(".HTML") ? explicitOut.slice(0, -5) : explicitOut
            : inputStem;
        outPath = `${stem}-html.html`;
        if (!complex) companionPath = `${stem}s.html`;
    }
    complex = complexPages;
    const imageDirectory = outPath.slice(0, outPath.lastIndexOf("/") + 1);
    const imageBase = outPath.slice(imageDirectory.length, singleDocument && !xmlMode && !noframes && !stdoutOutput ? -10 : outPath.endsWith(".html") ? -5 : -4);
    return { noMerge, convertPdfLinks, imageBase, complex, noframes, quiet, inputPath, outPath, companionPath, imageDirectory, singleDocument: singleDocument || complex, fontFullName, hidden, noRoundCoord, xmlMode, stdoutOutput, ignoreImages, dataUrls, nodrm, firstPage, lastPage, zoom, wordBreakThreshold, imageFmt, encoding, userPassword, ownerPassword };
}
