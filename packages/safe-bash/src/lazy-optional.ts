import { createGhCommands, ghMetadata } from "./lazy-gh.js";
import { validatePandocOptions } from "safe-bash-command-pandoc/options";
import { mediaWasmLimits } from "safe-bash-media-wasm";
import { createSoxCommand } from "./commands/sox/index.js";
import { createSoxiCommand } from "./commands/soxi/index.js";
import {
  createLazyCommandLoader,
  createLazyCommands,
  lazyCommandPlugin
} from "./plugins/lazy-command.js";
import { CommandRegistry, type CommandDefinition } from "./contracts/command.js";
import type { VirtualShellPlugin } from "./contracts/plugin.js";

// Static metadata keeps registration and discovery independent of engine evaluation.

type openScadModule = typeof import("./commands/openscad/index.js");
const loadOpenScad = /* @__PURE__ */ createLazyCommandLoader(() => import("./commands/openscad/index.js"));
const openScadMetadata = [{
  name: "openscad", description: "Build SCAD models, render PNG images and export offline HTML viewers"
}] as const;
export const createOpenScadCommands: openScadModule["createOpenScadCommands"] = (options = {}) => {
  const captured = {
    ...options,
    ...(options.limits === undefined ? {} : { limits: { ...options.limits } }),
    ...(options.defines === undefined ? {} : { defines: structuredClone(options.defines) }),
    ...(options.libraryPaths === undefined ? {} : { libraryPaths: [...options.libraryPaths] })
  };
  return createLazyCommands(openScadMetadata, async () => {
    const module = await loadOpenScad();
    return () => module.createOpenScadCommands(captured);
  }, captured);
};
export const createOpenScadCommand: openScadModule["createOpenScadCommand"] = options => createOpenScadCommands(options)[0]!;
export const openScadCommands: openScadModule["openScadCommands"] = (options = {}) =>
  lazyCommandPlugin("openscad-commands", createOpenScadCommands(options), options.replace ?? false);
export type { OpenScadCommandsOptions, OpenScadLimits } from "./commands/openscad/index.js";

type vegaModule = typeof import("./commands/vega/index.js");
const loadVega = /* @__PURE__ */ createLazyCommandLoader(() => import("./commands/vega/index.js"));
const vegaMetadata = ["vega", "vg2svg", "vg2png", "vg2pdf"].map(name => ({
  name, description: "Render Vega charts as SVG, PNG, PDF or offline HTML"
}));
export const createVegaCommands: vegaModule["createVegaCommands"] = (options = {}) => {
  const captured = { ...options, ...(options.limits === undefined ? {} : { limits: { ...options.limits } }) };
  return createLazyCommands(vegaMetadata, async () => {
    const module = await loadVega();
    return () => module.createVegaCommands(captured);
  }, captured);
};
export const createVegaCommand: vegaModule["createVegaCommand"] = options => createVegaCommands(options)[0]!;
export const vegaCommands: vegaModule["vegaCommands"] = (options = {}) =>
  lazyCommandPlugin("vega-commands", createVegaCommands(options), options.replace ?? false);
export type { VegaCommandsOptions, VegaLimits } from "./commands/vega/index.js";

type exiftoolModule = typeof import("./commands/exiftool/index.js");
const loadExiftool = /* @__PURE__ */ createLazyCommandLoader(() => import("./commands/exiftool/index.js"));
export const createExiftoolCommands: exiftoolModule["createExiftoolCommands"] = (options = {}) => {
  const captured = { ...options, ...(options.limits === undefined ? {} : { limits: { ...options.limits } }) };
  return createLazyCommands([{
    name: "exiftool", description: "Inspect and edit admitted PNG, JPEG and PDF metadata through virtual files"
  }], async () => {
    const module = await loadExiftool();
    return () => module.createExiftoolCommands(captured);
  }, captured);
};
export const createExiftoolCommand: exiftoolModule["createExiftoolCommand"] = options => createExiftoolCommands(options)[0]!;
export const exiftoolCommands: exiftoolModule["exiftoolCommands"] = (options = {}) =>
  lazyCommandPlugin("exiftool", createExiftoolCommands(options), options.replace ?? false);
export type { ExiftoolCommandOptions, ExiftoolCommandsOptions } from "./commands/exiftool/index.js";

type ffmpegModule = typeof import("./commands/ffmpeg/index.js");
const loadffmpeg = /* @__PURE__ */ createLazyCommandLoader(() => import("./commands/ffmpeg/index.js"));
const ffmpegMetadata = [
  {
    name: "ffmpeg",
    description: "Process media with upstream FFmpeg WebAssembly"
  },
  {
    name: "ffprobe",
    description: "Inspect media with upstream FFprobe WebAssembly"
  }
] as const;
export const createFfmpegCommand: ffmpegModule["createFfmpegCommand"] = (...args) => {
  const metadata = ffmpegMetadata.find((item) => item.name === "ffmpeg");
  if (!metadata) throw new TypeError("Unknown ffmpeg command");
  return createLazyCommands([metadata], async () => {
    const module = await loadffmpeg();
    return () => [module.createFfmpegCommand(...args)];
  }, args[0])[0]!;
};
export const createFfprobeCommand: ffmpegModule["createFfprobeCommand"] = (...args) => {
  const metadata = ffmpegMetadata.find((item) => item.name === "ffprobe");
  if (!metadata) throw new TypeError("Unknown ffmpeg command");
  return createLazyCommands([metadata], async () => {
    const module = await loadffmpeg();
    return () => [module.createFfprobeCommand(...args)];
  }, args[0])[0]!;
};
export const createFfmpegCommands: ffmpegModule["createFfmpegCommands"] = (...args) => {
  const definitions = createLazyCommands(ffmpegMetadata, async () => {
    const module = await loadffmpeg();
    return () => module.createFfmpegCommands(...args);
  }, args[0]);
  return Object.freeze(
    Object.assign([definitions[0]!, definitions[1]!] as const, {
      ffmpeg: definitions[0]!,
      ffprobe: definitions[1]!
    })
  );
};
export const ffmpegCommands: ffmpegModule["ffmpegCommands"] = (options = {}) =>
  lazyCommandPlugin("ffmpeg-commands", createFfmpegCommands(options), options.replace ?? false);
