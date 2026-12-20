import type { RenderToPngOptions } from "@poe-code/pdf-ast";
import type { PdftoppmCliResult } from "./index.js";
export const VALUE_FLAGS = new Set([
  "-r",
  "-rx",
  "-ry",
  "-scale-to",
  "-scale-to-x",
  "-scale-to-y",
  "-f",
  "-l",
  "-x",
  "-y",
  "-W",
  "-H",
  "-sz",
  "-sep",
  "-setpageno",
  "-displayprofile",
  "-defaultgrayprofile",
  "-defaultrgbprofile",
  "-defaultcmykprofile",
  "-upw",
  "-opw",
  "-tiffcompression",
  "-aa",
  "-aaVector",
  "-thinlinemode",
  "-freetype",
  "-jpegopt",
]);

const INTEGER_FLAGS = new Set(["-scale-to", "-scale-to-x", "-scale-to-y", "-f", "-l", "-x", "-y", "-W", "-H", "-sz", "-setpageno"]);
const RESOLUTION_FLAGS = new Set(["-r", "-rx", "-ry"]);

export interface PdftoppmPlan {
  readonly profiles: Partial<Record<"display" | "gray" | "rgb" | "cmyk", string>>;
  readonly overprint: boolean;
  readonly format: "ppm" | "pgm" | "pbm" | "png" | "svg" | "jpg" | "tif";
  readonly colorMode: "rgb" | "gray" | "mono";
  readonly dpiX: number;
  readonly dpiY: number;
  readonly scaleTo: number;
  readonly scaleToX: number;
  readonly scaleToY: number;
  readonly scaleDimensionBeforeRotation: boolean;
  readonly firstPage: number;
  readonly lastPage: number;
  readonly oddOnly: boolean;
  readonly evenOnly: boolean;
  readonly singleFile: boolean;
  readonly forceNum: boolean;
  readonly sep: string;
  readonly setPageNo: number | undefined;
  readonly cropX: number;
  readonly cropY: number;
  readonly cropW: number;
  readonly cropH: number;
  readonly hasCrop: boolean;
  readonly useCropBox: boolean;
  readonly hideAnnotations: boolean;
  readonly transparent: boolean;
  readonly progress: boolean;
  readonly quiet: boolean;
  readonly jpegDiagnostics: string;
  readonly jpegOptimize: boolean;
  readonly jpegQuality: number;
  readonly jpegProgressive: boolean;
  readonly jpegColorSpace: "rgb" | "cmyk";
  readonly tiffCompression: "none" | "packbits" | "deflate" | "lzw" | "jpeg";
  readonly useFreeType: boolean;
  readonly antialiasText: boolean;
  readonly antialiasVector: boolean;
  readonly thinLineMode: "none" | "solid" | "shape";
  readonly password: string;
  readonly positionals: string[];
  readonly inputPath: string;
}

