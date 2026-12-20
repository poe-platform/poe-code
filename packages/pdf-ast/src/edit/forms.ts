import { resolvePageFontsSteps } from "../fonts/resolve.js";
import { formResolvedFont } from "./form-resolved-font.js";
import { formDataDecoder, checkFormXmlDeclaration } from "./form-data-encoding.js";
import { validateFormWidgetLinksSteps } from "./form-widget-links.js";
import { radioExportValueSteps, radioSelectionSteps } from "./radio-selection.js";
import { formAppearanceFontSteps, type FormAppearanceFont } from "./form-appearance-font.js";
import { serializeFormAppearanceChunks } from "./form-appearance-chunks.js";
import { listAppearanceSteps } from "./list-appearance.js";
import { formAppearanceFrameSteps } from "./form-appearance-frame.js";
import { defaultAppearanceSteps } from "./default-appearance.js";

import { drainWork } from "../work.js";
import {
  cosArray,
  cosBool,
  cosDict,
  cosName,
  cosNumber,
  cosStream,
  cosString,
  decodePdfString,
  dictDelete,
  dictGet,
  dictSet,
  type PdfCosDict,
  type PdfCosNode,
} from "../ast.js";
import { tokenizeCos, type CosToken } from "../cos/lexer.js";
import { PdfError } from "../errors.js";
import type { ParsedCosDocument } from "../cos/parser.js";

export interface PdfFormFieldInfo {
  readonly name: string;
  readonly type: "text" | "checkbox" | "choice" | "unknown";
  readonly value: string | boolean;
  readonly options?: readonly string[] | undefined;
  readonly selectedValues?: readonly string[] | undefined;
  readonly flags?: number | undefined;
  readonly stateValue?: string | undefined;
  readonly exportValue?: string | undefined;
  readonly altName?: string | undefined;
  readonly defaultValue?: string | undefined;
  readonly justification?: "Left" | "Centered" | "Right" | undefined;
  readonly maxLength?: number | undefined;
}

interface CollectedFieldEntry {
  readonly fullName: string;
  readonly dict: PdfCosDict;
  readonly inheritedFt: string;
  readonly inheritedFf: number;
  readonly inheritedQ: number;
  readonly inheritedMaxLen?: number | undefined;
}


function resolveInheritedFieldEntry(
  doc: ParsedCosDocument,
  dict: PdfCosDict,
  key: string
): PdfCosNode | undefined {
  let cur: PdfCosDict | undefined = dict;
  const visited = new Set<PdfCosDict>();
  while (cur && !visited.has(cur)) {
    visited.add(cur);
    const val = dictGet(cur, key);
    if (val !== undefined) return val;
    cur = doc.resolveDict(dictGet(cur, "Parent"));
  }
  return undefined;
}

function* collectFieldDictsSteps(
  doc: ParsedCosDocument,
  node: PdfCosNode | undefined,
  prefix = "",
  out: CollectedFieldEntry[] = [],
  parentFt = "",
  parentFf = 0,
  parentQ = 0,
  parentMaxLen?: number,
  yieldState: { work: number } = { work: 0 }
): Generator<void, CollectedFieldEntry[], void> {
  if (++yieldState.work % 256 === 0) yield;



  const dict = doc.resolveDict(node);
  if (!dict) return out;
  const tNode = doc.resolve(dictGet(dict, "T"));
  const partialName =
    tNode?.kind === "string"
      ? decodePdfString(tNode)
      : tNode?.kind === "name"
        ? tNode.decoded
        : "";
  const fullName = prefix && partialName ? `${prefix}.${partialName}` : partialName || prefix;

  const ownFtNode = doc.resolve(dictGet(dict, "FT"));
  const currentFt = ownFtNode?.kind === "name" ? ownFtNode.decoded : parentFt;
  const ownFfNode = doc.resolve(dictGet(dict, "Ff"));
  const currentFf = ownFfNode?.kind === "number" ? ownFfNode.value : parentFf;
  const ownQNode = doc.resolve(dictGet(dict, "Q"));
  const currentQ = ownQNode?.kind === "number" ? ownQNode.value : parentQ;
  const ownMaxLenNode = doc.resolve(dictGet(dict, "MaxLen"));
  const currentMaxLen = ownMaxLenNode?.kind === "number" ? ownMaxLenNode.value : parentMaxLen;

  const kidsArr = doc.resolveArray(dictGet(dict, "Kids"));
  if (kidsArr && kidsArr.items.length > 0) {
    const hasFT = Boolean(currentFt);
    const kidsHaveNames = kidsArr.items.some(kid => {
      const kidDict = doc.resolveDict(kid);
      return Boolean(kidDict && dictGet(kidDict, "T"));
    });
    if (!kidsHaveNames && hasFT && fullName) {
      out.push({
        fullName,
        dict,
        inheritedFt: currentFt,
        inheritedFf: currentFf,
        inheritedQ: currentQ,
        inheritedMaxLen: currentMaxLen,
      });
      return out;
    }
    for (const kid of kidsArr.items) {
    if (++yieldState.work % 16 === 0) yield;

      (yield* collectFieldDictsSteps(doc, kid, fullName, out, currentFt, currentFf, currentQ, currentMaxLen, yieldState));
    }
  } else if (fullName) {
    out.push({
      fullName,
      dict,
      inheritedFt: currentFt,
      inheritedFf: currentFf,
      inheritedQ: currentQ,
      inheritedMaxLen: currentMaxLen,
    });
  }
  return out;
}

function resolveCheckboxOnValue(doc: ParsedCosDocument, fieldDict: PdfCosDict): string {
  const inspectApDict = (d: PdfCosDict): string | undefined => {
    const ap = doc.resolveDict(dictGet(d, "AP"));
    const nDict = ap ? doc.resolveDict(dictGet(ap, "N")) : undefined;
    if (!nDict) return undefined;
    for (const entry of nDict.entries) {
      if (entry.key.decoded !== "Off") {
        return entry.key.decoded;
      }
    }
    return undefined;
  };
  const direct = inspectApDict(fieldDict);
  if (direct) return direct;
  const kidsArr = doc.resolveArray(dictGet(fieldDict, "Kids"));
  if (kidsArr) {
    for (const kid of kidsArr.items) {
      const kidDict = doc.resolveDict(kid);
      if (kidDict) {
        const found = inspectApDict(kidDict);
        if (found) return found;
      }
    }
  }
  return "Yes";
}

function collectFieldOptions(doc: ParsedCosDocument, fieldDict: PdfCosDict, ft: string, flags: number): string[] {
  const options: string[] = [];
  const addUnique = (val: string) => {
    if (val && !options.includes(val)) options.push(val);
  };

  const optArr = doc.resolveArray(resolveInheritedFieldEntry(doc, fieldDict, "Opt"));
  if (ft === "Btn") addUnique("Off");
  if (ft === "Btn" && !((flags & 32768) && optArr)) {
    const inspectAp = (d: PdfCosDict) => {
      const ap = doc.resolveDict(dictGet(d, "AP"));
      const nDict = ap ? doc.resolveDict(dictGet(ap, "N")) : undefined;
      if (!nDict) return;
      for (const entry of nDict.entries) {
        addUnique(entry.key.decoded);
      }
    };
    inspectAp(fieldDict);
    const kidsArr = doc.resolveArray(dictGet(fieldDict, "Kids"));
    if (kidsArr) {
      for (const kid of kidsArr.items) {
        const kd = doc.resolveDict(kid);
        if (kd) inspectAp(kd);
      }
    }
    if (options.length === 1) {
      addUnique("Yes");
    }
  }

  if (optArr) {
    for (const item of optArr.items) {
      const r = doc.resolve(item);
      if (r?.kind === "string") {
        addUnique(decodePdfString(r));
      } else if (r?.kind === "name") {
        addUnique(r.decoded);
      } else if (r?.kind === "array" && r.items.length > 0) {
        const last = doc.resolve(r.items[r.items.length - 1]);
        if (last?.kind === "string") addUnique(decodePdfString(last));
        else if (last?.kind === "name") addUnique(last.decoded);
      }
    }
  }

  return options;
}