export type { FfmpegCommandsOptions } from "./commands/ffmpeg/index.js";
export type { FfmpegCommandPair } from "./commands/ffmpeg/index.js";

type ffprobeModule = typeof import("./commands/ffprobe/index.js");
const loadffprobe = /* @__PURE__ */ createLazyCommandLoader(() => import("./commands/ffprobe/index.js"));
export const createFfprobeCommands: ffprobeModule["createFfprobeCommands"] = (options = {}) => {
  mediaWasmLimits(options.limits);
  return createLazyCommands([ffmpegMetadata[1]], async () => {
    const module = await loadffprobe();
    return () => module.createFfprobeCommands(options);
  }, options);
};
export const ffprobeCommands: ffprobeModule["ffprobeCommands"] = (options = {}) =>
  lazyCommandPlugin("ffprobe-commands", createFfprobeCommands(options), options.replace ?? false);
export type { FfprobeCommandsOptions, FfprobeLimits } from "./commands/ffprobe/index.js";

type audioModule = typeof import("./commands/audio/index.js");
export const createAudioCommands: audioModule["createAudioCommands"] = (options = {}) => [
  ...createFfprobeCommands(options.ffprobe),
  createSoxCommand(options.sox),
  createSoxiCommand(options.sox)
];
export const createAudioCommand: audioModule["createAudioCommand"] = (options = {}, name = "sox") => {
  const command = createAudioCommands(options).find(entry => entry.name === name);
  if (!command) throw new TypeError(`Audio command not configured: ${name}`);
  return command;
};
export const audioCommands: audioModule["audioCommands"] = (options = {}) =>
  lazyCommandPlugin("audio-commands", createAudioCommands(options), options.replace ?? false);
export type { AudioCommandsOptions } from "./commands/audio/index.js";

type gitModule = typeof import("./commands/git/index.js");
const loadgit = /* @__PURE__ */ createLazyCommandLoader(() => import("./commands/git/index.js"));
const gitMetadata = [
  {
    name: "git",
    description: "Git repositories in the virtual filesystem"
  }
] as const;
export const gitCommands: gitModule["gitCommands"] = (options = {}) =>
  lazyCommandPlugin("git-commands", createGitCommands(options), options.replace ?? false);
export const createGitCommands: gitModule["createGitCommands"] = (...args) => {
  const definitions = createLazyCommands(gitMetadata, async () => {
    const module = await loadgit();
    return () => module.createGitCommands(...args);
  }, args[0]);
  return definitions;
};
export const createGitCommand: gitModule["createGitCommand"] = (...args) => {
  const metadata = gitMetadata.find((item) => item.name === "git");
  if (!metadata) throw new TypeError("Unknown git command");
  return createLazyCommands([metadata], async () => {
    const module = await loadgit();
    return () => [module.createGitCommand(...args)];
  }, args[0])[0]!;
};
export type { GitCommandsOptions } from "./commands/git/index.js";

type sofficeModule = typeof import("./commands/soffice/index.js");
const loadsoffice = /* @__PURE__ */ createLazyCommandLoader(() => import("safe-bash-command-soffice/command"));
const sofficeMetadata = [
  {
    name: "soffice",
    description:
      "Headless document/spreadsheet/presentation to PDF and CSV converter via @poe-code/pdf-ast"
  },
  {
    name: "libreoffice",
    description:
      "Headless LibreOffice document/spreadsheet/presentation to PDF converter via @poe-code/pdf-ast"
  }
] as const;
export const createSofficeCommand: sofficeModule["createSofficeCommand"] = (...args) => {
  const metadata = sofficeMetadata.find((item) => item.name === "soffice");
  if (!metadata) throw new TypeError("Unknown soffice command");
  return createLazyCommands([metadata], async () => {
    const module = await loadsoffice();
    return () => [module.createSofficeCommand(...args)];
  }, args[0])[0]!;
};
export const sofficeCommands: sofficeModule["sofficeCommands"] = (options = {}) =>
  lazyCommandPlugin("soffice", createSofficeCommands(options), options.replace ?? false);
export type { SofficeCommandOptions } from "./commands/soffice/index.js";
export const createSofficeCommands: sofficeModule["createSofficeCommands"] = (...args) => {
  const definitions = createLazyCommands(sofficeMetadata, async () => {
    const module = await loadsoffice();
    return () => module.createSofficeCommands(...args);
  }, args[0]);
  return definitions;
};
export type { SofficeCommandsOptions } from "./commands/soffice/index.js";

type pandocModule = typeof import("safe-bash-command-pandoc");
const loadpandoc = /* @__PURE__ */ createLazyCommandLoader(() => import("safe-bash-command-pandoc"));
const pandocMetadata = [
  {
    name: "pandoc",
    description: "Convert documents with the original bounded TypeScript SDK"
  }
] as const;
export const pandocCommands: pandocModule["pandocCommands"] = (options = {}) => {
  let hasCommand: ((name: string) => boolean) | undefined;
  const command = createPandocCommand(options, (name) => hasCommand?.(name) ?? false);
  return {
    name: "pandoc",
    setup(host) {
      hasCommand = (name) => host.commands.has(name);
      host.commands.register(command, { replace: options.replace ?? false });
    }
  };
};
export const createPandocCommands: pandocModule["createPandocCommands"] = (...args) => {
  validatePandocOptions(args[0] === undefined ? {} : args[0]);
  const definitions = createLazyCommands(pandocMetadata, async () => {
    const module = await loadpandoc();
    return () => module.createPandocCommands(...args);
  }, args[0]);
  return definitions;
};
export const createPandocCommand: pandocModule["createPandocCommand"] = (...args) => {
  validatePandocOptions(args[0] === undefined ? {} : args[0]);
  const metadata = pandocMetadata.find((item) => item.name === "pandoc");
  if (!metadata) throw new TypeError("Unknown pandoc command");
  return createLazyCommands([metadata], async () => {
    const module = await loadpandoc();
    return () => [module.createPandocCommand(...args)];
  }, args[0])[0]!;
};
export type { PandocCommandsOptions } from "safe-bash-command-pandoc";
export type { PandocLimits } from "safe-bash-command-pandoc";