export function* parsePdftoppmArgsSteps(argv: readonly string[], hasStdin: boolean): Generator<void, PdftoppmPlan | PdftoppmCliResult, void> {
    let cooperativeWork = 63;
    let format: "ppm" | "pgm" | "pbm" | "png" | "svg" | "jpg" | "tif" = "ppm";
    const profiles: PdftoppmPlan["profiles"] = {};
    let overprint = false;
    let explicitContainer: "png" | "tif" | "jpg" | "svg" | undefined;
    let colorMode: "rgb" | "gray" | "mono" = "rgb";
    let dpi = 0;
    let dpiX = 150;
    let dpiY = 150;
    let scaleTo = 0;
    let scaleToX = 0;
    let scaleToY = 0;
    let scaleDimensionBeforeRotation = false;
    let firstPage = 1;
    let lastPage = 0;
    let oddOnly = false;
    let evenOnly = false;
    let singleFile = false;
    let forceNum = false;
    let sep = "-";
    let setPageNo: number | undefined;
    let cropX = 0;
    let cropY = 0;
    let cropW = 0;
    let cropH = 0;
    let hasCrop = false;
    let useCropBox = false;
    let hideAnnotations = false;
    let transparent = false;
    let progress = false;
    let quiet = false;
    let jpegOptions = "";
    let jpegColorSpace: "rgb" | "cmyk" = "rgb";
    let tiffCompression: "none" | "packbits" | "deflate" | "lzw" | "jpeg" = "none";
    let useFreeType = true;
    let antialiasText = true;
    let antialiasVector = true;
    let thinLineMode: "none" | "solid" | "shape" = "none";
    let password = "";
    const positionals: string[] = [];
    for (let i = 0; i < argv.length; i++) {
        if (++cooperativeWork % 64 === 0)
            yield;
        const arg = argv[i]!;
        if (arg === "--") {
            positionals.push(...argv.slice(i + 1));
            break;
        }
        if (VALUE_FLAGS.has(arg)) {
            const value = argv[i + 1];
            if (value === undefined) {
                return { exitCode: 99, stdout: "", stderr: `Missing value for '${arg}'\n` };
            }
            const integer = INTEGER_FLAGS.has(arg);
            const resolution = RESOLUTION_FLAGS.has(arg);
            if (integer || resolution) {
                const unsigned = value.startsWith("+") || value.startsWith("-") ? value.slice(1) : value;
                const validInteger = [...unsigned].every(char => char >= "0" && char <= "9");
                const validResolution = [...unsigned].every(char => "0123456789.eE+-".includes(char))
                    && (Number.isFinite(Number(value)) || unsigned === "" || unsigned === ".");
                if (integer ? !validInteger : !validResolution) {
                    return { exitCode: 99, stdout: "", stderr: `Bad '${arg}' value on command line\n` };
                }
            }
        }
        if (arg === "-v" || arg === "--version") {
            return { exitCode: 0, stdout: "", stderr: "pdftoppm version 24.08.0\n" };
        }
        if (arg === "-h" || arg === "-help" || arg === "--help" || arg === "-?") {
            return {
                exitCode: 0,
                stdout: "Usage: pdftoppm [options] [PDF-file [PPM-root]]\n  -png / -gray / -mono / -svg / -r <fp> / -rx <fp> / -ry <fp> / -f <int> / -l <int> / -singlefile / -x <int> / -y <int> / -W <int> / -H <int> / -cropbox\n",
                stderr: "",
            };
        }
        if (arg === "-png") {
            format = "png";
            explicitContainer = "png";
        }
        else if (arg === "-tiff") {
            format = "tif";
            explicitContainer = "tif";
        }
        else if (arg === "-jpeg" || arg === "-jpg" || arg === "-jpegcmyk") {
            format = "jpg";
            jpegColorSpace = arg === "-jpegcmyk" ? "cmyk" : "rgb";
            explicitContainer = "jpg";
        }
        else if (arg === "-gray") {
            if (colorMode === "mono") {
                return { exitCode: 99, stdout: "", stderr: "Usage: pdftoppm [options] [PDF-file [PPM-root]]\n" };
            }
            colorMode = "gray";
            if (!explicitContainer)
                format = "pgm";
        }
        else if (arg === "-mono") {
            if (colorMode === "gray") {
                return { exitCode: 99, stdout: "", stderr: "Usage: pdftoppm [options] [PDF-file [PPM-root]]\n" };
            }
            colorMode = "mono";
            if (!explicitContainer)
                format = "pbm";
        }
        else if (arg === "-svg") {
            format = "svg";
            explicitContainer = "svg";
        }
        else if (arg === "-ppm")
            format = "ppm";
        else if (arg === "-singlefile")
            singleFile = true;
        else if (arg === "-forcenum")
            forceNum = true;
        else if (arg === "-o")
            oddOnly = true;
        else if (arg === "-e")
            evenOnly = true;
        else if (arg === "-cropbox")
            useCropBox = true;
        else if (arg === "-hide-annotations")
            hideAnnotations = true;
        else if (arg === "-transp")
            transparent = true;
        else if (arg === "-overprint") {
            overprint = true;
        }
        else if (arg === "-progress")
            progress = true;
        else if (arg === "-q")
            quiet = true;
        else if (arg === "-jpegopt") {
            jpegOptions = argv[++i]!;
        }
        else if (arg === "-tiffcompression") {
            const comp = (argv[++i] ?? "").toLowerCase();
            if (comp === "none" ||
                comp === "packbits" ||
                comp === "deflate" ||
                comp === "lzw" ||
                comp === "jpeg") {
                tiffCompression = comp;
            }
            else {
                return {
                    exitCode: 99,
                    stdout: "",
                    stderr: quiet ? "" : `Bad '-tiffcompression' value on command line\n`,
                };
            }
        }
        else if (arg === "-aa") {
            const v = (argv[++i] ?? "").toLowerCase();
            if (v === "yes")
                antialiasText = true;
            else if (v === "no")
                antialiasText = false;
            else {
                return { exitCode: 99, stdout: "", stderr: quiet ? "" : `Bad '-aa' value on command line\n` };
            }
        }
        else if (arg === "-aaVector") {
            const v = (argv[++i] ?? "").toLowerCase();
            if (v === "yes")
                antialiasVector = true;
            else if (v === "no")
                antialiasVector = false;
            else {
                return { exitCode: 99, stdout: "", stderr: quiet ? "" : `Bad '-aaVector' value on command line\n` };
            }
        }
        else if (arg === "-thinlinemode") {
            const v = (argv[++i] ?? "").toLowerCase();
            if (v === "none" || v === "solid" || v === "shape")
                thinLineMode = v;
            else {
                return { exitCode: 99, stdout: "", stderr: quiet ? "" : `Bad '-thinlinemode' value on command line\n` };
            }
        }
        else if (arg === "-displayprofile") profiles.display = argv[++i]!;
        else if (arg === "-defaultgrayprofile") profiles.gray = argv[++i]!;
        else if (arg === "-defaultrgbprofile") profiles.rgb = argv[++i]!;
        else if (arg === "-defaultcmykprofile") profiles.cmyk = argv[++i]!;
        else if (arg === "-freetype") {
            useFreeType = argv[++i] !== "no";
        }
        else if (arg === "-setpageno") {
            const n = Number.parseInt(argv[++i] ?? "", 10);
            if (Number.isFinite(n))
                setPageNo = n;
        }
        else if (arg === "-sep") {
            sep = (argv[++i] ?? "-").slice(0, 1);
        }
        else if (arg === "-r") {
            dpi = Number(argv[++i]) || 0;
        }
        else if (arg === "-rx") {
            dpiX = Number(argv[++i]) || 150;
        }
        else if (arg === "-ry") {
            dpiY = Number(argv[++i]) || 150;
        }
        else if (arg === "-scale-dimension-before-rotation") {
            scaleDimensionBeforeRotation = true;
        }
        else if (arg === "-scale-to") {
            scaleTo = Math.max(0, Number(argv[++i] ?? "0") || 0);
        }
        else if (arg === "-scale-to-x") {
            scaleToX = Number(argv[++i] ?? "0") || 0;
        }
        else if (arg === "-scale-to-y") {
            scaleToY = Number(argv[++i] ?? "0") || 0;
        }
        else if (arg === "-f") {
            firstPage = Math.max(1, Number.parseInt(argv[++i] ?? "1", 10) || 1);
        }
        else if (arg === "-l") {
            lastPage = Math.max(0, Number.parseInt(argv[++i] ?? "0", 10) || 0);
        }
        else if (arg === "-x") {
            cropX = Number.parseInt(argv[++i] ?? "0", 10) || 0;
            hasCrop = true;
        }
        else if (arg === "-y") {
            cropY = Number.parseInt(argv[++i] ?? "0", 10) || 0;
            hasCrop = true;
        }
        else if (arg === "-W") {
            cropW = Math.max(0, Number.parseInt(argv[++i] ?? "0", 10) || 0);
            hasCrop = true;
        }
        else if (arg === "-H") {
            cropH = Math.max(0, Number.parseInt(argv[++i] ?? "0", 10) || 0);
            hasCrop = true;
        }
        else if (arg === "-sz") {
            const sz = Math.max(0, Number.parseInt(argv[++i] ?? "0", 10) || 0);
            cropW = sz;
            cropH = sz;
            hasCrop = true;
        }
        else if (arg === "-upw" || arg === "-opw") {
            password = argv[++i] ?? "";
        }
        else if (!arg.startsWith("-") || arg === "-") {
            positionals.push(arg);
        }
        else {
            return { exitCode: 99, stdout: "", stderr: `Unknown option '${arg}'\n` };
        }
    }
    const inputPath = positionals[0] ?? (hasStdin ? "-" : undefined);
    if (!inputPath || positionals.length > 2) {
        return { exitCode: 99, stdout: "", stderr: "Usage: pdftoppm [options] [PDF-file [PPM-root]]\n" };
    }
    const jpeg = yield* parseJpegOptionsSteps(jpegOptions);
    if (jpegOptions && format !== "jpg") jpeg.jpegDiagnostics = "Warning: -jpegopt only valid with jpeg output.\n" + jpeg.jpegDiagnostics;
    // Poppler applies -r only when at least one axis still has the default DPI.
    if (dpi !== 0 && (dpiX === 150 || dpiY === 150)) dpiX = dpiY = dpi;
    // Signed origins apply to raster slices; preserve SVG geometry.
    if (format === "svg") { cropX = Math.max(0, cropX); cropY = Math.max(0, cropY); }
    return { profiles, overprint, format, colorMode, dpiX: dpiX < 0 ? 1 : dpiX, dpiY: dpiY < 0 ? 1 : dpiY, scaleTo, scaleToX, scaleToY, scaleDimensionBeforeRotation, firstPage, lastPage, oddOnly, evenOnly, singleFile, forceNum, sep, setPageNo, cropX, cropY, cropW, cropH, hasCrop, useCropBox, hideAnnotations, transparent, progress, quiet, ...jpeg, jpegColorSpace, tiffCompression, useFreeType, antialiasText, antialiasVector, thinLineMode, password, positionals, inputPath };
}

