import {matchGlob, matchLike, tokenizeSql} from "./engine.js";

export function schemaSelection(parts: string[]) {
  let pattern: string | undefined;
  let noSystem = false, indent = false, debug = false;
  for (const argument of parts.slice(1)) {
    if (argument === "--nosys" || argument === "-nosys") noSystem = true;
    else if (argument === "--indent" || argument === "-indent") indent = true;
    else if (argument === "--debug" || argument === "-debug") debug = true;
    else if (argument.startsWith("-")) throw new Error(`Unknown option: "${argument}"`);
    else if (pattern !== undefined) throw new Error("Usage: .schema ?--indent? ?--nosys? ?LIKE-PATTERN?");
    else pattern = argument;
  }
  const preamble = pattern !== undefined && ["sqlite_master", "sqlite_schema", "sqlite_temp_master", "sqlite_temp_schema"].some(name => matchLike(name, pattern, true, "\\"))
    ? `CREATE TABLE ${pattern} (\n  type text,\n  name text,\n  tbl_name text,\n  rootpage integer,\n  sql text\n);\n` : "";
  const matches = (name: string, table: string, schema = "main") => {
    if (noSystem && name.slice(0, 7).toLowerCase() === "sqlite_") return false;
    if (pattern === undefined) return true;
    const value = (pattern.includes(".") ? `${schema}.${table}` : table)
      .replace(/[A-Z]/g, character => character.toLowerCase());
    return [...pattern].some(character => "*?[".includes(character))
      ? matchGlob(value, pattern)
      : matchLike(value, pattern, true, "\\");
  };
  const modules = pattern === undefined ? "" : [
    ["completion", "candidate"], ["fsdir", "name,mode,mtime,data,level"],
    ["generate_series", "value"], ["pragma_database_list", "seq,name,file"],
    ["pragma_module_list", "name"],
  ].filter(([name]) => matches(name!, name!)).map(([name, columns]) => `/* ${name}(${columns}) */;\n`).join("");
  let debugSql = "";
  if (debug) {
    debugSql = "SQL: SELECT sql FROM(SELECT shell_add_schema(sql,NULL,name) AS sql, type, tbl_name, name, rowid,1 AS snum, 'main' AS sname FROM main.sqlite_schema";
    if (pattern !== undefined) debugSql += " UNION ALL SELECT shell_module_schema(name), 'table', name, name, name, 9e+99, 'main' FROM pragma_module_list";
    debugSql += ") WHERE ";
    if (pattern !== undefined) {
      const glob = [...pattern].some(character => "*?[".includes(character));
      debugSql += `${pattern.includes(".") ? "lower(printf('%s.%s',sname,tbl_name))" : "lower(tbl_name)"} ${glob ? "GLOB" : "LIKE"} '${pattern.replaceAll("'", "''")}'${glob ? "" : " ESCAPE '\\' "} AND `;
    }
    if (noSystem) debugSql += "name NOT LIKE 'sqlite__%%' ESCAPE '_' AND ";
    debugSql += "sql IS NOT NULL ORDER BY snum, rowid;\n";
  }
  return {matches, preamble, modules, indent, debugSql};
}

export function schemaLine(sql: string, indent = false, temporary = false): string {
  if (temporary) {
    const tokens = tokenizeSql(sql);
    const kind = tokens.findIndex(token => ["TABLE", "INDEX", "VIEW", "TRIGGER"].includes(token.raw.toUpperCase()));
    let name = kind + 1;
    if (tokens[name]?.raw.toUpperCase() === "IF") name += 3;
    if (tokens[name + 1]?.value === ".") name += 2;
    if (kind >= 0 && tokens[name]) {
      const offset = tokens.slice(0, name).reduce((length, token) => length + (token.leading?.length ?? 0) + token.raw.length, 0) + (tokens[name]!.leading?.length ?? 0);
      const unique = tokens.slice(0, kind).some(token => token.raw.toUpperCase() === "UNIQUE");
      sql = `CREATE ${unique ? "UNIQUE " : ""}${tokens[kind]!.raw.toUpperCase()} temp.${sql.slice(offset)}`;
    }
  }
  sql = sql.trimEnd();
  while (sql.endsWith(";")) sql = sql.slice(0, -1).trimEnd();
  if (indent && !sql.startsWith("CREATE VIEW ") && !sql.startsWith("CREATE TRIGGER ")) sql = indentSchema(sql);
  if (sql.startsWith('CREATE TABLE "') || sql.startsWith("CREATE TABLE '")) {
    sql = `CREATE TABLE IF NOT EXISTS ${sql.slice(13)}`;
  }
  return `${sql};\n`;
}