type ssconvertModule = typeof import("./commands/ssconvert/index.js");
const loadssconvert = /* @__PURE__ */ createLazyCommandLoader(() => import("safe-bash-command-ssconvert"));
const loadSelectedSsconvert = /* @__PURE__ */ createLazyCommandLoader(
  () => import("safe-bash-command-ssconvert/commands")
);
const ssconvertMetadata = [
  {
    name: "ssconvert",
    description: "Explicitly bound TypeScript spreadsheet conversion engine"
  }
] as const;
export const createSsconvertCommand: ssconvertModule["createSsconvertCommand"] = (...args) => {
  const metadata = ssconvertMetadata.find((item) => item.name === "ssconvert");
  if (!metadata) throw new TypeError("Unknown ssconvert command");
  return createLazyCommands([metadata], async () => {
    const module = await (args[0]?.formats === undefined
      ? loadssconvert()
      : loadSelectedSsconvert());
    return () => [module.createSsconvertCommand(...args)];
  }, args[0])[0]!;
};
export const ssconvertCommands: ssconvertModule["ssconvertCommands"] = (options = {}) =>
  lazyCommandPlugin(
    "ssconvert-commands",
    createSsconvertCommands(options),
    options.replace ?? false
  );
export type { SsconvertCommandsOptions } from "./commands/ssconvert/index.js";
export type { SsconvertLimits } from "./commands/ssconvert/index.js";
export const createSsconvertCommands: ssconvertModule["createSsconvertCommands"] = (...args) => {
  const definitions = createLazyCommands(ssconvertMetadata, async () => {
    const module = await (args[0]?.formats === undefined
      ? loadssconvert()
      : loadSelectedSsconvert());
    return () => module.createSsconvertCommands(...args);
  }, args[0]);
  return definitions;
};

type pdfinfoModule = typeof import("./commands/pdfinfo/index.js");

export const createPdfseparateCommands: pdfinfoModule["createPdfseparateCommands"] = (...args) =>
  createLazyCommands(pdfinfoMetadata.filter(item => item.name === "pdfseparate"), async () => {
    const module = await loadpdfinfo();
    return () => module.createPdfseparateCommands(...args);
  });
export const pdfseparateCommands: pdfinfoModule["pdfseparateCommands"] = (options = {}) =>
  lazyCommandPlugin("pdfseparate", createPdfseparateCommands(options), options.replace ?? false);

export const createPdfuniteCommands: pdfinfoModule["createPdfuniteCommands"] = (...args) =>
  createLazyCommands(pdfinfoMetadata.filter(item => item.name === "pdfunite"), async () => {
    const module = await loadpdfinfo();
    return () => module.createPdfuniteCommands(...args);
  });
export const pdfuniteCommands: pdfinfoModule["pdfuniteCommands"] = (options = {}) =>
  lazyCommandPlugin("pdfunite", createPdfuniteCommands(options), options.replace ?? false);
const loadpdfinfo = /* @__PURE__ */ createLazyCommandLoader(() => import("./commands/pdfinfo/index.js"));
const pdfinfoMetadata = [
  {
    name: "pdfinfo",
    description: "Process PDF files with upstream Poppler WebAssembly"
  },
  {
    name: "pdfunite",
    description: "Process PDF files with upstream Poppler WebAssembly"
  },
  {
    name: "pdfseparate",
    description: "Process PDF files with upstream Poppler WebAssembly"
  },
  {
    name: "pdffonts",
    description: "Process PDF files with upstream Poppler WebAssembly"
  },
  {
    name: "pdfdetach",
    description:
      "Process PDF files with upstream Poppler WebAssembly"
  }
] as const;
export const createPdfinfoCommand: pdfinfoModule["createPdfinfoCommand"] = (...args) => {
  const metadata = pdfinfoMetadata.find((item) => item.name === "pdfinfo");
  if (!metadata) throw new TypeError("Unknown pdfinfo command");
  return createLazyCommands([metadata], async () => {
    const module = await loadpdfinfo();
    return () => [module.createPdfinfoCommand(...args)];
  }, args[0])[0]!;
};
export const pdfinfoCommands: pdfinfoModule["pdfinfoCommands"] = (options = {}) =>
  lazyCommandPlugin("pdfinfo", createPdfinfoCommands(options), options.replace ?? false);
export type { PdfinfoCommandOptions } from "./commands/pdfinfo/index.js";
export const createPdfinfoCommands: pdfinfoModule["createPdfinfoCommands"] = (...args) => {
  const definitions = createLazyCommands(pdfinfoMetadata, async () => {
    const module = await loadpdfinfo();
    return () => module.createPdfinfoCommands(...args);
  }, args[0]);
  return definitions;
};
export type { PdfinfoCommandsOptions } from "./commands/pdfinfo/index.js";

