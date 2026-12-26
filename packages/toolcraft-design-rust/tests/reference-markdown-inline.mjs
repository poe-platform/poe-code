import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
import ts from "typescript";

// Export private helpers from the original built parser without changing algorithms.
const url=new URL("./terminal-markdown/parser/inline.js",import.meta.resolve("toolcraft-design"));
let source=readFileSync(url,"utf8");
const syntax=ts.createSourceFile(url.pathname,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
for(const declaration of syntax.statements.filter(ts.isImportDeclaration).reverse()){
  const specifier=declaration.moduleSpecifier;
  source=source.slice(0,specifier.getStart(syntax))+JSON.stringify(pathToFileURL(createRequire(url).resolve(specifier.text)).href)+source.slice(specifier.end);
}
const names=["parseInlineCode","parseBracketedLabel","parseLinkDestination","parseAutolink","parseLiteralAutolink","parseInlineHtmlTag","decodeEscapes","createOffsetMap","INLINE_HTML_TAGS","parseDelimiter","matchDelimiterPairs","buildInlineNodes","isDelimiterWhitespace","isDelimiterPunctuation"];
export const referenceInline=await import(`data:text/javascript;base64,${Buffer.from(`${source}\nexport {${names.join(",")}};`).toString("base64")}`);
