import {tokenizeSql} from "./engine.js";

type Scope = {parent: Scope | undefined; bindings: Map<string, boolean>};

// Bind table qualifiers before editing tokens: aliases and CTE names are local
// names, while a nested query may still refer to an outer table.
export function renameSqlTableReferences(sql: string, oldName: string, newName: string, tableSchema: string, unqualifiedSchema: string): string {
  const tokens = tokenizeSql(sql);
  const closes = new Map<number, number>();
  const stack: number[] = [];
  const starts: number[] = [];
  let offset = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    offset += token.leading?.length ?? 0;
    starts.push(offset);
    offset += token.raw.length;
    if (token.value === "(" && token.type === "punct") stack.push(i);
    else if (token.value === ")" && token.type === "punct") {
      const open = stack.pop();
      if (open !== undefined) closes.set(open, i);
    }
  }
  const word = (i: number, text: string) => tokens[i]?.type === "word" && tokens[i]!.value.toUpperCase() === text;
  const symbol = (i: number, text: string) => tokens[i]?.raw === text;
  const renamed = new Set<number>();
  const old = oldName.toLowerCase();
  const aliasEnd = new Set(["WHERE", "SET", "DEFAULT", "VALUES", "SELECT", "RETURNING", "JOIN", "LEFT", "RIGHT", "INNER", "OUTER", "CROSS", "FULL", "NATURAL", "ON", "USING", "GROUP", "ORDER", "HAVING", "LIMIT", "OFFSET", "UNION", "EXCEPT", "INTERSECT", "INDEXED", "NOT", "WINDOW"]);
  const visit = (start: number, end: number, parent: Scope | undefined, inherited: ReadonlySet<string>, tableGroup = false): void => {
    // Trigger bodies contain independent statements.
    let statement = start;
    for (let i = start; i < end; i++) {
      if (closes.has(i)) { i = closes.get(i)!; continue; }
      if (symbol(i, ";")) {
        visit(statement, i, parent, inherited);
        statement = i + 1;
      }
    }
    if (statement !== start) {
      visit(statement, end, parent, inherited);
      return;
    }
    let query = start;
    const ctes = new Set(inherited);
    const definitions: [number, number][] = [];
    if (word(query, "WITH")) {
      query++;
      if (word(query, "RECURSIVE")) query++;
      while (query < end) {
        ctes.add(tokens[query++]!.value.toLowerCase());
        if (closes.has(query)) query = closes.get(query)! + 1;
        if (!word(query++, "AS")) return;
        if (word(query, "NOT")) query++;
        if (word(query, "MATERIALIZED")) query++;
        const close = closes.get(query);
        if (close === undefined) return;
        definitions.push([query + 1, close]);
        query = close + 1;
        if (!symbol(query, ",")) break;
        query++;
      }
    }
    for (const [begin, finish] of definitions) visit(begin, finish, parent, ctes);
    let branch = query;
    for (let i = query; i < end; i++) {
      if (closes.has(i)) { i = closes.get(i)!; continue; }
      if (word(i, "UNION") || word(i, "EXCEPT") || word(i, "INTERSECT")) {
        visit(branch, i, parent, ctes);
        branch = word(i + 1, "ALL") || word(i + 1, "DISTINCT") ? i + 2 : i + 1;
        i = branch - 1;
      }
    }
    if (branch !== query) {
      visit(branch, end, parent, ctes);
      return;
    }
    const scope: Scope = {parent, bindings: new Map()};
    const declarations = new Set<number>();
    const groups = new Set<number>();
    const groupQueries = new Set<number>();
    const source = (index: number, write: boolean): number => {
      let target = index;
      let schema: string | undefined;
      let group = false;
      let matches = false;
      let name: string | undefined;
      let after: number;
      const close = closes.get(index);
      if (close !== undefined) {
        if (!word(index + 1, "SELECT") && !word(index + 1, "WITH") && !word(index + 1, "VALUES")) {
          group = true;
        }
        after = close + 1;
      } else {
        if (!tokens[index] || !["word", "ident", "string"].includes(tokens[index]!.type)) return index;
        declarations.add(index);
        if (symbol(index + 1, ".")) {
          target = index + 2;
          declarations.add(target);
          schema = tokens[index]!.value.toLowerCase();
        }
        name = tokens[target]?.value.toLowerCase();
        after = target + 1;
        const functionEnd = closes.get(after);
        if (functionEnd !== undefined && !write) after = functionEnd + 1;
        else {
          matches = (schema ?? unqualifiedSchema) === tableSchema && name === old && (write || schema !== undefined || !ctes.has(name));
          if (matches) renamed.add(target);
        }
      }
      const explicitAlias = word(after, "AS");
      if (explicitAlias) after++;
      const alias = tokens[after];
      const hasAlias = alias?.type === "ident" || explicitAlias && alias?.type === "string" || alias?.type === "word" && !aliasEnd.has(alias.value.toUpperCase());
      if (hasAlias) {
        if (group) groupQueries.add(index);
        declarations.add(after);
        scope.bindings.set(alias.value.toLowerCase(), false);
        return after;
      }
      if (group) {
        groups.add(index);
        sources(index + 1, close!, true);
      }
      if (name !== undefined) {
        scope.bindings.set(name, matches);
        if (matches) scope.bindings.set(`${schema ?? unqualifiedSchema}.${name}`, true);
      }
      return after - 1;
    };
    const sources = (begin: number, finish: number, inFrom = false): void => {
      for (let i = begin; i < finish; i++) {
        if (!(inFrom && i === begin) && closes.has(i)) { i = closes.get(i)!; continue; }
        if (["WHERE", "SET", "VALUES", "RETURNING", "GROUP", "ORDER", "HAVING", "LIMIT", "WINDOW"].some(text => word(i, text))) inFrom = false;
        const from = word(i, "FROM") && !(word(i - 1, "DISTINCT") && (word(i - 2, "IS") || word(i - 2, "NOT")));
        const update = i === query && word(i, "UPDATE");
        const into = word(i, "INTO") && (word(query, "INSERT") || word(query, "REPLACE"));
        if (update || into || from || word(i, "JOIN") || inFrom && symbol(i, ",") || inFrom && i === begin) {
          let next = inFrom && i === begin ? i : i + 1;
          if (update && word(next, "OR")) next += 2;
          const write = update || into || from && word(query, "DELETE");
          inFrom = !write;
          i = source(next, write);
        }
      }
    };
    sources(query, end, tableGroup);
    const visitContents = (begin: number, finish: number): void => {
      for (let i = begin; i < finish; i++) {
        const close = closes.get(i);
        if (close !== undefined) {
          if (groups.has(i)) visitContents(i + 1, close);
          else visit(i + 1, close, scope, ctes, groupQueries.has(i));
          i = close;
          continue;
        }
        if (declarations.has(i) || tokens[i]?.type === "string" || tokens[i]?.value.toLowerCase() !== old || !symbol(i + 1, ".")) continue;
        const qualifier = symbol(i - 1, ".") && i >= 2 ? `${tokens[i - 2]!.value.toLowerCase()}.${old}` : old;
        let binding: Scope | undefined = scope;
        while (binding && !binding.bindings.has(qualifier)) binding = binding.parent;
        if (binding?.bindings.get(qualifier)) renamed.add(i);
      }
    };
    visitContents(query, end);
  };
  if (word(0, "CREATE")) {
    const trigger = tokens.findIndex((_, i) => word(i, "TRIGGER"));
    if (trigger >= 0) {
      const begin = tokens.findIndex((_, i) => i > trigger && word(i, "BEGIN"));
      const when = tokens.findIndex((_, i) => i > trigger && i < begin && word(i, "WHEN"));
      if (when >= 0) visit(when + 1, begin, undefined, new Set());
      if (begin >= 0) visit(begin + 1, tokens.length - 1, undefined, new Set());
    } else {
      const as = tokens.findIndex((_, i) => word(i, "AS"));
      if (as >= 0) visit(as + 1, tokens.length, undefined, new Set());
    }
  } else visit(0, tokens.length, undefined, new Set());
  const quoted = `"${newName.replaceAll('"', '""')}"`;
  for (const i of [...renamed].sort((a, b) => b - a)) {
    sql = sql.slice(0, starts[i]) + quoted + sql.slice(starts[i]! + tokens[i]!.raw.length);
  }
  return sql;
}