type pdftotextModule = typeof import("./commands/pdftotext/index.js");
const loadpdftotext = /* @__PURE__ */ createLazyCommandLoader(() => import("./commands/pdftotext/index.js"));
const pdftotextMetadata = [
  {
    name: "pdftotext",
    description: "Process PDF files with upstream Poppler WebAssembly"
  },
  {
    name: "pdftohtml",
    description: "Process PDF files with upstream Poppler WebAssembly"
  }
] as const;
export const createPdftotextCommand: pdftotextModule["createPdftotextCommand"] = (...args) => {
  const metadata = pdftotextMetadata.find((item) => item.name === "pdftotext");
  if (!metadata) throw new TypeError("Unknown pdftotext command");
  return createLazyCommands([metadata], async () => {
    const module = await loadpdftotext();
    return () => [module.createPdftotextCommand(...args)];
  }, args[0])[0]!;
};
export const pdftotextCommands: pdftotextModule["pdftotextCommands"] = (options = {}) =>
  lazyCommandPlugin(
    "pdftotext",
    createPdftotextCommands(options),
    options.replace ?? false
  );
export type { PdftotextCommandOptions } from "./commands/pdftotext/index.js";
export const createPdftotextCommands: pdftotextModule["createPdftotextCommands"] = (...args) => {
  const definitions = createLazyCommands(pdftotextMetadata, async () => {
    const module = await loadpdftotext();
    return () => module.createPdftotextCommands(...args);
  }, args[0]);
  return definitions;
};
export type { PdftotextCommandsOptions } from "./commands/pdftotext/index.js";

type pdfimagesModule = typeof import("./commands/pdfimages/index.js");
const loadpdfimages = /* @__PURE__ */ createLazyCommandLoader(() => import("./commands/pdfimages/index.js"));
const pdfimagesMetadata = [
  {
    name: "pdfimages",
    description: "Process PDF files with upstream Poppler WebAssembly"
  }
] as const;
export const createPdfimagesCommand: pdfimagesModule["createPdfimagesCommand"] = (...args) => {
  const metadata = pdfimagesMetadata.find((item) => item.name === "pdfimages");
  if (!metadata) throw new TypeError("Unknown pdfimages command");
  return createLazyCommands([metadata], async () => {
    const module = await loadpdfimages();
    return () => [module.createPdfimagesCommand(...args)];
  }, args[0])[0]!;
};
export const pdfimagesCommands: pdfimagesModule["pdfimagesCommands"] = (options = {}) =>
  lazyCommandPlugin(
    "pdfimages",
    createPdfimagesCommands(options),
    options.replace ?? false
  );
export type { PdfimagesCommandOptions } from "./commands/pdfimages/index.js";
export const createPdfimagesCommands: pdfimagesModule["createPdfimagesCommands"] = (...args) => {
  const definitions = createLazyCommands(pdfimagesMetadata, async () => {
    const module = await loadpdfimages();
    return () => module.createPdfimagesCommands(...args);
  }, args[0]);
  return definitions;
};
export type { PdfimagesCommandsOptions } from "./commands/pdfimages/index.js";

type pdftoppmModule = typeof import("./commands/pdftoppm/index.js");
const loadpdftoppm = /* @__PURE__ */ createLazyCommandLoader(() => import("./commands/pdftoppm/index.js"));
const pdftoppmMetadata = [
  {
    name: "pdftoppm",
    description: "Process PDF files with upstream Poppler WebAssembly"
  },
  {
    name: "pdftocairo",
    description: "Process PDF files with upstream Poppler WebAssembly"
  }
] as const;
export const createPdftoppmCommand: pdftoppmModule["createPdftoppmCommand"] = (...args) => {
  const metadata = pdftoppmMetadata.find((item) => item.name === "pdftoppm");
  if (!metadata) throw new TypeError("Unknown pdftoppm command");
  return createLazyCommands([metadata], async () => {
    const module = await loadpdftoppm();
    return () => [module.createPdftoppmCommand(...args)];
  }, args[0])[0]!;
};
export const pdftoppmCommands: pdftoppmModule["pdftoppmCommands"] = (options = {}) =>
  lazyCommandPlugin("pdftoppm", createPdftoppmCommands(options), options.replace ?? false);
export type { PdftoppmCommandOptions } from "./commands/pdftoppm/index.js";
export const createPdftoppmCommands: pdftoppmModule["createPdftoppmCommands"] = (...args) => {
  const definitions = createLazyCommands(pdftoppmMetadata, async () => {
    const module = await loadpdftoppm();
    return () => module.createPdftoppmCommands(...args);
  }, args[0]);
  return definitions;
};
export type { PdftoppmCommandsOptions } from "./commands/pdftoppm/index.js";

type pdftkModule = typeof import("./commands/pdftk/index.js");
const loadpdftk = /* @__PURE__ */ createLazyCommandLoader(() => import("./commands/pdftk/index.js"));
const pdftkMetadata = [
  {
    name: "pdftk",
    description:
      "Manipulate PDF documents, fill/flatten AcroForms, and assemble pages via @poe-code/pdf-ast"
  }
] as const;
export const createPdftkCommand: pdftkModule["createPdftkCommand"] = (...args) => {
  const metadata = pdftkMetadata.find((item) => item.name === "pdftk");
  if (!metadata) throw new TypeError("Unknown pdftk command");
  return createLazyCommands([metadata], async () => {
    const module = await loadpdftk();
    return () => [module.createPdftkCommand(...args)];
  }, args[0])[0]!;
};
export const pdftkCommands: pdftkModule["pdftkCommands"] = (options = {}) =>
  lazyCommandPlugin("pdftk", createPdftkCommands(options), options.replace ?? false);
export type { PdftkCommandOptions } from "./commands/pdftk/index.js";
export const createPdftkCommands: pdftkModule["createPdftkCommands"] = (...args) => {
  const definitions = createLazyCommands(pdftkMetadata, async () => {
    const module = await loadpdftk();
    return () => module.createPdftkCommands(...args);
  }, args[0]);
  return definitions;
};
export type { PdftkCommandsOptions } from "./commands/pdftk/index.js";

