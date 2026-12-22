import assert from "node:assert/strict";
import test from "node:test";
import { SqliteDatabase, tokenizeSql } from "./engine.js";

for (const quote of ["'", '"', "`"]) {
  const type = quote === "'" ? "string" : "ident";

  test(`quoted ${quote} tokens preserve values, raw SQL and leading comments`, () => {
    for (const value of ["", "plain", "漢😃ž\ud800\udfff\0", `a${quote}${quote}b${quote}`, "-- /* ; */"]) {
      const raw = quote + value.replaceAll(quote, quote + quote) + quote;
      const leading = ` /* ${quote}ignored${quote} */ -- ${quote}\n `;
      assert.deepEqual(tokenizeSql(leading + raw + " /* next */ ,"), [
        { type, value, raw, leading },
        { type: "punct", value: ",", raw: ",", leading: " /* next */ " }
      ]);
    }
  });

  test(`quoted ${quote} tokens agree across the statement retention threshold`, () => {
    for (const value of ["x".repeat(64), "漢😃".repeat(24), `a${quote}z`.repeat(24)]) {
      const body = value.replaceAll(quote, quote + quote);
      const raw = quote + body + quote;
      for (const offset of [-1, 0, 1]) {
        const leading = " ".repeat(body.length - 2 + offset);
        assert.equal((leading + raw).length, 2 * body.length + offset);
        assert.deepEqual(tokenizeSql(leading + raw), [{ type, value, raw, leading }]);
      }
    }
  });

  test(`unterminated ${quote} tokens retain the existing permissive behavior`, () => {
    for (const leading of ["", " /* padding */ ".repeat(8)]) {
      for (const [body, value] of [
        ["", ""], ["漢😃", "漢😃"],
        [quote + quote, quote],
        [`a${quote}${quote}b`, `a${quote}b`],
        [`a${quote}${quote}`, `a${quote}`]
      ]) {
        const raw = quote + body;
        assert.deepEqual(tokenizeSql(leading + raw), [{ type, value, raw, leading }]);
      }
    }
  });
}

test("multiple medium quoted values survive database serialization", () => {
  const db = new SqliteDatabase();
  db.exec('CREATE TABLE "a""b" (`c``d` TEXT, value TEXT, other TEXT)');
  const row = ["漢😃'".repeat(4096), "medium".repeat(4096), "short' -- /* */"];
  db.exec(`INSERT INTO "a""b" VALUES (${row.map(value => "'" + value.replaceAll("'", "''") + "'").join(",")})`);
  const reopened = new SqliteDatabase();
  reopened.loadFromBytes(db.serializeToBytes());
  assert.deepEqual(reopened.exec('SELECT `c``d`, value, other FROM "a""b"')[0]!.rows, [row]);
});
