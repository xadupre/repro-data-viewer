#include "sql_engine.h"

#include <cstdlib>
#include <functional>
#include <iostream>
#include <stdexcept>
#include <string>

namespace {

int failures = 0;

void check(bool condition, const std::string &message) {
  if (!condition) {
    std::cerr << "FAILED: " << message << '\n';
    ++failures;
  }
}

void throws(const std::function<void()> &action, const std::string &expected) {
  try {
    action();
    check(false, "expected an error containing: " + expected);
  } catch (const std::exception &error) {
    check(std::string(error.what()).find(expected) != std::string::npos,
          "error \"" + std::string(error.what()) + "\" should contain \"" +
              expected + "\"");
  }
}

using rdv::Value;

void loadSales(rdv::SqlEngine &engine) {
  engine.setTable("My Sales", {"Product", "Unit price", "Units"},
                  {{std::string("Pen"), 1.5, std::int64_t{3}},
                   {std::string("Book"), 12.0, std::int64_t{1}},
                   {std::string("Pen"), 1.5}});
}

void runsStatementsWithTemporaryTables() {
  rdv::SqlEngine engine;
  loadSales(engine);
  const auto result = engine.run(
      {{"pens", "SELECT * FROM \"My Sales\" WHERE Product = 'Pen'"},
       {"total", "SELECT Product, sum(\"Unit price\" * Units) AS revenue, "
                 "count(*) AS n, max(Units IS NULL) AS missing FROM pens "
                 "GROUP BY Product -- trailing comment"}});
  check(result.columns ==
            std::vector<std::string>{"Product", "revenue", "n", "missing"},
        "result columns");
  check(result.rows.size() == 1, "one row");
  check(std::get<std::string>(result.rows[0][0]) == "Pen", "product");
  check(std::get<double>(result.rows[0][1]) == 4.5, "revenue");
  check(std::get<std::int64_t>(result.rows[0][2]) == 2, "count");
  check(std::get<std::int64_t>(result.rows[0][3]) == 1, "padded null");
  check(engine.tables() == std::vector<std::string>{"My Sales"},
        "temporary tables are dropped");
  const auto again = engine.run({{"pens", "SELECT count(*) FROM \"My Sales\""}});
  check(std::get<std::int64_t>(again.rows[0][0]) == 3, "name can be reused");
}

void rejectsInvalidScripts() {
  rdv::SqlEngine engine;
  loadSales(engine);
  throws([&] { engine.run({}); }, "no statement");
  throws([&] { engine.run({{"a", "SELECT 1"}, {"a", "SELECT 2"}}); },
         "already defined");
  throws([&] { engine.run({{"a", "DELETE FROM \"My Sales\""}}); }, "read-only");
  throws([&] { engine.run({{"a", "SELECT 1; DROP TABLE \"My Sales\""}}); },
         "only one SQL query");
  throws([&] { engine.run({{"a", "SELECT * FROM missing"}}); },
         "Statement 1 (a): no such table: missing");
  throws([&] { engine.run({{"a", "SELECT \"Product name\" FROM \"My Sales\""}}); },
         "no such column");
  throws([&] { engine.run({{"a", "ATTACH ':memory:' AS other"}}); }, "read-only");
  throws([&] { engine.run({{"a", "SELECT 1"}, {"b", "   "}}); }, "missing SQL");
  throws([&] { engine.run({{"a", "SELECT 1"}}, 0); }, "more than 0 cells");
  check(engine.tables() == std::vector<std::string>{"My Sales"},
        "failed runs leave tables unchanged");
}

void replacesTables() {
  rdv::SqlEngine engine;
  loadSales(engine);
  engine.setTable("My Sales", {"x"}, {{true}, {Value{}}});
  const auto result = engine.run({{"a", "SELECT x FROM \"My Sales\" ORDER BY x"}});
  check(result.rows.size() == 2, "replaced rows");
  check(std::holds_alternative<std::monostate>(result.rows[0][0]), "null");
  check(std::get<std::int64_t>(result.rows[1][0]) == 1, "boolean stored as 1");
  throws([&] { engine.setTable("t", {"a", "a"}, {}); }, "duplicate column");
  engine.removeTable("My Sales");
  check(engine.tables().empty(), "removed table");
  check(rdv::quoteIdentifier("a\"b") == "\"a\"\"b\"", "quoting");
}

} // namespace