type qpdfModule = typeof import("./commands/qpdf/index.js");
const loadqpdf = /* @__PURE__ */ createLazyCommandLoader(() => import("./commands/qpdf/index.js"));
const qpdfMetadata = [
  {
    name: "qpdf",
    description:
      "Run upstream qpdf WebAssembly"
  }
] as const;
export const createQpdfCommand: qpdfModule["createQpdfCommand"] = (...args) => {
  const metadata = qpdfMetadata.find((item) => item.name === "qpdf");
  if (!metadata) throw new TypeError("Unknown qpdf command");
  return createLazyCommands([metadata], async () => {
    const module = await loadqpdf();
    return () => [module.createQpdfCommand(...args)];
  }, args[0])[0]!;
};
export const qpdfCommands: qpdfModule["qpdfCommands"] = (options = {}) =>
  lazyCommandPlugin("qpdf-commands", createQpdfCommands(options), options.replace ?? false);
export type { QpdfCommandOptions } from "./commands/qpdf/index.js";
export const createQpdfCommands: qpdfModule["createQpdfCommands"] = (...args) => {
  const definitions = createLazyCommands(qpdfMetadata, async () => {
    const module = await loadqpdf();
    return () => module.createQpdfCommands(...args);
  }, args[0]);
  return definitions;
};
export type { QpdfCommandsOptions } from "./commands/qpdf/index.js";

type qrencodeModule = typeof import("./commands/qrencode/index.js");
const loadQrencode = /* @__PURE__ */ createLazyCommandLoader(() => import("./commands/qrencode/index.js"));
const qrencodeMetadata = [{ name: "qrencode" }] as const;
export const createQrencodeCommands: qrencodeModule["createQrencodeCommands"] = (options = {}) =>
  createLazyCommands(qrencodeMetadata, async () => {
    const module = await loadQrencode();
    return () => module.createQrencodeCommands(options);
  }, options);
export const createQrencodeCommand: qrencodeModule["createQrencodeCommand"] = (options = {}) =>
  createQrencodeCommands(options)[0]!;
export const qrencodeCommands: qrencodeModule["qrencodeCommands"] = (options = {}) =>
  lazyCommandPlugin("qrencode-commands", createQrencodeCommands(options), options.replace ?? false);

type sipsModule = typeof import("./commands/sips/index.js");
const loadsips = /* @__PURE__ */ createLazyCommandLoader(() => import("./commands/sips/index.js"));
const sipsMetadata = [
  {
    name: "sips",
    description: "Scriptable image processing system powered by @poe-code/image-ast"
  }
] as const;
export const createSipsCommand: sipsModule["createSipsCommand"] = (...args) => {
  const metadata = sipsMetadata.find((item) => item.name === "sips");
  if (!metadata) throw new TypeError("Unknown sips command");
  return createLazyCommands([metadata], async () => {
    const module = await loadsips();
    return () => [module.createSipsCommand(...args)];
  }, args[0])[0]!;
};
export const sipsCommands: sipsModule["sipsCommands"] = (options = {}) =>
  lazyCommandPlugin("sips", createSipsCommands(options), options.replace ?? false);
export type { SipsCommandOptions } from "./commands/sips/index.js";
export const createSipsCommands: sipsModule["createSipsCommands"] = (...args) => {
  const definitions = createLazyCommands(sipsMetadata, async () => {
    const module = await loadsips();
    return () => module.createSipsCommands(...args);
  }, args[0]);
  return definitions;
};
export type { SipsCommandsOptions } from "./commands/sips/index.js";

type imagemagickModule = typeof import("./commands/imagemagick/index.js");
const loadimagemagick = /* @__PURE__ */ createLazyCommandLoader(() => import("./commands/imagemagick/index.js"));
const imagemagickMetadata = ["magick", "convert", "identify", "mogrify", "montage", "composite", "compare"].map(name => ({
  name, description: `Run upstream ImageMagick ${name} in WebAssembly`
}));
export const createMagickCommand: imagemagickModule["createMagickCommand"] = (...args) => {
  const metadata = imagemagickMetadata.find((item) => item.name === "magick");
  if (!metadata) throw new TypeError("Unknown imagemagick command");
  return createLazyCommands([metadata], async () => {
    const module = await loadimagemagick();
    return () => [module.createMagickCommand(...args)];
  }, args[0])[0]!;
};
export const imagemagickCommands: imagemagickModule["imagemagickCommands"] = (options = {}) =>
  lazyCommandPlugin(
    "imagemagick",
    createImagemagickCommands(options),
    options.replace ?? false
  );
export type { ImageMagickCommandOptions } from "./commands/imagemagick/index.js";
export const createImagemagickCommands: imagemagickModule["createImagemagickCommands"] = (
  ...args
) => {
  const definitions = createLazyCommands(imagemagickMetadata, async () => {
    const module = await loadimagemagick();
    return () => module.createImagemagickCommands(...args);
  }, args[0]);
  return definitions;
};
export const createImagemagickCommand: imagemagickModule["createImagemagickCommand"] = (
  ...args
) => {
  const metadata = imagemagickMetadata.find((item) => item.name === "magick");
  if (!metadata) throw new TypeError("Unknown imagemagick command");
  return createLazyCommands([metadata], async () => {
    const module = await loadimagemagick();
    return () => [module.createImagemagickCommand(...args)];
  }, args[0])[0]!;
};
export type { ImagemagickCommandsOptions } from "./commands/imagemagick/index.js";

