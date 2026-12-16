import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdfimagesCommand, runPdfimagesCli, runPdfimagesCliSync } from "./index.js";

// Poppler 24.08.0: utils/pdfimages.cc argDesc/main, utils/parseargs.cc
// printUsage, and poppler/poppler-config.h.cmake (PNG and TIFF enabled).
// https://poppler.freedesktop.org/poppler-24.08.0.tar.xz
const version = `pdfimages version 24.08.0
Copyright 2005-2024 The Poppler Developers - http://poppler.freedesktop.org
Copyright 1996-2011, 2022 Glyph & Cog, LLC
`;
const help = version + `Usage: pdfimages [options] <PDF-file> <image-root>
  -f <int>                 : first page to convert
  -l <int>                 : last page to convert
  -png                     : change the default output format to PNG
  -tiff                    : change the default output format to TIFF
  -j                       : write JPEG images as JPEG files
  -jp2                     : write JPEG2000 images as JP2 files
  -jbig2                   : write JBIG2 images as JBIG2 files
  -ccitt                   : write CCITT images as CCITT files
  -all                     : equivalent to -png -tiff -j -jp2 -jbig2 -ccitt
  -list                    : print list of images instead of saving
  -opw <string>            : owner password (for encrypted files)
  -upw <string>            : user password (for encrypted files)
  -p                       : include page numbers in output file names
  -print-filenames         : print image filenames to stdout
  -q                       : don't print any messages or errors
  -v                       : print copyright and version info
  -h                       : print usage information
  -help                    : print usage information
  --help                   : print usage information
  -?                       : print usage information
`;

it.each(["-v", "--version", "-h", "-help", "--help", "-?"])("writes %s to stderr without touching files or stdin", async flag => {
  const expected = { exitCode: 0, stdout: "", stderr: flag === "-v" || flag === "--version" ? version : help };
  const files = new Map([["keep", Uint8Array.of(42)]]);
  expect(await runPdfimagesCli([flag], files)).toEqual(expected);
  expect(runPdfimagesCliSync([flag], files)).toEqual(expected);
  expect([...files]).toEqual([["keep", Uint8Array.of(42)]]);
  const access = vi.fn(() => { throw new Error("Unexpected filesystem access"); });
  const fs = new Proxy(createMemoryFuseFileSystem(), { get: access });
  const args = createCommandArguments([flag]);
  let stdout = "", stderr = "";
  const result = await createPdfimagesCommand().execute({
    command: "pdfimages", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
    stdin: (async function* () { throw new Error("Unexpected stdin read"); yield new Uint8Array(); })(),
    signal: new AbortController().signal,
    stdout: { write: async bytes => { stdout += new TextDecoder().decode(bytes); } },
    stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
  });
  expect({ ...result, stdout, stderr }).toEqual(expected);
  expect(access).not.toHaveBeenCalled();
});