function* parseJpegOptionsSteps(options: string) {
    let jpegQuality = 75, jpegOptimize = false, jpegProgressive = false, jpegDiagnostics = "";
    let cooperativeWork = 63;
    // Poppler accepts an empty list and a trailing comma, but not empty entries.
    for (let start = 0; start < options.length;) {
        if (++cooperativeWork % 64 === 0) yield;
        const comma = options.indexOf(",", start);
        const part = options.slice(start, comma < 0 ? undefined : comma);
        start = comma < 0 ? options.length : comma + 1;
        const equals = part.indexOf("=");
        const key = equals < 0 ? part : part.slice(0, equals);
        const value = part.slice(equals + 1);
        if (equals >= 0 && key === "quality") {
            const digits = value.startsWith("+") || value.startsWith("-") ? value.slice(1) : value;
            if (![...digits].every(char => char >= "0" && char <= "9")) {
                jpegDiagnostics = "Invalid jpeg quality\n";
                break;
            }
            const quality = Number(value) || 0;
            // Splash continues with the quality already assigned by Poppler:
            // negative values use the encoder default; values over 100 clamp.
            jpegQuality = quality < 0 ? 75 : Math.min(quality, 100);
            if (quality < 0 || quality > 100) {
                jpegDiagnostics = "jpeg quality must be between 0 and 100\n";
                break;
            }
        } else if (equals >= 0 && (key === "progressive" || key === "optimize" || key === "optimise")) {
            if (key === "progressive") jpegProgressive = value === "y";
            else jpegOptimize = value === "y";
            if (value !== "y" && value !== "n") {
                jpegDiagnostics = `jpeg ${key === "optimise" ? "optimize" : key} option must be "y" or "n"\n`;
                break;
            }
        } else {
            jpegDiagnostics = `Unknown jpeg option "${key}"\n`;
            break;
        }
    }
    return { jpegQuality, jpegOptimize, jpegProgressive, jpegDiagnostics };
}