type wkhtmltopdfModule = typeof import("./commands/wkhtmltopdf/index.js");
const loadwkhtmltopdf = /* @__PURE__ */ createLazyCommandLoader(() => import("./commands/wkhtmltopdf/index.js"));
const wkhtmltopdfMetadata = [
  {
    name: "wkhtmltopdf",
    description: "Bounded static HTML-to-PDF adapter with a built-in PDF AST renderer"
  }
] as const;
export const createWkhtmltopdfCommand: wkhtmltopdfModule["createWkhtmltopdfCommand"] = (
  ...args
) => {
  const metadata = wkhtmltopdfMetadata.find((item) => item.name === "wkhtmltopdf");
  if (!metadata) throw new TypeError("Unknown wkhtmltopdf command");
  return createLazyCommands([metadata], async () => {
    const module = await loadwkhtmltopdf();
    return () => [module.createWkhtmltopdfCommand(...args)];
  }, args[0])[0]!;
};
export const wkhtmltopdfCommands: wkhtmltopdfModule["wkhtmltopdfCommands"] = (options = {}) =>
  lazyCommandPlugin(
    "wkhtmltopdf",
    createWkhtmltopdfCommands(options),
    options.replace ?? false
  );
export type { WkhtmltopdfCommandOptions } from "./commands/wkhtmltopdf/index.js";
export const createWkhtmltopdfCommands: wkhtmltopdfModule["createWkhtmltopdfCommands"] = (
  ...args
) => {
  const definitions = createLazyCommands(wkhtmltopdfMetadata, async () => {
    const module = await loadwkhtmltopdf();
    return () => module.createWkhtmltopdfCommands(...args);
  }, args[0]);
  return definitions;
};
export type { WkhtmltopdfCommandsOptions } from "./commands/wkhtmltopdf/index.js";

type csvkitModule = typeof import("./commands/csvkit/index.js");
const loadcsvkit = /* @__PURE__ */ createLazyCommandLoader(() => import("./commands/csvkit/index.js"));
const csvkitMetadata = [
  {
    name: "csvclean",
    description: "csvkit 2.2.0 csvclean; compatibility gaps return status 78"
  },
  {
    name: "csvcut",
    description: "csvkit 2.2.0 csvcut; compatibility gaps return status 78",
    fallback: true
  },
  {
    name: "csvformat",
    description: "csvkit 2.2.0 csvformat; compatibility gaps return status 78"
  },
  {
    name: "csvgrep",
    description: "csvkit 2.2.0 csvgrep; compatibility gaps return status 78",
    fallback: true
  },
  {
    name: "csvjoin",
    description: "csvkit 2.2.0 csvjoin; compatibility gaps return status 78"
  },
  {
    name: "csvjson",
    description: "csvkit 2.2.0 csvjson; compatibility gaps return status 78"
  },
  {
    name: "csvlook",
    description: "csvkit 2.2.0 csvlook; compatibility gaps return status 78"
  },
  {
    name: "csvpy",
    description: "csvkit 2.2.0 csvpy; compatibility gaps return status 78"
  },
  {
    name: "csvsort",
    description: "csvkit 2.2.0 csvsort; compatibility gaps return status 78"
  },
  {
    name: "csvsql",
    description: "csvkit 2.2.0 csvsql; compatibility gaps return status 78"
  },
  {
    name: "csvstack",
    description: "csvkit 2.2.0 csvstack; compatibility gaps return status 78"
  },
  {
    name: "csvstat",
    description: "csvkit 2.2.0 csvstat; compatibility gaps return status 78"
  },
  {
    name: "in2csv",
    description: "csvkit 2.2.0 in2csv; compatibility gaps return status 78"
  },
  {
    name: "sql2csv",
    description: "csvkit 2.2.0 sql2csv; compatibility gaps return status 78"
  }
] as const;
export const csvkitCommands: csvkitModule["csvkitCommands"] = (options = {}) =>
  lazyCommandPlugin("csvkit-commands", createCsvkitCommands(options), options.replace ?? false);
export const createCsvkitCommands: csvkitModule["createCsvkitCommands"] = (...args) => {
  const definitions = createLazyCommands(csvkitMetadata, async () => {
    const module = await loadcsvkit();
    return () => module.createCsvkitCommands(...args);
  }, args[0]);
  return definitions;
};
export const createCsvkitCommand: csvkitModule["createCsvkitCommand"] = (...args) => {
  const metadata = csvkitMetadata.find((item) => item.name === (args[0]?.name ?? "csvclean"));
  if (!metadata) throw new TypeError("Unknown csvkit command");
  return createLazyCommands([metadata], async () => {
    const module = await loadcsvkit();
    return () => [module.createCsvkitCommand(...args)];
  }, args[0])[0]!;
};
export type { CsvkitCommandsOptions } from "./commands/csvkit/index.js";

export { createGhCommand, createGhCommands, ghCommands } from "./lazy-gh.js";
export type { GhCommandOptions, GhCommandsOptions, GhLimits } from "./lazy-gh.js";

/** Extension contract for trusted, statically bundled command code. */
export {
  createLazyCommandLoader,
  createLazyCommands,
  lazyCommandPlugin
} from "./plugins/lazy-command.js";
export type { LazyCommandMetadata, LazyCommandFactory } from "./plugins/lazy-command.js";

