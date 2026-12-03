import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";

const root = path.resolve(__dirname, "../..");

test("@ and name. open completion lists in the SQL input", async () => {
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
        describe: (sql: string) => void,
      ) => {
        setTables: (tables: unknown) => void;
        setVariables: (sql: string, variables: unknown) => void;
      };
    }
  ).createSqlEditor(input, list, document.getElementById("error")!, (sql) =>
    described.push(sql),
  );
  const described: string[] = [];
  editor.setTables([
    { name: "Sales", kind: "sheet", columns: ["Product", "Units"] },
    { name: "My result", kind: "table", columns: ['Unit "price"', "Total"] },
  ]);
  const type = (text: string) => {
    input.setRangeText(text, input.selectionStart, input.selectionEnd, "end");
    input.dispatchEvent(new window.Event("input"));
  };
  const key = (name: string) =>
    input.dispatchEvent(new window.KeyboardEvent("keydown", { key: name }));
  const options = () =>
    [...list.children].map(
      (item) => (item.querySelector(".sql-label") ?? item).textContent,
    );
  const kinds = () =>
    [...list.querySelectorAll(".sql-kind")].map((item) => item.textContent);

  type("SELECT a@");
  assert.equal(list.hidden, true);
  input.value = "";
  type("SELECT @");
  assert.equal(list.hidden, false);
  assert.deepEqual(options(), [
    "Sales",
    '"My result"',
    "PIVOT(",
    "ADD_COLUMN(",
    "Sales.Product",
    "Sales.Units",
    '"My result"."Unit ""price"""',
    '"My result".Total',
  ]);
  assert.deepEqual(kinds().slice(0, 5), ["S", "T", "ƒ", "ƒ", "C"]);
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
  assert.deepEqual(options().slice(0, 4), ["t", "u", '"my-t"', "Sales"]);
  type("my-t");
  assert.deepEqual(options(), ['"my-t"']);
  key("Enter");
  assert.match(input.value, /FROM "my-t"$/);

  input.value = "";
  type("t = SELECT 1 AS one, 2 AS two;\nu = SELECT * FROM t WHERE t.");
  assert.equal(list.hidden, false);
  assert.deepEqual(options(), ["No match."]);
  editor.setVariables(input.value, [
    { name: "t", columns: ["one", "two"] },
    { name: "u", columns: ["one"] },
  ]);
  assert.deepEqual(options(), ["one", "two"]);
  type("tw");
  key("Enter");
  assert.match(input.value, /WHERE t\.two$/);
  type(' AND "My result".');
  assert.deepEqual(options(), ['"Unit ""price"""', "Total"]);
  type("To");
  key("Tab");
  assert.match(input.value, /AND "My result"\.Total$/);
  type(" AND x.");
  assert.equal(list.hidden, true);
  type(" + @t");
  assert.deepEqual(options(), ["t", "t.one", "t.two", '"My result".Total']);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(described.at(-1), input.value);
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

test("tokenizes SQL for highlighting", () => {
  const { tokenizeSql } = createRequire(__filename)(
    "../../media/sql-editor.js",
  ) as {
    tokenizeSql: (text: string) => { type: string; text: string }[];
  };
  const tokens = tokenizeSql(
    'p = pivot("My t", x, 1.5) -- a;b\n;"q r" = SELECT \'a;b\' FROM p /* c */',
  ).filter((token) => token.type !== "space");
  assert.deepEqual(
    tokens.map(({ type, text }) => `${type}:${text}`),
    [
      "name:p",
      "punct:=",
      "function:pivot",
      "punct:(",
      'quoted:"My t"',
      "punct:,",
      "identifier:x",
      "punct:,",
      "number:1.5",
      "punct:)",
      "comment:-- a;b",
      "separator:;",
      'name:"q r"',
      "punct:=",
      "keyword:SELECT",
      "string:'a;b'",
      "keyword:FROM",
      "identifier:p",
      "comment:/* c */",
    ],
  );
});
