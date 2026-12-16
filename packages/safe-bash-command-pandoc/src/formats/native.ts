import type {FormatDescriptor} from "../formats.js";
import {nativeReader, nativeWriter} from "../native.js";
export default {
  name: "native", reader: nativeReader, writer: nativeWriter,
  read: true, write: true, media: "text", inputEncoding: "utf8",
  suffixes: ["native"], extensions: {},
  options: {read: [], write: ["standalone", "rawContent"]}
} satisfies FormatDescriptor;
