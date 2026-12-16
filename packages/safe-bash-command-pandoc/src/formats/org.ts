import type {FormatDescriptor} from "../formats.js";
import {textReader, textWriter} from "../text-formats.js";
export default {
  name: "org", reader: textReader("org"), writer: textWriter("org"),
  read: true, write: true, media: "text", inputEncoding: "utf8",
  suffixes: ["org"], extensions: {},
  options: {read: [], write: ["standalone", "rawContent"]}
} satisfies FormatDescriptor;