const keywords = new Set("ABORT ACTION ADD AFTER ALL ALTER ALWAYS ANALYZE AND AS ASC ATTACH AUTOINCREMENT BEFORE BEGIN BETWEEN BY CASCADE CASE CAST CHECK COLLATE COLUMN COMMIT CONFLICT CONSTRAINT CREATE CROSS CURRENT CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP DATABASE DEFAULT DEFERRABLE DEFERRED DELETE DESC DETACH DISTINCT DO DROP EACH ELSE END ESCAPE EXCEPT EXCLUDE EXCLUSIVE EXISTS EXPLAIN FAIL FILTER FIRST FOLLOWING FOR FOREIGN FROM FULL GENERATED GLOB GROUP GROUPS HAVING IF IGNORE IMMEDIATE IN INDEX INDEXED INITIALLY INNER INSERT INSTEAD INTERSECT INTO IS ISNULL JOIN KEY LAST LEFT LIKE LIMIT MATCH MATERIALIZED NATURAL NO NOT NOTHING NOTNULL NULL NULLS OF OFFSET ON OR ORDER OTHERS OUTER OVER PARTITION PLAN PRAGMA PRECEDING PRIMARY QUERY RAISE RANGE RECURSIVE REFERENCES REGEXP REINDEX RELEASE RENAME REPLACE RESTRICT RETURNING RIGHT ROLLBACK ROW ROWS SAVEPOINT SELECT SET TABLE TEMP TEMPORARY THEN TIES TO TRANSACTION TRIGGER UNBOUNDED UNION UNIQUE UPDATE USING VACUUM VALUES VIEW VIRTUAL WHEN WHERE WINDOW WITH WITHOUT".split(" "));

export function schemaIdentifier(name: string): string {
  return /^[A-Za-z_][A-Za-z_0-9]*$/.test(name) && !keywords.has(name.toUpperCase()) ? name : `"${name.replaceAll('"', '""')}"`;
}

function indentSchema(sql: string): string {
  let normalized = "";
  const space = (c: string) => c !== "" && " \t\r\n\v\f".includes(c);
  for (const c of sql.trim()) {
    const last = normalized.slice(-1);
    if (space(c)) {
      if (last === "\r") normalized = normalized.slice(0, -1) + "\n";
      if (space(last) || last === "(") continue;
    } else if ((c === "(" || c === ")") && space(last)) normalized = normalized.slice(0, -1);
    normalized += c;
  }
  normalized = normalized.trimEnd();
  if (new TextEncoder().encode(normalized).length < 79) return normalized;
  let output = "", line = "", quote = "", depth = 0, lines = 0, where = false;
  const index = normalized.startsWith("CREATE INDEX ") || normalized.startsWith("CREATE UNIQUE INDEX ");
  for (let i = 0; i < normalized.length; i++) {
    const c = normalized[i]!;
    if (c === quote) quote = "";
    else if ('"\'`'.includes(c)) quote = c;
    else if (c === "[") quote = "]";
    else if (c === "-" && normalized[i + 1] === "-") quote = "\n";
    else if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (lines && depth === 0 && line && !where) { output += line + "\n"; line = ""; }
    } else if (depth === 0 && index && normalized.slice(i, i + 5).toUpperCase() === "WHERE" && !/[A-Za-z_0-9]/.test(normalized[i + 5] ?? "")) where = true;
    else if (where && depth === 0 && normalized.slice(i, i + 3).toUpperCase() === "AND" && !/[A-Za-z_0-9]/.test(normalized[i + 3] ?? "")) { output += line + "\n    "; line = ""; }
    line += c;
    const rest = normalized.slice(i + 1);
    const endOfLine = /^[ \t\r\v\f]*(?:\n|--|$)/.test(rest);
    if (depth === 1 && !quote && !where && (c === "(" || c === "\n" || c === "," && !endOfLine)) {
      if (c === "\n") line = line.slice(0, -1);
      output += line + "\n  "; line = ""; lines++;
      while (space(normalized[i + 1] ?? "")) i++;
    }
  }
  return output + line;
}