export function getDocumentFormFields(doc: ParsedCosDocument): PdfFormFieldInfo[] {
  const catalog = doc.resolveDict(doc.rootRef);
  if (!catalog) return [];
  const acroForm = doc.resolveDict(dictGet(catalog, "AcroForm"));
  if (!acroForm) return [];
  const fieldsArr = doc.resolveArray(dictGet(acroForm, "Fields"));
  if (!fieldsArr) return [];

  const q = doc.resolve(dictGet(acroForm, "Q"));
  const all: CollectedFieldEntry[] = [];
  for (const item of fieldsArr.items) {
    collectFieldDicts(doc, item, "", all, "", 0, q?.kind === "number" ? q.value : 0);
  }

  return all.map(({ fullName, dict, inheritedFt, inheritedFf, inheritedQ, inheritedMaxLen }) => {
    const ft = inheritedFt;
    const flags = inheritedFf;
    const options = collectFieldOptions(doc, dict, ft, flags);
    const vNode = doc.resolve(resolveInheritedFieldEntry(doc, dict, "V"));
    const dvNode = doc.resolve(resolveInheritedFieldEntry(doc, dict, "DV"));
    const defaultValue =
      dvNode?.kind === "string"
        ? decodePdfString(dvNode)
        : dvNode?.kind === "name"
          ? dvNode.decoded
          : undefined;
    const tuNode = doc.resolve(resolveInheritedFieldEntry(doc, dict, "TU"));
    const altName =
      tuNode?.kind === "string"
        ? decodePdfString(tuNode)
        : tuNode?.kind === "name"
          ? tuNode.decoded
          : undefined;
    const justification: "Left" | "Centered" | "Right" =
      inheritedQ === 1 ? "Centered" : inheritedQ === 2 ? "Right" : "Left";

    if (ft === "Btn") {
      const checked = vNode?.kind === "name" ? vNode.decoded !== "Off" : vNode?.kind === "boolean" ? vNode.value : false;
      const onState = resolveCheckboxOnValue(doc, dict);
      const stateValue =
        vNode?.kind === "name"
          ? vNode.decoded
          : checked
            ? onState
            : "Off";
      let exportValue: string | undefined;
      if (flags & 32768) {
        const steps = radioExportValueSteps(dict, stateValue, doc.resolve(resolveInheritedFieldEntry(doc, dict, "Opt")));
        let step = steps.next();
        while (!step.done) step = steps.next(doc.resolve(step.value));
        exportValue = step.value;
      }
      const info: PdfFormFieldInfo = { name: fullName, type: "checkbox", value: checked };
      Object.defineProperties(info, {
        options: { value: options, enumerable: false, configurable: true },
        flags: { value: flags, enumerable: false, configurable: true },
        stateValue: { value: stateValue, enumerable: false, configurable: true },
        exportValue: { value: exportValue, enumerable: false, configurable: true },
        altName: { value: altName, enumerable: false, configurable: true },
        defaultValue: { value: defaultValue, enumerable: false, configurable: true },
        justification: { value: justification, enumerable: false, configurable: true },
        maxLength: { value: inheritedMaxLen, enumerable: false, configurable: true },
      });
      return info;
    }
    let selectedValues: string[] | undefined;
    if (vNode?.kind === "array") {
      selectedValues = [];
      for (const it of vNode.items) {
        const r = doc.resolve(it);
        if (r?.kind === "string") selectedValues.push(decodePdfString(r));
        else if (r?.kind === "name") selectedValues.push(r.decoded);
      }
    }
    const strVal =
      vNode?.kind === "string"
        ? decodePdfString(vNode)
        : vNode?.kind === "name"
          ? vNode.decoded
          : selectedValues
            ? selectedValues.join(", ")
            : "";
    const info: PdfFormFieldInfo = {
      name: fullName,
      type: ft === "Tx" ? "text" : ft === "Ch" ? "choice" : "unknown",
      value: strVal,
    };
    Object.defineProperties(info, {
      options: { value: options, enumerable: false, configurable: true },
      selectedValues: { value: selectedValues, enumerable: false, configurable: true },
      flags: { value: flags, enumerable: false, configurable: true },
      altName: { value: altName, enumerable: false, configurable: true },
      defaultValue: { value: defaultValue, enumerable: false, configurable: true },
      justification: { value: justification, enumerable: false, configurable: true },
      maxLength: { value: inheritedMaxLen, enumerable: false, configurable: true },
    });
    return info;
  });
}


function synthesizeTextAppearanceStream(
  doc: ParsedCosDocument,
  targetDict: PdfCosDict,
  textValue: string,
  qAlign = 0,
  maxLen?: number,
  isComb = false,
  isPassword = false,
  listField?: PdfCosDict,
  isMultiline = false,
  replacementFont?: string
): void {
  const rectArr = doc.resolveArray(dictGet(targetDict, "Rect"));
  let width = 120;
  let height = 20;
  if (rectArr && rectArr.items.length >= 4) {
    const r0 = doc.resolve(rectArr.items[0]);
    const r1 = doc.resolve(rectArr.items[1]);
    const r2 = doc.resolve(rectArr.items[2]);
    const r3 = doc.resolve(rectArr.items[3]);
    if (r0?.kind === "number" && r1?.kind === "number" && r2?.kind === "number" && r3?.kind === "number") {
      width = Math.max(10, Math.abs(r2.value - r0.value));
      height = Math.max(10, Math.abs(r3.value - r1.value));
    }
  }
  const frame = formAppearanceFrameSteps(targetDict, width, height, isMultiline);
  let step = frame.next();
  while (!step.done) step = frame.next(doc.resolve(step.value));
  ({ width, height } = step.value);
  const catalog = doc.resolveDict(doc.rootRef);
  const acroFormDict = catalog ? doc.resolveDict(dictGet(catalog, "AcroForm")) : undefined;
  const appearance = defaultAppearanceSteps(targetDict, listField ?? targetDict, acroFormDict ?? cosDict({}), height, replacementFont);
  let nextAppearance = appearance.next();
  while (!nextAppearance.done) nextAppearance = appearance.next(doc.resolve(nextAppearance.value));
  const da = nextAppearance.value;
  let fontMetrics: FormAppearanceFont | undefined;
  const encoding = formAppearanceFontSteps(da.font);
  let nextEncoding = encoding.next();
  while (!nextEncoding.done) nextEncoding = encoding.next(doc.resolve(nextEncoding.value));
  fontMetrics = nextEncoding.value;
  if (!fontMetrics) {
    const admit = (bytes: number) => doc.memory?.retain(bytes);
    const resolve = resolvePageFontsSteps(undefined, cosDict({ Font: cosDict({ F1: da.font }) }), "F1", { onAllocation: admit });
    let next = resolve.next();
    while (!next.done) {
      if (next.value.kind !== "resolve" && next.value.kind !== "decode") throw new TypeError("Stored font requires asynchronous resolution");
      try { next = resolve.next(next.value.kind === "resolve" ? doc.resolve(next.value.node) : doc.decodeStream(next.value.stream)); }
      catch (error) { next = resolve.throw(error); }
    }
    fontMetrics = formResolvedFont(next.value.get("F1"), admit);
  }
  let list: { font: PdfCosNode; chunks: Iterable<Uint8Array> } | undefined;
  if (listField && acroFormDict) {
    const layout = listAppearanceSteps(targetDict, listField, acroFormDict, width, height, step.value.content, fontMetrics, replacementFont);
    let next = layout.next();
    while (!next.done) next = layout.next(doc.resolve(next.value));
    list = next.value;
  }
  const font = list?.font ?? (da.font.kind === "ref" ? da.font : doc.allocateObject(da.font));
  const chunks = [...(list?.chunks ?? serializeFormAppearanceChunks(textValue, {
    width, height, frame: step.value.content, ...(step.value.combBorder ? { combBorder: step.value.combBorder } : {}), borderInset: step.value.borderInset, fontSize: da.automatic ? 0 : da.fontSize, ...fontMetrics,
    ...(da.colorOp ? { colorOp: da.colorOp } : {}), alignment: qAlign,
    ...(maxLen === undefined ? {} : { maxLength: maxLen }), comb: isComb, password: isPassword, multiline: isMultiline,
  }))];
  const bytes = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  const formStream = cosStream(bytes, {
    dict: cosDict({
      Type: cosName("XObject"),
      Subtype: cosName("Form"),
      FormType: cosNumber(1),
      BBox: cosArray(step.value.bbox.map(v => cosNumber(v))),
      Matrix: cosArray(step.value.matrix.map(v => cosNumber(v))),
      Resources: cosDict({
        Font: cosDict({ F1: font }),
      }),
    }),
    compress: false,
  });
  const apStreamRef = doc.allocateObject(formStream);
  dictSet(targetDict, "AP", cosDict({ N: apStreamRef }));
}