const VALID_CAIRO_ANTIALIAS = new Set([
  "default",
  "none",
  "gray",
  "subpixel",
  "fast",
  "good",
  "best",
]);

export const CAIRO_VALUE_FLAGS = new Set([
  ...VALUE_FLAGS,
  "-antialias",
  "-icc",
  "-paper",
  "-paperw",
  "-paperh",
]);

export interface PdftocairoPlan {
  readonly antialias: NonNullable<RenderToPngOptions["cairoAntialias"]>;
  readonly format: "png" | "jpg" | "tif" | "svg" | "pdf" | "ps" | "eps";
  readonly grayMode: boolean;
  readonly monoMode: boolean;
  readonly quiet: boolean;
  readonly firstPage: number;
  readonly lastPage: number;
  readonly oddOnly: boolean;
  readonly evenOnly: boolean;
  readonly cropX: number;
  readonly cropY: number;
  readonly cropW: number;
  readonly cropH: number;
  readonly hasCrop: boolean;
  readonly paperW: number;
  readonly paperH: number;
  readonly origPageSizes: boolean;
  readonly noCrop: boolean;
  readonly expand: boolean;
  readonly noShrink: boolean;
  readonly noCenter: boolean;
  readonly duplex: boolean;
  readonly postscriptLevel: 2 | 3;
  readonly password: string;
  readonly forwardedArgs: string[];
  readonly positionals: string[];
  readonly inputPath: string;
}

