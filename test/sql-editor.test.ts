import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";

const root = path.resolve(__dirname, "../..");

test("@ opens a table.column completion list in the SQL input", () => {
  const dom = new JSDOM(
    '<textarea id="sql"></textarea><div id="list" hidden></div><p id="error" hidden></p>',
    { runScripts: "outside-only" },
  );
  const { window } = dom;
  const { document } = window;
  window.eval(
    fs.readFileSync(path.join(root, "media", "sql-editor.js"), "utf8"),
  );
  const input = document.getElementById("sql") as HTMLTextAreaElement;
  const list = document.getElementById("list")!;
  const editor = (
    window as unknown as {
      createSqlEditor: (
        input: HTMLElement,
        list: HTMLElement,
        error: HTMLElement,
      ) => { setTables: (tables: unknown) => void };
    }
  ).createSqlEditor(input, list, document.getElementById("error")!);
  editor.setTables([
    { name: "Sales", columns: ["Product", "Units"] },
    { name: "My result", columns: ['Unit "price"', "Total"] },
  ]);
  const type = (text: string) => {
    input.setRangeText(text, input.selectionStart, input.selectionEnd, "end");
    input.dispatchEvent(new window.Event("input"));
  };
  const key = (name: string) =>
    input.dispatchEvent(new window.KeyboardEvent("keydown", { key: name }));
  const options = () => [...list.children].map((item) => item.textContent);

  type("SELECT a@");
  assert.equal(list.hidden, true);
  input.value = "";
  type("SELECT @");
  assert.equal(list.hidden, false);
  assert.deepEqual(options(), [
    "Sales.Product",
    "Sales.Units",
    '"My result"."Unit ""price"""',
    '"My result".Total',
  ]);
  type("unit");
  assert.deepEqual(options(), ["Sales.Units", '"My result"."Unit ""price"""']);
  key("ArrowDown");
  key("Enter");
  assert.equal(input.value, 'SELECT "My result"."Unit ""price"""');
  assert.equal(list.hidden, true);

  type(", @");
  key("Escape");
  assert.equal(list.hidden, true);
  type("Prod");
  assert.deepEqual(options(), ["Sales.Product"]);
  key("Tab");
  assert.equal(
    input.value,
    'SELECT "My result"."Unit ""price""", Sales.Product',
  );
  const error = document.getElementById("error")!;
  assert.equal(error.hidden, false);
  assert.match(error.textContent!, /expected name = <sql>/);
  input.value = "";
  type("t = SELECT 1;\nu = SELECT 2");
  assert.equal(error.hidden, true);
  assert.equal(document.querySelectorAll(".sql-separator").length, 1);
  type(';\n"my-t" = SELECT 3; v = SELECT * FROM @');
  assert.deepEqual(options().slice(0, 4), [
    "t",
    "u",
    '"my-t"',
    "Sales.Product",
  ]);
  type("my-t");
  assert.deepEqual(options(), ['"my-t"']);
  key("Enter");
  assert.match(input.value, /FROM "my-t"$/);
  dom.window.close();
});

test("SQL scripts are name = <sql> statements separated by semicolons", () => {
  const { parseSqlScript } = createRequire(__filename)(
    "../../media/sql-editor.js",
  ) as {
    parseSqlScript: (text: string) => {
      statements: { name: string; sql: string }[];
      separators: number[];
      errors: string[];
    };
  };
  const script = [
    "a = SELECT 'x;y' AS \"semi;colon\" -- ; ignored",
    "FROM Sales;",
    '"my table" = SELECT * FROM a WHERE b = 1 /* ; */;',
    "",
  ].join("\n");
  const parsed = parseSqlScript(script);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(
    parsed.statements.map(({ name, sql }) => ({ name, sql })),
    [
      {
        name: "a",
        sql: "SELECT 'x;y' AS \"semi;colon\" -- ; ignored\nFROM Sales",
      },
      { name: "my table", sql: "SELECT * FROM a WHERE b = 1 /* ; */" },
    ],
  );
  assert.equal(parsed.separators.length, 2);
  assert.deepEqual(
    parseSqlScript("SELECT 1; a = ; ; a = SELECT 2; a = SELECT 3; b == 1 'x")
      .errors,
    [
      "Unterminated string.",
      "Statement 1: expected name = <sql>.",
      "Statement 2: missing SQL after a =.",
      "Statement 3 is empty.",
      "Statement 4: a is already defined.",
      "Statement 5: a is already defined.",
      "Statement 6: expected name = <sql>.",
    ],
  );
});
