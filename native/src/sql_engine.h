#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <variant>
#include <vector>

struct sqlite3;

namespace rdv {

/** A cell value: null, integer, real, text or boolean (stored as 0/1). */
using Value = std::variant<std::monostate, std::int64_t, double, std::string, bool>;

/** One `name = <sql>` statement of a script. */
struct Statement {
  std::string name;
  std::string sql;
};

struct Result {
  std::vector<std::string> columns;
  std::vector<std::vector<Value>> rows;
};

/** Quotes an SQL identifier with double quotes. */
std::string quoteIdentifier(const std::string &name);

/**
 * In-memory SQLite database holding the viewer tables. Scripts only run
 * read-only queries; intermediate results are temporary tables dropped after
 * each run.
 */
class SqlEngine {
public:
  SqlEngine();
  ~SqlEngine();
  SqlEngine(const SqlEngine &) = delete;
  SqlEngine &operator=(const SqlEngine &) = delete;

  /** Replaces a table; rows shorter than `columns` are padded with nulls. */
  void setTable(const std::string &name, const std::vector<std::string> &columns,
                const std::vector<std::vector<Value>> &rows);
  void removeTable(const std::string &name);
  std::vector<std::string> tables() const;

  /**
   * Runs the statements in order. Each one must be a single read-only query.
   * Every statement but the last is stored in a temporary table named after
   * it; the result is the last statement.
   */
  Result run(const std::vector<Statement> &statements,
             std::size_t maxCells = 20'000'000);

private:
  void exec(const std::string &sql);
  sqlite3 *db_ = nullptr;
};

} // namespace rdv