export function setDocumentFormField(
  doc: ParsedCosDocument,
  fieldName: string,
  value: string | boolean | string[],
  replacementFont?: string
): void {
  const catalog = doc.resolveDict(doc.rootRef);
  if (!catalog) return;
  for (const page of collectPageDictsForFlatten(doc, dictGet(catalog, "Pages"))) {
    const steps = validateFormWidgetLinksSteps(page);
    let next = steps.next();
    while (!next.done) next = steps.next(doc.resolve(next.value));
  }
  let acroForm = doc.resolveDict(dictGet(catalog, "AcroForm"));
  if (!acroForm) {
    acroForm = cosDict({ Fields: cosArray([]), NeedAppearances: cosBool(true) });
    const acroRef = doc.allocateObject(acroForm);
    dictSet(catalog, "AcroForm", acroRef);
  }
  dictSet(acroForm, "NeedAppearances", cosBool(true));

  let fieldsArr = doc.resolveArray(dictGet(acroForm, "Fields"));
  if (!fieldsArr) {
    fieldsArr = cosArray([]);
    dictSet(acroForm, "Fields", fieldsArr);
  }

  const q = doc.resolve(dictGet(acroForm, "Q"));
  const all: CollectedFieldEntry[] = [];
  for (const item of fieldsArr.items) {
    collectFieldDicts(doc, item, "", all, "", 0, q?.kind === "number" ? q.value : 0);
  }

  const matching = all.filter(f => f.fullName === fieldName);
  if (matching.length > 0) {
    for (const existing of matching) {
    const ftNode = doc.resolve(dictGet(existing.dict, "FT"));
    const existingFt = existing.inheritedFt || (ftNode?.kind === "name" ? ftNode.decoded : "");
    if (typeof value === "boolean" || existingFt === "Btn") {
      const buttonValue = Array.isArray(value) ? value[0] ?? "" : value;
      if (existingFt === "Btn" && (existing.inheritedFf & 65536) && buttonValue === "") continue;
      let state = typeof buttonValue === "string" ? buttonValue : buttonValue ? resolveCheckboxOnValue(doc, existing.dict) : "Off";
      const radio = !!(existing.inheritedFf & (1 << 15));
      let selection;
      if (radio) {
        const steps = radioSelectionSteps(existing.dict, state, true);
        let next = steps.next();
        while (!next.done) next = steps.next(doc.resolve(next.value));
        selection = next.value;
        state = selection?.state ?? state;
      }
      const targetState = cosName(state);
      dictSet(existing.dict, "FT", cosName("Btn"));
      dictSet(existing.dict, "V", targetState);
      const ap = doc.resolveDict(dictGet(existing.dict, "AP"));
      const normal = ap ? doc.resolveDict(dictGet(ap, "N")) : undefined;
      dictSet(existing.dict, "AS", normal && dictGet(normal, state) === undefined ? cosName("Off") : targetState);
      const kidsArr = doc.resolveArray(dictGet(existing.dict, "Kids"));
      if (kidsArr) {
        for (const [index, kid] of kidsArr.items.entries()) {
          const kidDict = doc.resolveDict(kid);
          if (kidDict) {
            const ap = doc.resolveDict(dictGet(kidDict, "AP"));
            const nDict = ap ? doc.resolveDict(dictGet(ap, "N")) : undefined;
            if (nDict && nDict.entries.length > 0) {
              const supportsChosen = state !== "Off" && dictGet(nDict, state) !== undefined && (!selection || !!(existing.inheritedFf & (1 << 25)) || index === selection.index);
              dictSet(kidDict, "AS", cosName(supportsChosen ? state : "Off"));
            } else {
              dictSet(kidDict, "AS", targetState);
            }
          }
        }
      }
    } else {
      if (!existingFt) dictSet(existing.dict, "FT", cosName("Tx"));
      // Plain-text updates use V; optional rich markup no longer represents it.
      if (!existingFt || existingFt === "Tx") dictDelete(existing.dict, "RV");
      let strVal = Array.isArray(value) ? value[0] ?? "" : String(value);
      if ((!existingFt || existingFt === "Tx") && existing.inheritedMaxLen !== undefined && existing.inheritedMaxLen > 0) {
        strVal = strVal.slice(0, existing.inheritedMaxLen);
      }
      let displayVal = strVal;
      const isList = existingFt === "Ch" && !(existing.inheritedFf & (1 << 17));
      const multi = existingFt === "Ch" && (existing.inheritedFf & (1 << 21)) !== 0;
      const selected = multi ? (Array.isArray(value) ? value : strVal.split(",").map(s => s.trim()).filter(Boolean)) : [strVal];
      const exports = [...selected];
      if (existingFt === "Ch") {
        const options = doc.resolveArray(resolveInheritedFieldEntry(doc, existing.dict, "Opt")), indices: number[] = [];
        // Resolve exact exports across all options before considering display labels.
        const exact = new Set<string>();
        if (options) for (const choice of options.items) {
          const option = doc.resolve(choice);
          const exported = option?.kind === "array" && option.items.length >= 2 ? doc.resolve(option.items[0]) : option;
          if (exported?.kind === "string") {
            const value = decodePdfString(exported);
            if (selected.includes(value)) exact.add(value);
          }
        }
        if (options) for (let index = 0; index < options.items.length; index++) {
          const option = doc.resolve(options.items[index]);
          let exported = "", label = "";
          if (option?.kind === "string") { exported = decodePdfString(option); label = exported; }
          else if (option?.kind === "array" && option.items.length >= 2) {
            const first = doc.resolve(option.items[0]), second = doc.resolve(option.items[1]);
            exported = first?.kind === "string" ? decodePdfString(first) : "";
            label = second?.kind === "string" ? decodePdfString(second) : "";
          } else continue;
          if (selected.includes(exported) || (!exact.has(label) && selected.includes(label))) {
            indices.push(index);
            if (multi) for (let j = 0; j < selected.length; j++) {
              if (selected[j] === label && !exact.has(label)) exports[j] = exported;
            }
            if (!multi) { if (label) displayVal = label; break; }
          }
        }
        dictSet(existing.dict, "I", cosArray(indices.map(value => cosNumber(value))));
      }
      dictSet(existing.dict, "V", multi ? cosArray(exports.map(value => cosString(value))) : cosString(strVal));
      const isComb = (!existingFt || existingFt === "Tx") && (existing.inheritedFf & ((1 << 24) | (1 << 20))) === (1 << 24);
      const isPassword = (existing.inheritedFf & (1 << 13)) !== 0;
      synthesizeTextAppearanceStream(
        doc,
        existing.dict,
        displayVal,
        existing.inheritedQ,
        existing.inheritedMaxLen,
        isComb,
        isPassword,
        isList ? existing.dict : undefined,
        !!(existing.inheritedFf & (1 << 12)), replacementFont
      );
      const kidsArr = doc.resolveArray(dictGet(existing.dict, "Kids"));
      if (kidsArr) {
        for (const kid of kidsArr.items) {
          const kidDict = doc.resolveDict(kid);
          if (kidDict && !dictGet(kidDict, "T")) {
            synthesizeTextAppearanceStream(
              doc,
              kidDict,
              displayVal,
              existing.inheritedQ,
              existing.inheritedMaxLen,
              isComb,
              isPassword,
              isList ? existing.dict : undefined,
              !!(existing.inheritedFf & (1 << 12)), replacementFont
            );
          }
        }
      }
    }
    }
    return;
  }

  const newFieldDict =
    typeof value === "boolean"
      ? cosDict({
          FT: cosName("Btn"),
          T: cosString(fieldName),
          V: cosName(value ? "Yes" : "Off"),
          AS: cosName(value ? "Yes" : "Off"),
        })
      : cosDict({
          FT: cosName("Tx"),
          T: cosString(fieldName),
          V: cosString(Array.isArray(value) ? value[0] ?? "" : value),
        });
  const fieldRef = doc.allocateObject(newFieldDict);
  fieldsArr.items.push(fieldRef);
}

