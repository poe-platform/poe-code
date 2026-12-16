import type {FormatDescriptor} from "../formats.js";
import {ipynbReader, ipynbWriter} from "../ipynb.js";
export default {
  name: "ipynb", reader: ipynbReader, writer: ipynbWriter,
  read: true, write: true, media: "text", inputEncoding: "utf8",
  suffixes: ["ipynb"], extensions: {},
  options: {read: [], write: ["standalone", "rawContent"]}
} satisfies FormatDescriptor;
