import { askPdftk } from "./interaction.js";

export const PDFTK_OPERATIONS = new Set([
  "cat",
  "shuffle",
  "burst",
  "dump_data",
  "dump_data_utf8",
  "dump_data_annots",
  "dump_data_annots_utf8",
  "dump_data_fields",
  "dump_data_fields_utf8",
  "update_info",
  "update_info_utf8",
  "generate_fdf",
  "attach_files",
  "unpack_files",
  "fill_form",
  "flatten",
  "rotate",
  "background",
  "multibackground",
  "stamp",
  "multistamp",
  "output",
  "input_pw",
]);

export function* parsePdftkArgumentsSteps(argv: readonly string[]) {
    let cooperativeWork = 63;
    if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
        return { result: {
            exitCode: 0,
            stdout: `Usage: pdftk <input PDFs | [handle]=filename | - | PROMPT> [input_pw <passwords>]
  [operation arguments] [output <filename | - | PROMPT>] [options]

Operations:
  cat, shuffle [ranges]           Assemble pages, e.g. A1-3 B2-end or 1-3even.
  burst                          Write one PDF per page (default pg_%04d.pdf).
  rotate [ranges]                 Rotate pages: north, east, south, west, left, right.
  dump_data[_utf8]                Report document metadata and bookmarks.
  dump_data_fields[_utf8]         Report form fields.
  dump_data_annots[_utf8]         Report annotations.
  update_info[_utf8] <file | ->   Update metadata and bookmarks.
  fill_form <FDF | XFDF | ->      Fill form fields; append flatten to flatten.
  generate_fdf                   Export form data.
  background, multibackground, stamp, multistamp <PDF | ->
  attach_files <files> [to_page <number | end> | relation <relationship>]
    Relationships: Source, Data, Alternative, Supplement, Unspecified (default).
  unpack_files                   Extract attachments into the output directory.

Options:
  input_pw <passwords | handle=password ...>   Unlock input PDFs.
  user_pw <password>  owner_pw <password>      Encrypt output.
  encrypt_40bit | encrypt_128bit               Select RC4 encryption strength.
  encrypt_aes128                              Select 128-bit AES encryption.
  allow <Printing ModifyContents CopyContents ModifyAnnotations FillIn
         ScreenReaders Assembly DegradedPrinting AllFeatures ...>
  flatten  need_appearances  replacement_font <font>
  compress | uncompress  keep_first_id | keep_final_id  drop_xfa  drop_xmp
  do_ask     Ask before overwriting files and retry incorrect input passwords.
  dont_ask   Overwrite without asking (default).
  verbose    Write operation progress to stderr; PDF/report stdout stays intact.

PROMPT requests a filename, password, or attachment page from stdin, even with
  dont_ask. Answers are newline-delimited (at most 4096 bytes each). End of input
  fails without substituting a literal PROMPT. Prompts are written to stderr.
Use - for PDF/data stdin or stdout. Input files cannot also be output files.
Examples:
  pdftk A=first.pdf B=second.pdf cat A1-3 B1-end output combined.pdf
  pdftk in.pdf output PROMPT user_pw PROMPT do_ask
  pdftk in.pdf dump_data verbose
`,
            stderr: "",
        } };
    }
    if (argv.includes("--version") || argv.includes("-v")) {
        return { result: { exitCode: 0, stdout: "pdftk port to Java 3.3.3 (safe-bash @poe-code/pdf-ast)\n", stderr: "" } };
    }
    const inputPasswords = new Map<string, string>();
    const positionalInputPasswords: string[] = [];
    for (let p = 0; p < argv.length; p++) {
        if (++cooperativeWork % 64 === 0)
            yield;
        if (argv[p]?.toLowerCase() === "input_pw") {
            for (let q = p + 1; q < argv.length; q++) {
                if (++cooperativeWork % 64 === 0)
                    yield;
                const tok = argv[q]!;
                if (PDFTK_OPERATIONS.has(tok.toLowerCase()))
                    break;
                const eq = tok.indexOf("=");
                if (eq > 0)
                    inputPasswords.set(tok.slice(0, eq), tok.slice(eq + 1));
                else
                    positionalInputPasswords.push(tok);
            }
        }
    }
    const inputs: { handle: string; file: string; password: string }[] = [];
    const explicitHandles = new Map<string, string>();
    let idx = 0;
    let autoHandleCharCode = 65;
    while (idx < argv.length) {
        if (++cooperativeWork % 64 === 0)
            yield;
        const token = argv[idx]!;
        if (PDFTK_OPERATIONS.has(token.toLowerCase()) || token.toLowerCase() === "input_pw")
            break;
        idx++;
        let handleName = "";
        let filePath = token;
        const eqIdx = token.indexOf("=");
        if (eqIdx > 0) {
            handleName = token.slice(0, eqIdx);
            filePath = token.slice(eqIdx + 1);
            const previousFile = explicitHandles.get(handleName);
            if (previousFile !== undefined) {
                return { result: { exitCode: 1, stdout: "", stderr: `Error: Handle given here:\n      ${token}\n   is already associated with:\n      ${previousFile}\n   Exiting.\n` } };
            }
            explicitHandles.set(handleName, filePath);
        }
        else {
            handleName = String.fromCharCode(autoHandleCharCode++);
        }
        inputs.push({ handle: handleName, file: filePath, password: inputPasswords.get(handleName) ?? positionalInputPasswords[inputs.length] ?? "" });
    }
    if (inputs.length === 0) {
        return { result: { exitCode: 1, stdout: "", stderr: "Error: No input PDF files specified.\n" } };
    }
    while (idx < argv.length && argv[idx]?.toLowerCase() === "input_pw") {
        if (++cooperativeWork % 64 === 0)
            yield;
        idx++;
        while (idx < argv.length && !PDFTK_OPERATIONS.has(argv[idx]!.toLowerCase())) {
            if (++cooperativeWork % 64 === 0)
                yield;
            idx++;
        }
    }
    const operation = (argv[idx] ?? "cat").toLowerCase();
    idx++;
    const opArgs: string[] = [];
    let attachmentPage: string | undefined;
    let attachmentRelationship = "Unspecified";
    let attachmentSelector = false;
    let attachmentWarning = "";
    let outputTarget: string | undefined;
    if (operation === "output") {
        outputTarget = argv[idx++];
        if (!outputTarget) return { result: { exitCode: 1, stdout: "", stderr: "Error: Missing output filename.\n" } };
    }
    let doAsk = false;
    let verbose = false;
    let shouldFlatten = false;
    let needAppearances = false;
    let dropXfa = false;
    let dropXmp = false;
    let replacementFont: string | undefined;
    let keepFirstId = false;
    let keepFinalId = false;
    let uncompressStreams = false;
    let compressStreams = false;
    let userPassword: string | undefined;
    let ownerPassword: string | undefined;
    let encryptionRevision: 2 | 3 | 4 | undefined;
    const allowPermissions = new Set<string>();
    const ALLOW_KEYWORDS = new Set([
        "printing",
        "degradedprinting",
        "modifycontents",
        "assembly",
        "copycontents",
        "screenreaders",
        "modifyannotations",
        "fillin",
        "allfeatures"
    ]);
    while (idx < argv.length) {
        if (++cooperativeWork % 64 === 0)
            yield;
        const tok = argv[idx++]!;
        const lower = tok.toLowerCase();
        if (operation === "attach_files" && outputTarget === undefined && attachmentSelector && lower !== "output") {
            return { result: { exitCode: 1, stdout: "", stderr: `Error: expecting "output" keyword. Instead, I got: ${tok}\n` } };
        }
        if (lower === "output") {
            outputTarget = argv[idx++];
            if (!outputTarget) return { result: { exitCode: 1, stdout: "", stderr: "Error: Missing output filename.\n" } };
        }
        else if (operation === "attach_files" && outputTarget === undefined && (lower === "relation" || lower === "to_page")) {
            const value = argv[idx++];
            if (!value || value.toLowerCase() === "output") return { result: { exitCode: 1, stdout: "", stderr: `Error: Missing ${lower} value.\n` } };
            attachmentSelector = true;
            if (lower === "to_page") attachmentPage = value;
            else {
                const standard = ["Source", "Data", "Alternative", "Supplement", "Unspecified"].find(name => name.toLowerCase() === value.toLowerCase());
                attachmentRelationship = standard ?? value;
                if (!standard) attachmentWarning = `Warning: non-standard attachment relationship: ${value}.\n`;
            }
        }
        else if (lower === "flatten") {
            shouldFlatten = true;
        }
        else if (lower === "need_appearances") {
            needAppearances = true;
        }
        else if (lower === "user_pw") {
            userPassword = argv[idx++];
            if (userPassword === undefined) return { result: { exitCode: 1, stdout: "", stderr: "Error: Missing user_pw password.\n" } };
        }
        else if (lower === "owner_pw") {
            ownerPassword = argv[idx++];
            if (ownerPassword === undefined) return { result: { exitCode: 1, stdout: "", stderr: "Error: Missing owner_pw password.\n" } };
        }
        else if (lower === "allow") {
            while (idx < argv.length && ALLOW_KEYWORDS.has(argv[idx]!.toLowerCase())) {
                if (++cooperativeWork % 64 === 0)
                    yield;
                allowPermissions.add(argv[idx++]!.toLowerCase());
            }
        }
        else if (lower === "keep_first_id") {
            keepFirstId = true;
        }
        else if (lower === "keep_final_id") {
            keepFinalId = true;
        }
        else if (lower === "uncompress") {
            uncompressStreams = true;
        }
        else if (lower === "compress") {
            compressStreams = true;
        }
        else if (lower === "encrypt_40bit" || lower === "encrypt_128bit" || lower === "encrypt_aes128") {
            encryptionRevision = lower === "encrypt_40bit" ? 2 : lower === "encrypt_aes128" ? 4 : 3;
        }
        else if (lower === "dont_ask" || lower === "do_ask") {
            doAsk = lower === "do_ask";
        }
        else if (lower === "verbose") {
            verbose = true;
        }
        else if (lower === "drop_xfa") {
            dropXfa = true;
        }
        else if (lower === "drop_xmp") {
            dropXmp = true;
        }
        else if (lower === "replacement_font") {
            replacementFont = argv[idx++];
        }
        else if (outputTarget !== undefined) {
            return { result: { exitCode: 1, stdout: "", stderr: `Error: Unexpected data in output section: ${tok}\n` } };
        }
        else {
            opArgs.push(tok);
        }
    }
    if (!outputTarget && !["dump_data", "dump_data_utf8", "dump_data_annots", "dump_data_annots_utf8", "dump_data_fields", "dump_data_fields_utf8", "generate_fdf", "burst", "unpack_files"].includes(operation)) {
        return { result: { exitCode: 1, stdout: "", stderr: "Error: Missing output filename.\n" } };
    }
    for (const input of inputs) {
        if (input.file === "PROMPT") input.file = yield* askPdftk(`Input PDF filename for ${input.handle}: `);
        if (input.password === "PROMPT") input.password = yield* askPdftk(`Input PDF password for '${input.file}': `);
    }
    if (["fill_form", "update_info", "update_info_utf8", "background", "multibackground", "stamp", "multistamp", "attach_files"].includes(operation)) {
        for (let index = 0; index < opArgs.length; index++) {
            if (opArgs[index] === "PROMPT") opArgs[index] = yield* askPdftk(`${operation} input filename: `);
        }
    }
    if (attachmentPage === "PROMPT") attachmentPage = yield* askPdftk("Attachment page number: ");
    if (outputTarget === "PROMPT") outputTarget = yield* askPdftk(operation === "unpack_files" ? "Output directory: " : "Output filename: ");
    if (userPassword === "PROMPT") userPassword = yield* askPdftk("Output user password: ");
    if (ownerPassword === "PROMPT") ownerPassword = yield* askPdftk("Output owner password: ");
    if (inputs.some(input => !input.file)) return { result: { exitCode: 1, stdout: "", stderr: "Error: Missing input filename.\n" } };
    if (outputTarget === "") return { result: { exitCode: 1, stdout: "", stderr: "Error: Missing output filename.\n" } };
    if (outputTarget && outputTarget !== "-") {
        for (const input of inputs) {
            if (++cooperativeWork % 64 === 0) yield;
            if (input.file === outputTarget) {
                return { result: { exitCode: 1, stdout: "", stderr: `Error: The given output filename: ${outputTarget}\n   matches an input filename.  Exiting.\nErrors encountered.  No output created.\nDone.  Input errors, so no output created.\n` } };
            }
        }
    }
    const all = allowPermissions.has("allfeatures");
    const encryption = userPassword || ownerPassword || encryptionRevision ? {
        userPassword: userPassword ?? "",
        ownerPassword: ownerPassword ?? "",
        revision: encryptionRevision ?? (3 as const),
        permissions: {
            print: all || allowPermissions.has("printing") || allowPermissions.has("degradedprinting"),
            modify: all || allowPermissions.has("modifycontents"),
            copy: all || allowPermissions.has("copycontents"),
            addNotes: all || allowPermissions.has("modifyannotations"),
            fillForms: all || allowPermissions.has("fillin") || allowPermissions.has("modifyannotations"),
            extractAccessibility: all || allowPermissions.has("screenreaders") || allowPermissions.has("copycontents"),
            assemble: all || allowPermissions.has("assembly") || allowPermissions.has("modifycontents"),
            printHighRes: all || allowPermissions.has("printing"),
        },
    } : undefined;
    return { options: { inputs, operation, opArgs, attachmentPage, attachmentRelationship, attachmentWarning, outputTarget, doAsk, verbose, shouldFlatten, needAppearances, dropXfa, dropXmp, replacementFont, keepFirstId, keepFinalId, uncompressStreams, compressStreams, encryption } };
}

export type PdftkArguments = (ReturnType<typeof parsePdftkArgumentsSteps> extends Generator<unknown, infer Result, unknown> ? Result : never) extends infer Result ? Result extends { options: infer Options } ? Options : never : never;