export interface OptionalCommandConfiguration {
  readonly openscad?: Parameters<openScadModule["createOpenScadCommands"]>[0];
  readonly vega?: Parameters<vegaModule["createVegaCommands"]>[0];
  readonly gh?: Parameters<typeof createGhCommands>[0];
  readonly ffmpeg?: Parameters<ffmpegModule["createFfmpegCommands"]>[0];
  readonly git?: Parameters<gitModule["createGitCommands"]>[0];
  readonly soffice?: Parameters<sofficeModule["createSofficeCommands"]>[0];
  readonly pandoc?: Parameters<pandocModule["createPandocCommands"]>[0];
  readonly ssconvert?: Parameters<ssconvertModule["createSsconvertCommands"]>[0];
  readonly pdfinfo?: Parameters<pdfinfoModule["createPdfinfoCommands"]>[0];
  readonly pdftotext?: Parameters<pdftotextModule["createPdftotextCommands"]>[0];
  readonly pdfimages?: Parameters<pdfimagesModule["createPdfimagesCommands"]>[0];
  readonly pdftoppm?: Parameters<pdftoppmModule["createPdftoppmCommands"]>[0];
  readonly pdftk?: Parameters<pdftkModule["createPdftkCommands"]>[0];
  readonly qpdf?: Parameters<qpdfModule["createQpdfCommands"]>[0];
  readonly qrencode?: Parameters<qrencodeModule["createQrencodeCommands"]>[0];
  readonly sips?: Parameters<sipsModule["createSipsCommands"]>[0];
  readonly imagemagick?: Parameters<imagemagickModule["createImagemagickCommands"]>[0];
  readonly wkhtmltopdf?: Parameters<wkhtmltopdfModule["createWkhtmltopdfCommands"]>[0];
  readonly csvkit?: Parameters<csvkitModule["createCsvkitCommands"]>[0];
}

export interface OptionalCommandsOptions {
  readonly profile?: "full";
  readonly families?: readonly OptionalCommandFamily[];
  readonly commands?: readonly string[];
  readonly configuration?: OptionalCommandConfiguration;
  readonly replace?: boolean;
}

const optionalFamilies = {
  openscad: {
    metadata: openScadMetadata,
    create: (options: OptionalCommandConfiguration) => createOpenScadCommands(options.openscad)
  },
  vega: {
    metadata: vegaMetadata,
    create: (options: OptionalCommandConfiguration) => createVegaCommands(options.vega)
  },
  ffmpeg: {
    metadata: ffmpegMetadata,
    create: (options: OptionalCommandConfiguration) => createFfmpegCommands(options.ffmpeg)
  },
  git: {
    metadata: gitMetadata,
    create: (options: OptionalCommandConfiguration) => createGitCommands(options.git)
  },
  soffice: {
    metadata: sofficeMetadata,
    create: (options: OptionalCommandConfiguration) => createSofficeCommands(options.soffice)
  },
  pandoc: {
    metadata: pandocMetadata,
    create: (options: OptionalCommandConfiguration) => createPandocCommands(options.pandoc)
  },
  ssconvert: {
    metadata: ssconvertMetadata,
    create: (options: OptionalCommandConfiguration) => createSsconvertCommands(options.ssconvert)
  },
  pdfinfo: {
    metadata: pdfinfoMetadata,
    create: (options: OptionalCommandConfiguration) => createPdfinfoCommands(options.pdfinfo)
  },
  pdftotext: {
    metadata: pdftotextMetadata,
    create: (options: OptionalCommandConfiguration) => createPdftotextCommands(options.pdftotext)
  },
  pdfimages: {
    metadata: pdfimagesMetadata,
    create: (options: OptionalCommandConfiguration) => createPdfimagesCommands(options.pdfimages)
  },
  pdftoppm: {
    metadata: pdftoppmMetadata,
    create: (options: OptionalCommandConfiguration) => createPdftoppmCommands(options.pdftoppm)
  },
  pdftk: {
    metadata: pdftkMetadata,
    create: (options: OptionalCommandConfiguration) => createPdftkCommands(options.pdftk)
  },
  qpdf: {
    metadata: qpdfMetadata,
    create: (options: OptionalCommandConfiguration) => createQpdfCommands(options.qpdf)
  },
  qrencode: {
    metadata: qrencodeMetadata,
    create: (options: OptionalCommandConfiguration) => createQrencodeCommands(options.qrencode)
  },
  sips: {
    metadata: sipsMetadata,
    create: (options: OptionalCommandConfiguration) => createSipsCommands(options.sips)
  },
  imagemagick: {
    metadata: imagemagickMetadata,
    create: (options: OptionalCommandConfiguration) =>
      createImagemagickCommands(options.imagemagick)
  },
  wkhtmltopdf: {
    metadata: wkhtmltopdfMetadata,
    create: (options: OptionalCommandConfiguration) =>
      createWkhtmltopdfCommands(options.wkhtmltopdf)
  },
  csvkit: {
    metadata: csvkitMetadata,
    create: (options: OptionalCommandConfiguration) => createCsvkitCommands(options.csvkit)
  },
  gh: {
    metadata: ghMetadata,
    create: (options: OptionalCommandConfiguration) => createGhCommands(options.gh)
  }
} as const;
export type OptionalCommandFamily = keyof typeof optionalFamilies;

export const optionalCommandCatalog = Object.freeze(
  Object.entries(optionalFamilies).flatMap(([family, entry]) =>
    entry.metadata.map((metadata) =>
      Object.freeze({ family: family as OptionalCommandFamily, ...metadata })
    )
  )
);

export function createOptionalCommands(
  options: OptionalCommandsOptions = {}
): readonly CommandDefinition[] {
  const names = new Set(options.commands ?? []);
  for (const name of names)
    if (!optionalCommandCatalog.some((metadata) => metadata.name === name)) {
      throw new TypeError(`Unknown optional command: ${name}`);
    }
  const families = new Set(options.families ?? []);
  for (const family of families)
    if (!Object.hasOwn(optionalFamilies, family)) {
      throw new TypeError(`Unknown optional command family: ${family}`);
    }
  const definitions: CommandDefinition[] = [];
  for (const [family, entry] of Object.entries(optionalFamilies)) {
    const fullFamily = options.profile === "full" || families.has(family as OptionalCommandFamily);
    if (!fullFamily && !entry.metadata.some((metadata) => names.has(metadata.name))) continue;
    definitions.push(
      ...entry
        .create(options.configuration ?? {})
        .filter((command) => fullFamily || names.has(command.name))
        .map((command) => options.profile === "full" ? Object.freeze({ ...command, fallback: true }) : command)
    );
  }
  return new CommandRegistry(definitions).list();
}

