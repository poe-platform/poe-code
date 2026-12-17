import * as pdf from "@poe-code/pdf-ast";
import * as image from "@poe-code/pdf-ast/image";

// The Bun build replaces these accessors with synchronous, cached local loads.
export const loadPdf = (): typeof pdf => pdf;
export const loadPdfImage = (): typeof image => image;