export function* generateDocumentFormAppearancesSteps(doc: ParsedCosDocument): Generator<void, void, void> {
  yield;

  let work = 0;

  const catalog = doc.resolveDict(doc.rootRef);
  if (!catalog) return;
  const acroForm = doc.resolveDict(dictGet(catalog, "AcroForm"));
  if (!acroForm) return;
  const needAppearancesNode = doc.resolve(dictGet(acroForm, "NeedAppearances"));
  const forceAll = needAppearancesNode?.kind === "boolean" && needAppearancesNode.value;
  const fieldsArr = doc.resolveArray(dictGet(acroForm, "Fields"));
  if (fieldsArr) {
    const q = doc.resolve(dictGet(acroForm, "Q"));
    const all: CollectedFieldEntry[] = [];
    for (const item of fieldsArr.items) {
      if (++work % 16 === 0) yield;

      (yield* collectFieldDictsSteps(doc, item, "", all, "", 0, q?.kind === "number" ? q.value : 0));
    }
    for (const entry of all) {
      if (++work % 16 === 0) yield;

      const ftNode = doc.resolve(dictGet(entry.dict, "FT"));
      const ft = entry.inheritedFt || (ftNode?.kind === "name" ? ftNode.decoded : "");
      const vNode = doc.resolve(dictGet(entry.dict, "V"));
      const isList = ft === "Ch" && !(entry.inheritedFf & (1 << 17));
      if (!vNode && !isList) continue;
      const existingAp = doc.resolveDict(dictGet(entry.dict, "AP"));
      const hasApN = existingAp ? dictGet(existingAp, "N") !== undefined : false;
      if (!forceAll && hasApN) continue;

      if (ft === "Btn") {
        const stateStr =
          vNode?.kind === "name"
            ? vNode.decoded
            : vNode?.kind === "string"
              ? decodePdfString(vNode)
              : "Off";
        let selection;
        if ((entry.inheritedFf & (1 << 15)) && !(entry.inheritedFf & (1 << 25))) {
          const steps = radioSelectionSteps(entry.dict, stateStr, false);
          let next = steps.next();
          while (!next.done) { if (++work % 16 === 0) yield; next = steps.next(doc.resolve(next.value)); }
          selection = next.value;
        }
        const kids = doc.resolveArray(dictGet(entry.dict, "Kids"));
        if (kids) for (const [index, kid] of kids.items.entries()) {
          if (++work % 16 === 0) yield;
          const widget = doc.resolveDict(kid);
          if (!widget) continue;
          const ap = doc.resolveDict(dictGet(widget, "AP"));
          const normal = ap ? doc.resolveDict(dictGet(ap, "N")) : undefined;
          if (!forceAll && normal) continue;
          const state = doc.resolve(dictGet(widget, "AS"));
          const selected = stateStr !== "Off" && (!selection || selection.index === index) && (normal
            ? dictGet(normal, stateStr) !== undefined
            : state?.kind === "name" && state.decoded === stateStr);
          dictSet(widget, "AS", cosName(selected ? stateStr : "Off"));
        }
        const normal = existingAp ? doc.resolveDict(dictGet(existingAp, "N")) : undefined;
        dictSet(entry.dict, "AS", cosName(normal && dictGet(normal, stateStr) === undefined ? "Off" : stateStr));
        if (!hasApN) {
          const onVal = resolveCheckboxOnValue(doc, entry.dict);
          const onStream = doc.allocateObject(
            cosStream(new TextEncoder().encode("q 0 0 0 rg 2 2 8 8 re f Q\n"), {
              dict: cosDict({
                Type: cosName("XObject"),
                Subtype: cosName("Form"),
                BBox: cosArray([cosNumber(0), cosNumber(0), cosNumber(12), cosNumber(12)]),
              }),
              compress: false,
            })
          );
          const offStream = doc.allocateObject(
            cosStream(new TextEncoder().encode("q Q\n"), {
              dict: cosDict({
                Type: cosName("XObject"),
                Subtype: cosName("Form"),
                BBox: cosArray([cosNumber(0), cosNumber(0), cosNumber(12), cosNumber(12)]),
              }),
              compress: false,
            })
          );
          dictSet(
            entry.dict,
            "AP",
            cosDict({
              N: cosDict({
                [onVal]: onStream,
                Off: offStream,
              }),
            })
          );
        }
      } else {
        let strVal =
          vNode?.kind === "string"
            ? decodePdfString(vNode)
            : vNode?.kind === "name"
              ? vNode.decoded
              : "";
        if (ft === "Ch" && !isList) {
          const optArr = doc.resolveArray(resolveInheritedFieldEntry(doc, entry.dict, "Opt"));
          if (optArr) {
            for (const optItem of optArr.items) {
              if (++work % 16 === 0) yield;

              const resolvedOpt = doc.resolve(optItem);
              if (resolvedOpt?.kind === "array" && resolvedOpt.items.length >= 2) {
                const expNode = doc.resolve(resolvedOpt.items[0]);
                const dispNode = doc.resolve(resolvedOpt.items[1]);
                const expStr = expNode?.kind === "string" ? decodePdfString(expNode) : "";
                const dispStr = dispNode?.kind === "string" ? decodePdfString(dispNode) : "";
                if (expStr === strVal && dispStr) {
                  strVal = dispStr;
                  break;
                }
              }
            }
          }
        }
        const isComb = ft === "Tx" && (entry.inheritedFf & ((1 << 24) | (1 << 20))) === (1 << 24);
        const isPassword = (entry.inheritedFf & (1 << 13)) !== 0;
        synthesizeTextAppearanceStream(
          doc,
          entry.dict,
          strVal,
          entry.inheritedQ,
          entry.inheritedMaxLen,
          isComb,
          isPassword,
          isList ? entry.dict : undefined,
          !!(entry.inheritedFf & (1 << 12))
        );
        const kidsArr = doc.resolveArray(dictGet(entry.dict, "Kids"));
        if (kidsArr) {
          for (const kid of kidsArr.items) {
            if (++work % 16 === 0) yield;

            const kidDict = doc.resolveDict(kid);
            if (kidDict && !dictGet(kidDict, "T")) {
              synthesizeTextAppearanceStream(
                doc,
                kidDict,
                strVal,
                entry.inheritedQ,
                entry.inheritedMaxLen,
                isComb,
                isPassword,
                isList ? entry.dict : undefined,
                !!(entry.inheritedFf & (1 << 12))
              );
            }
          }
        }
      }
    }
  }
  dictSet(acroForm, "NeedAppearances", cosBool(false));
}

