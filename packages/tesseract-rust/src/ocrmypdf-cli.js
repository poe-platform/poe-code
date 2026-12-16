#!/usr/bin/env node
import { writeFile } from 'node:fs/promises';
import { recognizePdf, parseOcrmypdf } from './index.js';
import { read, readModels } from './cli-io.js';
import { resolve } from 'node:path';

let missingFileExitCode = 2;
try {
  const request = parseOcrmypdf(process.argv.slice(2));
  if (typeof request === 'string') process.stdout.write(request);
  else {
    if (request.sidecar && [request.input, request.output].some(path => path && path !== "-" && resolve(path) === resolve(request.sidecar))) throw Object.assign(new Error('Sidecar must differ from input and PDF output'), { exitCode: 1 });
    const controller = new AbortController();
    const abort = () => controller.abort(Object.assign(new Error('OCR interrupted'), { exitCode: 130 }));
    process.once('SIGINT', abort);
    try {
      const image = await read(request.input, 64 << 20, controller.signal);
      missingFileExitCode = 3;
      const models = await readModels(request, controller.signal);
      const config = [];
      let remaining = 65536;
      missingFileExitCode = 9;
      for (const path of request.configFiles) {
        const bytes = await read(path, remaining, controller.signal);
        remaining -= bytes.length;
        try { config.push(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
        catch (error) { throw Object.assign(error, { exitCode: 9 }); }
      }
      const result = await recognizePdf(image, { language: request.language, psm: request.psm, oem: request.oem, config, ...models, skipText: request.skipText, oversample: request.oversample, imageDpi: request.imageDpi, forceOcr: request.forceOcr, deskew: request.deskew, redoOcr: request.redoOcr, pages: request.pages, rotatePages: request.rotatePages, rotatePagesThreshold: request.rotatePagesThreshold, clean: request.clean, cleanFinal: request.cleanFinal, removeBackground: request.removeBackground, optimize: request.optimize, jpegQuality: request.jpegQuality, pngQuality: request.pngQuality, jbig2Lossy: request.jbig2Lossy, jbig2PageGroupSize: request.jbig2PageGroupSize, jbig2Threshold: request.jbig2Threshold, outputType: request.outputType, title: request.title, author: request.author, subject: request.subject, keywords: request.keywords, signal: controller.signal });
      if (request.verbose > 0) process.stderr.write(`ocrmypdf: processed ${result.pages} page(s) with the serial sandwich renderer\n`);
      const output = result.pdf;
      missingFileExitCode = 5;
      if (request.output && request.outputType !== "none") await writeFile(request.output, output);
      else if (request.outputType !== "none") process.stdout.write(output);
      if (request.sidecar) {
        if (request.sidecar === '-') process.stdout.write(result.text);
        else await writeFile(request.sidecar, result.text);
      }
    } finally { process.off('SIGINT', abort); }
  }
} catch (error) {
  process.stderr.write(`ocrmypdf: ${error.message}\n`);
  process.exitCode = error.exitCode ?? (error.code === 'ENOENT' ? missingFileExitCode
    : ['EACCES', 'EPERM', 'EISDIR', 'ENOTDIR', 'EROFS', 'ENOSPC', 'EIO', 'ELOOP', 'EMFILE', 'ENFILE'].includes(error.code) ? 5 : 15);
}