export function optionalCommands(options: OptionalCommandsOptions = {}): VirtualShellPlugin {
  return lazyCommandPlugin(
    "optional-commands",
    createOptionalCommands(options),
    options.profile === "full" ? false : (options.replace ?? false)
  );
}

export const createConvertCommand: imagemagickModule["createConvertCommand"] = (...args) => {
  const metadata = imagemagickMetadata.find(item => item.name === "convert");
  if (!metadata) throw new TypeError("Unknown convert command");
  return createLazyCommands([metadata], async () => {
    const module = await loadimagemagick();
    return () => [module.createConvertCommand(...args)];
  }, args[0])[0]!;
};

export const createMogrifyCommand: imagemagickModule["createMogrifyCommand"] = (...args) => {
  const metadata = imagemagickMetadata.find(item => item.name === "mogrify");
  if (!metadata) throw new TypeError("Unknown mogrify command");
  return createLazyCommands([metadata], async () => {
    const module = await loadimagemagick();
    return () => [module.createMogrifyCommand(...args)];
  }, args[0])[0]!;
};

export const createCompositeCommand: imagemagickModule["createCompositeCommand"] = (...args) => {
  const metadata = imagemagickMetadata.find(item => item.name === "composite");
  if (!metadata) throw new TypeError("Unknown composite command");
  return createLazyCommands([metadata], async () => {
    const module = await loadimagemagick();
    return () => [module.createCompositeCommand(...args)];
  }, args[0])[0]!;
};

export const createMontageCommand: imagemagickModule["createMontageCommand"] = (...args) => {
  const metadata = imagemagickMetadata.find(item => item.name === "montage");
  if (!metadata) throw new TypeError("Unknown montage command");
  return createLazyCommands([metadata], async () => {
    const module = await loadimagemagick();
    return () => [module.createMontageCommand(...args)];
  }, args[0])[0]!;
};

export const createIdentifyCommand: imagemagickModule["createIdentifyCommand"] = (...args) => {
  const metadata = imagemagickMetadata.find(item => item.name === "identify");
  if (!metadata) throw new TypeError("Unknown identify command");
  return createLazyCommands([metadata], async () => {
    const module = await loadimagemagick();
    return () => [module.createIdentifyCommand(...args)];
  }, args[0])[0]!;
};

export const createCompareCommand: imagemagickModule["createCompareCommand"] = (...args) => {
  const metadata = imagemagickMetadata.find(item => item.name === "compare");
  if (!metadata) throw new TypeError("Unknown compare command");
  return createLazyCommands([metadata], async () => {
    const module = await loadimagemagick();
    return () => [module.createCompareCommand(...args)];
  }, args[0])[0]!;
};

export const createPdfuniteCommand: pdfinfoModule["createPdfuniteCommand"] = (...args) => {
  const metadata = pdfinfoMetadata.find(item => item.name === "pdfunite");
  if (!metadata) throw new TypeError("Unknown pdfunite command");
  return createLazyCommands([metadata], async () => {
    const module = await loadpdfinfo();
    return () => [module.createPdfuniteCommand(...args)];
  }, args[0])[0]!;
};

export const createPdfseparateCommand: pdfinfoModule["createPdfseparateCommand"] = (...args) => {
  const metadata = pdfinfoMetadata.find(item => item.name === "pdfseparate");
  if (!metadata) throw new TypeError("Unknown pdfseparate command");
  return createLazyCommands([metadata], async () => {
    const module = await loadpdfinfo();
    return () => [module.createPdfseparateCommand(...args)];
  }, args[0])[0]!;
};

export const createPdffontsCommand: pdfinfoModule["createPdffontsCommand"] = (...args) => {
  const metadata = pdfinfoMetadata.find(item => item.name === "pdffonts");
  if (!metadata) throw new TypeError("Unknown pdffonts command");
  return createLazyCommands([metadata], async () => {
    const module = await loadpdfinfo();
    return () => [module.createPdffontsCommand(...args)];
  }, args[0])[0]!;
};

export const createPdfdetachCommand: pdfinfoModule["createPdfdetachCommand"] = (...args) => {
  const metadata = pdfinfoMetadata.find(item => item.name === "pdfdetach");
  if (!metadata) throw new TypeError("Unknown pdfdetach command");
  return createLazyCommands([metadata], async () => {
    const module = await loadpdfinfo();
    return () => [module.createPdfdetachCommand(...args)];
  }, args[0])[0]!;
};

export const createPdftocairoCommand: pdfinfoModule["createPdftocairoCommand"] = (...args) => {
  const metadata = pdftoppmMetadata.find(item => item.name === "pdftocairo");
  if (!metadata) throw new TypeError("Unknown pdftocairo command");
  return createLazyCommands([metadata], async () => {
    const module = await loadpdfinfo();
    return () => [module.createPdftocairoCommand(...args)];
  }, args[0])[0]!;
};

export const createLibreofficeCommand: sofficeModule["createLibreofficeCommand"] = (...args) => {
  const metadata = sofficeMetadata.find(item => item.name === "libreoffice");
  if (!metadata) throw new TypeError("Unknown libreoffice command");
  return createLazyCommands([metadata], async () => {
    const module = await loadsoffice();
    return () => [module.createLibreofficeCommand(...args)];
  }, args[0])[0]!;
};

export const createFormatInspectionCommand: pandocModule["createFormatInspectionCommand"] = (...args) => ({
  name: "pandoc",
  description: "List available document formats and dialect extensions",
  async execute(context) {
    context.signal.throwIfAborted();
    const module = await loadpandoc();
    context.signal.throwIfAborted();
    return module.createFormatInspectionCommand(...args).execute(context);
  }
});