export function generateDocumentFormAppearances(doc: ParsedCosDocument): void {
  return drainWork(generateDocumentFormAppearancesSteps(doc));
}

export function decodeFormDataEntities(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "&") {
      const semi = text.indexOf(";", i + 1);
      if (semi !== -1) {
        const entity = text.slice(i + 1, semi);
        if (entity === "amp") {
          out += "&";
          i = semi + 1;
          continue;
        }
        if (entity === "lt") {
          out += "<";
          i = semi + 1;
          continue;
        }
        if (entity === "gt") {
          out += ">";
          i = semi + 1;
          continue;
        }
        if (entity === "quot") {
          out += "\"";
          i = semi + 1;
          continue;
        }
        if (entity === "apos") {
          out += "'";
          i = semi + 1;
          continue;
        }
        if (entity.startsWith("#x") || entity.startsWith("#X")) {
          const code = Number.parseInt(entity.slice(2), 16);
          if (Number.isFinite(code)) {
            out += String.fromCodePoint(code);
            i = semi + 1;
            continue;
          }
        } else if (entity.startsWith("#")) {
          const code = Number.parseInt(entity.slice(1), 10);
          if (Number.isFinite(code)) {
            out += String.fromCodePoint(code);
            i = semi + 1;
            continue;
          }
        }
      }
    }
    out += text[i]!;
    i++;
  }
  return out;
}

function xmlWhitespace(char: string | undefined): boolean {
  return char === " " || char === "\t" || char === "\r" || char === "\n";
}

/** Read lexical boundaries only; namespace and field policies belong to callers. */
export function parseXfdfTag(tag: string): { qualifiedName: string; fieldName: string } {
  let pos = 0;
  while (pos < tag.length && !xmlWhitespace(tag[pos])) pos++;
  const qualifiedName = tag.slice(0, pos);
  while (pos < tag.length) {
    while (xmlWhitespace(tag[pos])) pos++;
    const start = pos;
    while (pos < tag.length && !xmlWhitespace(tag[pos]) && tag[pos] !== "=") pos++;
    const attribute = tag.slice(start, pos);
    while (xmlWhitespace(tag[pos])) pos++;
    if (tag[pos++] !== "=") break;
    while (xmlWhitespace(tag[pos])) pos++;
    const quote = tag[pos++];
    if (quote !== '"' && quote !== "'") break;
    const end = tag.indexOf(quote, pos);
    if (end < 0) break;
    if (attribute === "name") return { qualifiedName, fieldName: decodeFormDataEntities(tag.slice(pos, end)) };
    pos = end + 1;
  }
  return { qualifiedName, fieldName: "" };
}

function parseXfdfString(text: string, out: Map<string, string | boolean | string[]>): void {
  const fieldStack: { name: string; hasValue: boolean }[] = [];
  let valueTag = "", value = "";
  let pos = 0, depth = 0;
  while (pos < text.length) {
    const lt = text.indexOf("<", pos);
    if (lt === -1) break;
    if (valueTag) value += decodeFormDataEntities(text.slice(pos, lt));
    const cdata = text.startsWith("<![CDATA[", lt);
    const comment = text.startsWith("<!--", lt);
    const instruction = text.startsWith("<?", lt);
    if (cdata || comment || instruction) {
      const start = lt + (cdata ? 9 : comment ? 4 : 2);
      const end = text.indexOf(cdata ? "]]>" : comment ? "-->" : "?>", start);
      if (end === -1) throw new PdfError("E_PARSE", "Failed to open form data file: incomplete XFDF document. No output created.");
      if (instruction) checkFormXmlDeclaration(text.slice(start, end));
      if (cdata && valueTag) value += text.slice(start, end);
      pos = end + (instruction ? 2 : 3);
      continue;
    }
    let gt = -1, quote = "";
    for (let at = lt + 1; at < text.length; at++) {
      const char = text[at]!;
      if (quote) { if (char === quote) quote = ""; }
      else if (char === "\"" || char === "'") quote = char;
      else if (char === ">") { gt = at; break; }
    }
    if (gt === -1) throw new PdfError("E_PARSE", "Failed to open form data file: incomplete XFDF document. No output created.");
    const rawTag = text.slice(lt + 1, gt).trim();
    pos = gt + 1;

    if (rawTag.startsWith("?") || rawTag.startsWith("!")) continue;
    // Count boundaries without imposing matching-tag validation on PDFtk input.
    if (rawTag.startsWith("/")) depth = Math.max(0, depth - 1);
    else if (!rawTag.endsWith("/")) depth++;
    if (valueTag) {
      if (rawTag.startsWith("/") && rawTag.slice(1).trim() === valueTag) {
        const name = fieldStack.map(field => field.name).filter(Boolean).join(".");
        if (name) {
          const entry = fieldStack[fieldStack.length - 1]!;
          const previous = entry.hasValue ? out.get(name) : undefined;
          entry.hasValue = true;
          out.set(name, [...(Array.isArray(previous) ? previous : []), ...(value ? [value] : [])]);
        }
        valueTag = "";
        value = "";
      }
      continue;
    }
    if (rawTag.startsWith("/")) {
      const closeTag = rawTag.slice(1).trim();
      const closeName = closeTag.slice(closeTag.indexOf(":") + 1).toLowerCase();
      if (closeName === "field" && fieldStack.length > 0) {
        fieldStack.pop();
      }
      continue;
    }
    const selfClosing = rawTag.endsWith("/");
    const tagContent = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const { qualifiedName, fieldName } = parseXfdfTag(tagContent);
    const tagName = qualifiedName.slice(qualifiedName.indexOf(":") + 1).toLowerCase();

    if (tagName === "field") {
      if (!selfClosing) {
        fieldStack.push({ name: fieldName, hasValue: false });
      }
    } else if (tagName === "value" && selfClosing && fieldStack.length > 0) {
      const entry = fieldStack[fieldStack.length - 1]!;
      const name = fieldStack.map(field => field.name).filter(Boolean).join("."), previous = entry.hasValue ? out.get(name) : undefined;
      entry.hasValue = true;
      if (name) out.set(name, Array.isArray(previous) ? previous : []);
    } else if (tagName === "value" && !selfClosing && fieldStack.length > 0) {
      valueTag = `${qualifiedName.slice(0, qualifiedName.indexOf(":") + 1)}value`;
    }
  }
  if (depth) throw new PdfError("E_PARSE", "Failed to open form data file: incomplete XFDF document. No output created.");
}