export function* parsePdftocairoArgsSteps(argv: readonly string[], hasStdin: boolean): Generator<void, PdftocairoPlan | PdftoppmCliResult, void> {
    let cooperativeWork = 63;
    let format: "png" | "jpg" | "tif" | "svg" | "pdf" | "ps" | "eps" = "png";
    let antialias: PdftocairoPlan["antialias"] = "default";
    const outputFormats = new Set<PdftocairoPlan["format"]>();
    let grayMode = false;
    let monoMode = false;
    let quiet = false;
    let firstPage = 1;
    let lastPage = 0;
    let oddOnly = false;
    let evenOnly = false;
    let cropX = 0;
    let cropY = 0;
    let cropW = 0;
    let cropH = 0;
    let hasCrop = false;
    let paperW = 0;
    let paperH = 0;
    let customPaperW = false;
    let customPaperH = false;
    let origPageSizes = false;
    let noCrop = false;
    let expand = false;
    let noShrink = false;
    let noCenter = false;
    let duplex = false;
    let namedPaper = false;
    let jpegOptions = "";
    let icc: string | undefined;
    let level2 = false;
    let level3 = false;
    let password = "";
    const forwardedArgs: string[] = ["-scale-dimension-before-rotation"];
    const positionals: string[] = [];
    for (let i = 0; i < argv.length; i++) {
        if (++cooperativeWork % 64 === 0)
            yield;
        const arg = argv[i]!;
        if (arg === "--") {
            positionals.push(...argv.slice(i + 1));
            break;
        }
        if (arg === "-v" || arg === "--version") {
            return { exitCode: 0, stdout: "", stderr: "pdftocairo version 24.08.0\n" };
        }
        if (arg === "-h" || arg === "-help" || arg === "--help" || arg === "-?") {
            return {
                exitCode: 0,
                stdout: "Usage: pdftocairo [options] <PDF-file> [<output-file>]\n  -png / -jpeg / -tiff / -ps / -eps / -pdf / -svg\n",
                stderr: "",
            };
        }
        if (arg === "-png") {
            format = "png";
            outputFormats.add(format);
            forwardedArgs.push("-png");
        }
        else if (arg === "-jpeg" || arg === "-jpg") {
            format = "jpg";
            outputFormats.add(format);
            forwardedArgs.push("-jpeg");
        }
        else if (arg === "-tiff") {
            format = "tif";
            outputFormats.add(format);
            forwardedArgs.push("-tiff");
        }
        else if (arg === "-svg") {
            format = "svg";
            outputFormats.add(format);
        }
        else if (arg === "-pdf") {
            format = "pdf";
            outputFormats.add(format);
        }
        else if (arg === "-ps") {
            format = "ps";
            outputFormats.add(format);
        }
        else if (arg === "-eps") {
            format = "eps";
            outputFormats.add(format);
        }
        else if (arg === "-gray") {
            grayMode = true;
        }
        else if (arg === "-mono") {
            monoMode = true;
        }
        else if (arg === "-q") {
            quiet = true;
            forwardedArgs.push("-q");
        }
        else if (arg === "-antialias") {
            const mode = (argv[++i] ?? "").toLowerCase();
            if (!VALID_CAIRO_ANTIALIAS.has(mode)) {
                return {
                    exitCode: 99,
                    stdout: "",
                    stderr: quiet ? "" : `Bad '-antialias' value on command line\n`,
                };
            }
            antialias = mode as PdftocairoPlan["antialias"];
        }
        else if (arg === "-icc") {
            icc = argv[++i];
            if (icc === undefined) return { exitCode: 99, stdout: "", stderr: "Missing value for '-icc'\n" };
            forwardedArgs.push("-displayprofile", icc);
        }
        else if (arg === "-paper") {
            namedPaper = true;
            const pName = argv[++i] ?? "";
            if (pName === "letter") {
                paperW = 612;
                paperH = 792;
            }
            else if (pName === "legal") {
                paperW = 612;
                paperH = 1008;
            }
            else if (pName === "A3") {
                paperW = 842;
                paperH = 1191;
            }
            else if (pName === "A4") {
                paperW = 595;
                paperH = 842;
            }
            else if (pName === "match") {
                paperW = 0;
                paperH = 0;
            }
            else {
                return { exitCode: 99, stdout: "", stderr: "Invalid paper size\n" };
            }
        }
        else if (arg === "-paperw") {
            customPaperW = true;
            paperW = Math.max(1, Number.parseInt(argv[++i] ?? "0", 10) || 0);
        }
        else if (arg === "-paperh") {
            customPaperH = true;
            paperH = Math.max(1, Number.parseInt(argv[++i] ?? "0", 10) || 0);
        }
        else if (arg === "-origpagesizes") {
            origPageSizes = true;
        }
        else if (arg === "-duplex") {
            duplex = true;
        }
        else if (arg === "-level2") {
            level2 = true;
        }
        else if (arg === "-level3") {
            level3 = true;
        }
        else if (arg === "-nocrop") noCrop = true;
        else if (arg === "-expand") expand = true;
        else if (arg === "-noshrink") noShrink = true;
        else if (arg === "-nocenter") noCenter = true;
        else if (VALUE_FLAGS.has(arg)) {
            const val = argv[++i] ?? "";
            forwardedArgs.push(arg, val);
            if (arg === "-f")
                firstPage = Math.max(1, Number.parseInt(val, 10) || 1);
            else if (arg === "-l")
                lastPage = Math.max(0, Number.parseInt(val, 10) || 0);
            else if (arg === "-x") {
                cropX = Math.max(0, Number.parseInt(val, 10) || 0);
                hasCrop = true;
            }
            else if (arg === "-y") {
                cropY = Math.max(0, Number.parseInt(val, 10) || 0);
                hasCrop = true;
            }
            else if (arg === "-W") {
                cropW = Math.max(0, Number.parseInt(val, 10) || 0);
                hasCrop = true;
            }
            else if (arg === "-H") {
                cropH = Math.max(0, Number.parseInt(val, 10) || 0);
                hasCrop = true;
            }
            else if (arg === "-sz") {
                const sz = Math.max(0, Number.parseInt(val, 10) || 0);
                cropW = sz;
                cropH = sz;
                hasCrop = true;
            }
            else if (arg === "-jpegopt") {
                jpegOptions = val;
            }
            else if (arg === "-upw" || arg === "-opw") {
                password = val;
            }
        }
        else if (arg === "-o" || arg === "-e" || arg === "-singlefile" ||
            arg === "-cropbox" || arg === "-transp" || arg === "-forcenum" ||
            arg === "-hide-annotations" || arg === "-overprint" || arg === "-progress" ||
            arg === "-scale-dimension-before-rotation" || arg === "-ppm" || arg === "-jpegcmyk") {
            if (arg === "-o")
                oddOnly = true;
            if (arg === "-e")
                evenOnly = true;
            forwardedArgs.push(arg);
        }
        else if (arg.startsWith("-") && arg !== "-") {
            return { exitCode: 99, stdout: "", stderr: `Unknown option '${arg}'\n` };
        }
        else {
            positionals.push(arg);
        }
    }
    if (icc !== undefined && format !== "png") return { exitCode: 99, stdout: "", stderr: "Error: -icc may only be used with PNG output.\n" };
    if (jpegOptions) {
        if (format !== "jpg") return { exitCode: 99, stdout: "", stderr: "Error: -jpegopt may only be used with jpeg output.\n" };
        const jpeg = yield* parseJpegOptionsSteps(jpegOptions);
        if (jpeg.jpegDiagnostics) return { exitCode: 99, stdout: "", stderr: jpeg.jpegDiagnostics };
    }
    if (outputFormats.size === 0) {
        return { exitCode: 99, stdout: "", stderr: "Error: one of the output format options (-png, -jpeg, -ps, -eps, -pdf, -print, -printdlg, -svg) must be used.\n" };
    }
    if (outputFormats.size > 1) {
        return { exitCode: 99, stdout: "", stderr: "Error: use only one of the output format options (-png, -jpeg, -ps, -eps, -pdf, -printdlg, -print, -svg).\n" };
    }
    if ((level2 || level3) && (format === "png" || format === "jpg" || format === "tif")) {
        return { exitCode: 99, stdout: "", stderr: `Error: ${level2 ? "-level2" : "-level3"} may only be used with the -ps, -eps, -pdf, or -svg output options.\n` };
    }
    if (level2 && level3) {
        return { exitCode: 99, stdout: "", stderr: "Error: use only one of the 'level' options.\n" };
    }
    if (format === "eps" && (origPageSizes || namedPaper || customPaperW || customPaperH)) {
        return { exitCode: 99, stdout: "", stderr: "Error: page size options may not be used with eps output.\n" };
    }
    if (origPageSizes && namedPaper) {
        return { exitCode: 99, stdout: "", stderr: "Error: -origpagesizes and -paper may not be used together.\n" };
    }
    if (customPaperW !== customPaperH) {
        return { exitCode: 99, stdout: "", stderr: "Error: both -paperw and -paperh must be specified.\n" };
    }
    const inputPath = positionals[0] ?? (hasStdin ? "-" : undefined);
    if (!inputPath || positionals.length > 2) {
        return { exitCode: 99, stdout: "", stderr: "Usage: pdftocairo [options] <PDF-file> [<output-file>]\n" };
    }
    // Cairo vector SVG uses the visible page, unlike its raster output default.
    if (format === "svg") forwardedArgs.push("-cropbox");
    return { antialias, format, grayMode, monoMode, quiet, firstPage, lastPage, oddOnly, evenOnly, cropX, cropY, cropW, cropH, hasCrop, paperW, paperH, origPageSizes, noCrop, expand, noShrink, noCenter, duplex, postscriptLevel: level2 ? 2 : 3, password, forwardedArgs, positionals, inputPath };
}