void describesColumnsWithoutRunning() {
  rdv::SqlEngine engine;
  loadSales(engine);
  const auto described = engine.describe(
      {{"pens", "SELECT Product, \"Unit price\" AS price FROM \"My Sales\""},
       {"total", "SELECT Product, sum(price) AS revenue FROM pens GROUP BY 1"},
       {"broken", "SELECT * FROM missing"},
       {"after", "SELECT 1 AS one"}});
  check(described.size() == 2, "stops at the first invalid statement");
  check(described[0].name == "pens" &&
            described[0].columns == std::vector<std::string>{"Product", "price"},
        "columns of the first statement");
  check(described[1].columns == std::vector<std::string>{"Product", "revenue"},
        "columns of a statement using a previous one");
  check(engine.tables() == std::vector<std::string>{"My Sales"},
        "temporary views are dropped");
  check(engine.describe({{"x", "DELETE FROM \"My Sales\""}}).empty(),
        "write statements are not described");
  check(engine.run({{"pens", "SELECT 1"}}).rows.size() == 1,
        "names can be reused after describe");
}

void pivotsAndAddsColumns() {
  rdv::SqlEngine engine;
  engine.setTable("sales", {"Product", "Region", "Units"},
                  {{std::string("Pen"), std::string("North"), std::int64_t{3}},
                   {std::string("Pen"), std::string("South"), std::int64_t{2}},
                   {std::string("Pen"), std::string("North"), std::int64_t{1}},
                   {std::string("Book"), std::string("South"), std::int64_t{5}}});
  const auto pivot = engine.run(
      {{"p", "pivot ( sales, Product, region, \"Units\" ) -- by region"}});
  check(pivot.columns == std::vector<std::string>{"Product", "North", "South"},
        "pivot columns");
  check(pivot.rows.size() == 2, "pivot rows");
  check(std::get<std::string>(pivot.rows[0][0]) == "Book" &&
            std::holds_alternative<std::monostate>(pivot.rows[0][1]) &&
            std::get<std::int64_t>(pivot.rows[0][2]) == 5,
        "pivot Book");
  check(std::get<std::int64_t>(pivot.rows[1][1]) == 4, "pivot sums Pen North");

  const auto counted = engine.run(
      {{"c", "PIVOT(sales, (), Region, Units, count)"}});
  check(counted.columns == std::vector<std::string>{"North", "South"} &&
            std::get<std::int64_t>(counted.rows[0][0]) == 2,
        "pivot without index counts");

  const auto added = engine.run(
      {{"a", "ADD_COLUMN(sales, \"Double units\", Units * 2)"},
       {"b", "ADD_COLUMN(a, Units, coalesce(Units, 0) + 1)"},
       {"r", "SELECT * FROM b WHERE Product = 'Book'"}});
  check(added.columns == std::vector<std::string>{"Product", "Region", "Units",
                                                  "Double units"},
        "add_column appends, then replaces in place");
  check(std::get<std::int64_t>(added.rows[0][2]) == 6 &&
            std::get<std::int64_t>(added.rows[0][3]) == 10,
        "add_column values");

  const auto described = engine.describe(
      {{"p", "PIVOT(sales, Product, Region, Units, max)"},
       {"q", "ADD_COLUMN(p, total, North + South)"}});
  check(described.size() == 2 &&
            described[1].columns ==
                std::vector<std::string>{"Product", "North", "South", "total"},
        "describe translates functions");

  throws([&] { engine.run({{"x", "PIVOT(sales, Product, Region)"}}); },
         "Statement 1 (x): PIVOT expects");
  throws([&] { engine.run({{"x", "PIVOT(sales, Product, Zone, Units)"}}); },
         "sales has no column Zone");
  throws([&] { engine.run({{"x", "PIVOT(sales, Product, Region, Units, median)"}}); },
         "unknown aggregate median");
  throws([&] { engine.run({{"x", "PIVOT(nowhere, a, b, c)"}}); },
         "no table, sheet or variable named nowhere");
  throws([&] { engine.run({{"x", "ADD_COLUMN(sales, n)"}}); },
         "ADD_COLUMN expects");
  throws([&] { engine.run({{"x", "ADD_COLUMN(sales, n, 1) WHERE 1"}}); },
         "must be the whole statement");
  throws([&] { engine.run({{"x", "ADD_COLUMN(sales, n, missing + 1)"}}); },
         "no such column: missing");
  check(engine.tables() == std::vector<std::string>{"sales"}, "no leftovers");
}

int main() {
  pivotsAndAddsColumns();
  describesColumnsWithoutRunning();
  runsStatementsWithTemporaryTables();
  rejectsInvalidScripts();
  replacesTables();
  if (failures)
    std::cerr << failures << " failure(s)\n";
  else
    std::cout << "all tests passed\n";
  return failures ? EXIT_FAILURE : EXIT_SUCCESS;
}