function decodeTokenString(tok: CosToken): string {
  if (tok.kind === "string" || tok.kind === "hex-string") {
    return decodePdfString({
      kind: "string",
      bytes: tok.bytes,
      encoding: tok.kind === "hex-string" ? "hex" : "literal",
    });
  }
  if (tok.kind === "name") return tok.decoded;
  return "";
}

function parseFdfCosNodes(bytes: Uint8Array, out: Map<string, string | boolean | string[]>): void {
  const tokens = tokenizeCos(bytes), objects = new Map<string, number>(), ends = new Map<number, number>();
  const nesting: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const a = tokens[i]!, b = tokens[i + 1], c = tokens[i + 2];
    if ((a.kind === "string" || a.kind === "hex-string") && a.truncated) throw new PdfError("E_PARSE", "Failed to open form data file: unterminated FDF string. No output created.");
    if (a.kind === "number" && b?.kind === "number" && c?.kind === "keyword" && c.value === "obj") objects.set(`${a.value}:${b.value}`, i + 3);
    if (a.kind === "dict-start" || a.kind === "array-start") nesting.push(i);
    else if (a.kind === "dict-end" || a.kind === "array-end") {
      const start = nesting.pop();
      if (start === undefined || tokens[start]!.kind !== (a.kind === "dict-end" ? "dict-start" : "array-start")) throw new PdfError("E_PARSE", "Failed to open form data file: mismatched FDF container. No output created.");
      ends.set(start, i + 1);
    }
  }
  if (nesting.length) throw new PdfError("E_PARSE", "Failed to open form data file: unterminated FDF container. No output created.");
  function reference(index: number): string | undefined {
    const a = tokens[index], b = tokens[index + 1], c = tokens[index + 2];
    return a?.kind === "number" && b?.kind === "number" && c?.kind === "keyword" && c.value === "R" ? `${a.value}:${b.value}` : undefined;
  }
  function skip(index: number): number {
    const token = tokens[index];
    return token?.kind === "dict-start" || token?.kind === "array-start" ? ends.get(index) ?? tokens.length : index + (reference(index) === undefined ? 1 : 3);
  }
  function resolve(index: number): number {
    const ref = reference(index);
    return ref === undefined ? index : objects.get(ref) ?? -1;
  }
  for (const [start, end] of ends) {
    if (tokens[start]!.kind !== "dict-start") continue;
    for (let i = start + 1; i < end - 1; i = skip(i + 1)) {
      if (tokens[i]!.kind !== "name" || i + 1 >= end - 1) throw new PdfError("E_PARSE", "Failed to open form data file: incomplete FDF dictionary entry. No output created.");
    }
  }
  function entry(index: number, key: string): number {
    index = resolve(index);
    if (tokens[index]?.kind !== "dict-start") return -1;
    let found = -1;
    for (let i = index + 1, end = skip(index) - 1; i < end;) {
      const token = tokens[i++];
      if (token?.kind !== "name") { i = skip(i - 1); continue; }
      if (token.decoded === key) found = i;
      i = skip(i);
    }
    return found;
  }

  // A selected trailer is authoritative, including missing or empty Fields.
  let root = -1, fields = -1;
  for (let i = 0; i < tokens.length; i = skip(i)) {
    const token = tokens[i];
    if (token?.kind === "keyword" && token.value === "trailer") {
      const candidate = entry(i + 1, "Root");
      if (candidate >= 0) root = candidate;
    }
  }
  if (root >= 0) fields = entry(entry(root, "FDF"), "Fields");
  else {
    // Accept existing abbreviated FDF catalogs without a trailer.
    for (let i = 0; i < tokens.length && fields < 0; i = skip(i)) {
      if (tokens[i]?.kind !== "dict-start") continue;
      fields = entry(entry(i, "FDF"), "Fields");
      if (fields < 0) fields = entry(i, "Fields");
    }
  }
  const structured = root >= 0 || fields >= 0;
  const pending: Array<{ index: number; end: number; prefix: string }> = [];
  const visited = new Set<number>();
  if (structured) {
    const array = resolve(fields);
    if (tokens[array]?.kind === "array-start") pending.push({ index: array + 1, end: skip(array) - 1, prefix: "" });
  } else pending.push({ index: 0, end: tokens.length, prefix: "" });

  while (pending.length) {
    const frame = pending.pop()!;
    if (frame.index >= frame.end) continue;
    const index = resolve(frame.index), token = tokens[index];
    pending.push({ ...frame, index: skip(frame.index) });
    if (token?.kind !== "dict-start" || visited.has(index)) continue;
    visited.add(index);
    const nameToken = tokens[resolve(entry(index, "T"))];
    const partial = nameToken ? decodeTokenString(nameToken) : "";
    const name = frame.prefix && partial ? `${frame.prefix}.${partial}` : frame.prefix || partial;
    const valueIndex = resolve(entry(index, "V")), value = tokens[valueIndex];
    if (name && value) {
      if (value.kind === "string" || value.kind === "hex-string") out.set(name, [decodeTokenString(value)]);
      else if (value.kind === "name") out.set(name, value.decoded === "Off" ? false : value.decoded === "Yes" || value.decoded === "On" ? true : value.decoded);
      else if (value.kind === "boolean" || value.kind === "number") out.set(name, value.kind === "number" ? String(value.value) : value.value);
      else if (value.kind === "array-start") {
        const values: string[] = [];
        for (let i = valueIndex + 1, end = skip(valueIndex) - 1; i < end; i = skip(i)) {
          const item = tokens[resolve(i)];
          if (item?.kind === "string" || item?.kind === "hex-string" || item?.kind === "name") values.push(decodeTokenString(item));
        }
        out.set(name, values);
      }
    }
    const kids = resolve(entry(index, "Kids"));
    if (tokens[kids]?.kind === "array-start") pending.push({ index: kids + 1, end: skip(kids) - 1, prefix: name });
    if (!structured) {
      // Retain permissive standalone dictionaries, including nested dictionaries.
      for (let i = index + 1, end = skip(index) - 1; i < end; i = skip(i)) {
        if (tokens[i]?.kind === "dict-start") pending.push({ index: i, end: skip(i), prefix: name });
      }
    }
  }
}

export function parseFormDataBytes(bytes: Uint8Array): Map<string, string | boolean | string[]> {
  const out = new Map<string, string | boolean | string[]>();
  const text = formDataDecoder(bytes).decode(bytes);
  const trimmed = text.trimStart();

  if (trimmed.startsWith("%FDF-") || (trimmed.includes("/FDF") && trimmed.includes("/Fields"))) {
    parseFdfCosNodes(bytes, out);
    return out;
  }

  if (trimmed.startsWith("<") || trimmed.includes("<fields")) {
    parseXfdfString(text, out);
    return out;
  }

  if (text.includes("FieldName:")) {
    const lines = text.split("\n");
    let curName = "";
    let curType = "";
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (line === "---") {
        curName = "";
        curType = "";
        continue;
      }
      if (line.startsWith("FieldType:")) {
        curType = line.slice("FieldType:".length).trim();
      } else if (line.startsWith("FieldName:")) {
        curName = decodeFormDataEntities(line.slice("FieldName:".length).trim());
      } else if (line.startsWith("FieldValue:") && curName) {
        const val = decodeFormDataEntities(line.slice("FieldValue:".length).trim());
        if (val === "Yes" || val === "On") {
          out.set(curName, true);
        } else if (val === "Off" || val === "false" || (curType === "Button" && val === "")) {
          out.set(curName, false);
        } else {
          const prev = out.get(curName);
          if (typeof prev === "string" && prev.length > 0) {
            out.set(curName, `${prev},${val}`);
          } else {
            out.set(curName, val);
          }
        }
      }
    }
    return out;
  }

  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    const colonIdx = line.indexOf(":");
    const sepIdx = eqIdx !== -1 ? eqIdx : colonIdx;
    if (sepIdx > 0) {
      const key = line.slice(0, sepIdx).trim();
      const val = line.slice(sepIdx + 1).trim();
      if (val === "true" || val === "Yes" || val === "On") out.set(key, true);
      else if (val === "false" || val === "Off") out.set(key, false);
      else out.set(key, val);
    }
  }
  return out;
}

function escapePdfLiteralString(str: string): string {
  let out = "";
  for (let i = 0; i < str.length; i++) {
    const ch = str[i]!;
    if (ch === "(" || ch === ")" || ch === "\\") {
      out += "\\" + ch;
    } else {
      out += ch;
    }
  }
  return out;
}

function collectPageDictsForFlatten(
  doc: ParsedCosDocument,
  node: PdfCosNode | undefined,
  out: PdfCosDict[] = [],
  visited = new Set<number>()
): PdfCosDict[] {
  if (!node) return out;
  if (node.kind === "ref") {
    if (visited.has(node.objectNumber)) return out;
    visited.add(node.objectNumber);
  }
  const dict = doc.resolveDict(node);
  if (!dict) return out;
  const kids = doc.resolveArray(dictGet(dict, "Kids"));
  if (kids) {
    for (const k of kids.items) collectPageDictsForFlatten(doc, k, out, visited);
  } else {
    out.push(dict);
  }
  return out;
}

export function flattenDocumentFormFields(doc: ParsedCosDocument): void {
  const catalog = doc.resolveDict(doc.rootRef);
  if (!catalog) return;
  const acroForm = doc.resolveDict(dictGet(catalog, "AcroForm"));
  const fieldsArr = acroForm ? doc.resolveArray(dictGet(acroForm, "Fields")) : undefined;

  const allFields: CollectedFieldEntry[] = [];
  if (fieldsArr) {
    for (const item of fieldsArr.items) {
      collectFieldDicts(doc, item, "", allFields);
    }
  }

  const pages = collectPageDictsForFlatten(doc, dictGet(catalog, "Pages"));
  if (pages.length === 0) return;

  const appendDrawingToPage = (pageDict: PdfCosDict, text: string, x: number, y: number) => {
    if (!text) return;
    let resDict = doc.resolveDict(dictGet(pageDict, "Resources"));
    if (!resDict) {
      resDict = cosDict({});
      dictSet(pageDict, "Resources", resDict);
    }
    let fontDict = doc.resolveDict(dictGet(resDict, "Font"));
    if (!fontDict) {
      fontDict = cosDict({});
      dictSet(resDict, "Font", fontDict);
    }
    const fontKey = dictGet(fontDict, "F1") ? "F_AcroFlat" : "F1";
    if (!dictGet(fontDict, fontKey)) {
      const helvRef = doc.allocateObject(
        cosDict({
          Type: cosName("Font"),
          Subtype: cosName("Type1"),
          BaseFont: cosName("Helvetica"),
        })
      );
      dictSet(fontDict, fontKey, helvRef);
    }

    const lines = text.replaceAll("\r\n", "\n").split("\n");
    const tjOps = lines
      .map((line, idx) =>
        idx === 0
          ? `${Math.round(x)} ${Math.round(y)} Td (${escapePdfLiteralString(line)}) Tj`
          : `0 -13 Td (${escapePdfLiteralString(line)}) Tj`
      )
      .join(" ");
    const opStr = `\nq BT /${fontKey} 11 Tf ${tjOps} ET Q\n`;
    const opBytes = new TextEncoder().encode(opStr);
    const newStreamRef = doc.allocateObject(cosStream(opBytes, { compress: false }));

    const existingContents = dictGet(pageDict, "Contents");
    if (!existingContents) {
      dictSet(pageDict, "Contents", newStreamRef);
    } else {
      const resolved = doc.resolve(existingContents);
      if (resolved?.kind === "array") {
        resolved.items.push(newStreamRef);
      } else {
        dictSet(pageDict, "Contents", cosArray([existingContents, newStreamRef]));
      }
    }
  };

  const bakedDicts = new Set<PdfCosDict>();
  for (const pageDict of pages) {
    // Content arrays share state. Restore the initial state before any fields.
    const contents = dictGet(pageDict, "Contents");
    if (contents) {
      const resolved = doc.resolve(contents);
      const save = doc.allocateObject(cosStream(new TextEncoder().encode("q\n"), { compress: false }));
      const restore = doc.allocateObject(cosStream(new TextEncoder().encode("\nQ\n"), { compress: false }));
      dictSet(pageDict, "Contents", cosArray([save, ...(resolved?.kind === "array" ? resolved.items : [contents]), restore]));
    }
    const annotsArr = doc.resolveArray(dictGet(pageDict, "Annots"));
    if (!annotsArr) continue;
    const remainingAnnots: PdfCosNode[] = [];
    for (const annotNode of annotsArr.items) {
      const annotDict = doc.resolveDict(annotNode);
      if (!annotDict) {
        remainingAnnots.push(annotNode);
        continue;
      }
      const subtypeNode = doc.resolve(dictGet(annotDict, "Subtype"));
      const subtype = subtypeNode?.kind === "name" ? subtypeNode.decoded : "";
      const hasFtOrT = Boolean(dictGet(annotDict, "FT") || dictGet(annotDict, "T"));
      if (subtype === "Widget" || hasFtOrT) {
        bakedDicts.add(annotDict);
        const parentDict = doc.resolveDict(dictGet(annotDict, "Parent"));
        if (parentDict) bakedDicts.add(parentDict);
        const flags = doc.resolve(dictGet(annotDict, "F"));
        if (flags?.kind === "number" && (flags.value & 3) !== 0) continue;
        const rectArr = doc.resolveArray(dictGet(annotDict, "Rect"));
        const x1 = rectArr && rectArr.items[0] && doc.resolve(rectArr.items[0])?.kind === "number" ? (doc.resolve(rectArr.items[0]) as { value: number }).value : 50;
        const y1 = rectArr && rectArr.items[1] && doc.resolve(rectArr.items[1])?.kind === "number" ? (doc.resolve(rectArr.items[1]) as { value: number }).value : 700;
        const ownAsNode = doc.resolve(dictGet(annotDict, "AS"));
        const vNode =
          ownAsNode ??
          doc.resolve(
            dictGet(annotDict, "V") ??
              (parentDict ? dictGet(parentDict, "V") ?? dictGet(parentDict, "AS") : undefined)
          );
        const apDict = doc.resolveDict(dictGet(annotDict, "AP"));
        let apN = apDict ? doc.resolve(dictGet(apDict, "N")) : undefined;
        if (apN?.kind === "dict" && vNode?.kind === "name") {
          apN = doc.resolve(dictGet(apN, vNode.decoded));
        }
        let apBaked = false;
        if (apN?.kind === "stream") {
          apBaked = true;
          // Keep each appearance's resource namespace and encoded bytes intact.
          // Page resources can be inherited or shared with another page.
          const inheritedResources = doc.resolveDict(resolveInheritedFieldEntry(doc, pageDict, "Resources"));
          const pageResources: PdfCosDict = { kind: "dict", entries: [...(inheritedResources?.entries ?? [])] };
          const existingXObjects = doc.resolveDict(dictGet(pageResources, "XObject"));
          const xObjects: PdfCosDict = { kind: "dict", entries: [...(existingXObjects?.entries ?? [])] };
          let suffix = 1;
          while (dictGet(xObjects, `AcroAppearance${suffix}`)) suffix++;
          const appearanceName = `AcroAppearance${suffix}`;
          const appearanceDict: PdfCosDict = { kind: "dict", entries: [...apN.dict.entries] };
          dictSet(appearanceDict, "Type", cosName("XObject"));
          dictSet(appearanceDict, "Subtype", cosName("Form"));
          const appearanceRef = doc.allocateObject({ ...apN, dict: appearanceDict });
          dictSet(xObjects, appearanceName, appearanceRef);
          dictSet(pageResources, "XObject", xObjects);
          dictSet(pageDict, "Resources", pageResources);
          const r2Node = rectArr && rectArr.items[2] ? doc.resolve(rectArr.items[2]) : undefined;
          const r3Node = rectArr && rectArr.items[3] ? doc.resolve(rectArr.items[3]) : undefined;
          const rectW = r2Node?.kind === "number" ? Math.max(1, Math.abs(r2Node.value - x1)) : 20;
          const rectH = r3Node?.kind === "number" ? Math.max(1, Math.abs(r3Node.value - y1)) : 20;
          const bboxArr = doc.resolveArray(dictGet(apN.dict, "BBox"));
          let bx0 = 0, by0 = 0, bx1 = rectW, by1 = rectH;
          if (bboxArr && bboxArr.items.length >= 4) {
            const b0 = doc.resolve(bboxArr.items[0]);
            const b1 = doc.resolve(bboxArr.items[1]);
            const b2 = doc.resolve(bboxArr.items[2]);
            const b3 = doc.resolve(bboxArr.items[3]);
            if (b0?.kind === "number" && b1?.kind === "number" && b2?.kind === "number" && b3?.kind === "number") {
              bx0 = Math.min(b0.value, b2.value);
              by0 = Math.min(b1.value, b3.value);
              bx1 = Math.max(b0.value, b2.value);
              by1 = Math.max(b1.value, b3.value);
            }
          }
          const matArr = doc.resolveArray(dictGet(apN.dict, "Matrix"));
          let ma = 1, mb = 0, mc = 0, md = 1, me = 0, mf = 0;
          if (matArr && matArr.items.length >= 6) {
            const mNums = matArr.items.slice(0, 6).map(it => {
              const r = doc.resolve(it);
              return r?.kind === "number" ? r.value : 0;
            });
            ma = mNums[0]!; mb = mNums[1]!; mc = mNums[2]!; md = mNums[3]!; me = mNums[4]!; mf = mNums[5]!;
          }
          const corners = [
            [bx0 * ma + by0 * mc + me, bx0 * mb + by0 * md + mf],
            [bx1 * ma + by0 * mc + me, bx1 * mb + by0 * md + mf],
            [bx0 * ma + by1 * mc + me, bx0 * mb + by1 * md + mf],
            [bx1 * ma + by1 * mc + me, bx1 * mb + by1 * md + mf],
          ];
          const tbx0 = Math.min(...corners.map(c => c[0]!));
          const tby0 = Math.min(...corners.map(c => c[1]!));
          const tbx1 = Math.max(...corners.map(c => c[0]!));
          const tby1 = Math.max(...corners.map(c => c[1]!));
          const bw = Math.max(1, tbx1 - tbx0);
          const bh = Math.max(1, tby1 - tby0);
          const sx = Number((rectW / bw).toFixed(6));
          const sy = Number((rectH / bh).toFixed(6));
          const tx = Number((x1 - tbx0 * sx).toFixed(6));
          const ty = Number((y1 - tby0 * sy).toFixed(6));
          // The Form invocation applies its own /Matrix exactly once.
          const placementBytes = new TextEncoder().encode(`\nq ${sx} 0 0 ${sy} ${tx} ${ty} cm /${appearanceName} Do Q\n`);
          const apStreamRef = doc.allocateObject(cosStream(placementBytes, { compress: false }));
          const existingContents = dictGet(pageDict, "Contents");
          if (!existingContents) {
            dictSet(pageDict, "Contents", apStreamRef);
          } else {
            const resolved = doc.resolve(existingContents);
            if (resolved?.kind === "array") {
              resolved.items.push(apStreamRef);
            } else {
              dictSet(pageDict, "Contents", cosArray([existingContents, apStreamRef]));
            }
          }
        }

        let valStr = "";
        if (vNode?.kind === "string") valStr = decodePdfString(vNode);
        else if (vNode?.kind === "name" && vNode.decoded !== "Off") valStr = vNode.decoded;
        else if (vNode?.kind === "boolean" && vNode.value) valStr = "Yes";
        else if (vNode?.kind === "array") {
          const parts: string[] = [];
          for (const it of vNode.items) {
            const r = doc.resolve(it);
            if (r?.kind === "string") parts.push(decodePdfString(r));
            else if (r?.kind === "name") parts.push(r.decoded);
          }
          valStr = parts.join(", ");
        }
        if (valStr && !apBaked) {
          appendDrawingToPage(pageDict, valStr, x1 + 2, y1 + 4);
        }
      } else {
        remainingAnnots.push(annotNode);
      }
    }
    dictSet(pageDict, "Annots", cosArray(remainingAnnots));
  }

  // Also bake any AcroForm fields that were not attached to a page Annots array
  for (const { dict } of allFields) {
    if (bakedDicts.has(dict)) continue;
    const flags = doc.resolve(dictGet(dict, "F"));
    if (flags?.kind === "number" && (flags.value & 3) !== 0) continue;
    const rectArr = doc.resolveArray(dictGet(dict, "Rect"));
    const x1 = rectArr && rectArr.items[0] && doc.resolve(rectArr.items[0])?.kind === "number" ? (doc.resolve(rectArr.items[0]) as { value: number }).value : 50;
    const y1 = rectArr && rectArr.items[1] && doc.resolve(rectArr.items[1])?.kind === "number" ? (doc.resolve(rectArr.items[1]) as { value: number }).value : 700;
    const vNode = doc.resolve(dictGet(dict, "V") ?? dictGet(dict, "AS"));
    let valStr = "";
    if (vNode?.kind === "string") valStr = decodePdfString(vNode);
    else if (vNode?.kind === "name" && vNode.decoded !== "Off") valStr = vNode.decoded;
    else if (vNode?.kind === "boolean" && vNode.value) valStr = "Yes";
    if (valStr && pages[0]) {
      appendDrawingToPage(pages[0], valStr, x1 + 2, y1 + 4);
    }
  }

  if (acroForm) {
    dictSet(acroForm, "Fields", cosArray([]));
    dictSet(acroForm, "NeedAppearances", cosBool(false));
  }
}

function collectFieldDicts(doc: ParsedCosDocument, node: PdfCosNode | undefined, prefix = "", out: CollectedFieldEntry[] = [], parentFt = "", parentFf = 0, parentQ = 0, parentMaxLen?: number): void {
  drainWork(collectFieldDictsSteps(doc, node, prefix, out, parentFt, parentFf, parentQ, parentMaxLen));
}
