#include "sql_engine.h"

#include <sqlite3.h>

#include <cctype>
#include <memory>
#include <stdexcept>
#include <unordered_set>

namespace rdv {
namespace {

bool simpleName(const std::string &name) {
  if (name.empty() || std::isdigit(static_cast<unsigned char>(name[0])))
    return false;
  for (unsigned char c : name)
    if (!std::isalnum(c) && c != '_')
      return false;
  return true;
}

std::string displayName(const std::string &name) {
  return simpleName(name) ? name : quoteIdentifier(name);
}

std::string label(std::size_t index, const Statement &statement) {
  return "Statement " + std::to_string(index + 1) + " (" +
         displayName(statement.name) + ")";
}

void bind(sqlite3_stmt *statement, int index, const Value &value) {
  int code = SQLITE_OK;
  if (std::holds_alternative<std::monostate>(value))
    code = sqlite3_bind_null(statement, index);
  else if (const auto *integer = std::get_if<std::int64_t>(&value))
    code = sqlite3_bind_int64(statement, index, *integer);
  else if (const auto *real = std::get_if<double>(&value))
    code = sqlite3_bind_double(statement, index, *real);
  else if (const auto *text = std::get_if<std::string>(&value))
    code = sqlite3_bind_text(statement, index, text->data(),
                             static_cast<int>(text->size()), SQLITE_TRANSIENT);
  else
    code = sqlite3_bind_int(statement, index, std::get<bool>(value) ? 1 : 0);
  if (code != SQLITE_OK)
    throw std::runtime_error(sqlite3_errstr(code));
}

Value column(sqlite3_stmt *statement, int index) {
  switch (sqlite3_column_type(statement, index)) {
  case SQLITE_INTEGER:
    return static_cast<std::int64_t>(sqlite3_column_int64(statement, index));
  case SQLITE_FLOAT:
    return sqlite3_column_double(statement, index);
  case SQLITE_NULL:
    return std::monostate{};
  default: {
    const auto *text =
        reinterpret_cast<const char *>(sqlite3_column_text(statement, index));
    return std::string(text ? text : "",
                       static_cast<std::size_t>(sqlite3_column_bytes(statement, index)));
  }
  }
}

} // namespace

void SqlEngine::Finalize::operator()(sqlite3_stmt *statement) const {
  sqlite3_finalize(statement);
}

std::string quoteIdentifier(const std::string &name) {
  std::string quoted = "\"";
  for (char c : name) {
    if (c == '"')
      quoted += '"';
    quoted += c;
  }
  return quoted + '"';
}

SqlEngine::SqlEngine() {
  if (sqlite3_open_v2(":memory:", &db_, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE,
                      nullptr) != SQLITE_OK) {
    std::string message = db_ ? sqlite3_errmsg(db_) : "out of memory";
    sqlite3_close(db_);
    throw std::runtime_error("Cannot open SQLite: " + message);
  }
  sqlite3_db_config(db_, SQLITE_DBCONFIG_DEFENSIVE, 1, nullptr);
  sqlite3_db_config(db_, SQLITE_DBCONFIG_ENABLE_TRIGGER, 0, nullptr);
  sqlite3_db_config(db_, SQLITE_DBCONFIG_ENABLE_VIEW, 1, nullptr);
}

SqlEngine::~SqlEngine() { sqlite3_close(db_); }

void SqlEngine::exec(const std::string &sql) {
  char *error = nullptr;
  if (sqlite3_exec(db_, sql.c_str(), nullptr, nullptr, &error) != SQLITE_OK) {
    std::string message = error ? error : sqlite3_errmsg(db_);
    sqlite3_free(error);
    throw std::runtime_error(message);
  }
}

void SqlEngine::setTable(const std::string &name,
                         const std::vector<std::string> &columns,
                         const std::vector<std::vector<Value>> &rows) {
  const std::string table = "main." + quoteIdentifier(name);
  exec("SAVEPOINT set_table");
  try {
    exec("DROP TABLE IF EXISTS " + table);
    if (!columns.empty()) {
      std::string create = "CREATE TABLE " + table + " (";
      std::string insert = "INSERT INTO " + table + " VALUES (";
      for (std::size_t i = 0; i < columns.size(); ++i) {
        create += (i ? ", " : "") + quoteIdentifier(columns[i]);
        insert += i ? ", ?" : "?";
      }
      exec(create + ")");
      sqlite3_stmt *raw = nullptr;
      if (sqlite3_prepare_v2(db_, (insert + ")").c_str(), -1, &raw, nullptr) !=
          SQLITE_OK)
        throw std::runtime_error(sqlite3_errmsg(db_));
      StatementPtr statement(raw);
      const Value empty;
      for (const auto &row : rows) {
        for (std::size_t i = 0; i < columns.size(); ++i)
          bind(raw, static_cast<int>(i + 1), i < row.size() ? row[i] : empty);
        if (sqlite3_step(raw) != SQLITE_DONE)
          throw std::runtime_error(sqlite3_errmsg(db_));
        sqlite3_reset(raw);
      }
    }
    exec("RELEASE set_table");
  } catch (const std::exception &error) {
    exec("ROLLBACK TO set_table");
    exec("RELEASE set_table");
    throw std::runtime_error("Table " + displayName(name) + ": " + error.what());
  }
}

void SqlEngine::removeTable(const std::string &name) {
  exec("DROP TABLE IF EXISTS main." + quoteIdentifier(name));
}

std::vector<std::string> SqlEngine::tables() const {
  std::vector<std::string> names;
  sqlite3_stmt *raw = nullptr;
  if (sqlite3_prepare_v2(db_,
                         "SELECT name FROM main.sqlite_schema WHERE type = 'table' "
                         "ORDER BY name",
                         -1, &raw, nullptr) != SQLITE_OK)
    throw std::runtime_error(sqlite3_errmsg(db_));
  StatementPtr statement(raw);
  while (sqlite3_step(raw) == SQLITE_ROW)
    names.push_back(reinterpret_cast<const char *>(sqlite3_column_text(raw, 0)));
  return names;
}

SqlEngine::StatementPtr SqlEngine::prepareQuery(const std::string &where,
                                     const std::string &sql) {
  const char *tail = nullptr;
  sqlite3_stmt *raw = nullptr;
  if (sqlite3_prepare_v2(db_, sql.c_str(), static_cast<int>(sql.size()), &raw,
                         &tail) != SQLITE_OK)
    throw std::runtime_error(where + ": " + sqlite3_errmsg(db_));
  StatementPtr statement(raw);
  if (!raw)
    throw std::runtime_error(where + ": missing SQL.");
  const char *end = sql.c_str() + sql.size();
  while (tail && tail < end) {
    sqlite3_stmt *extra = nullptr;
    const char *next = nullptr;
    if (sqlite3_prepare_v2(db_, tail, static_cast<int>(end - tail), &extra,
                           &next) != SQLITE_OK ||
        extra) {
      sqlite3_finalize(extra);
      throw std::runtime_error(where + ": only one SQL query is allowed.");
    }
    if (next == tail)
      break;
    tail = next;
  }
  if (!sqlite3_stmt_readonly(raw) || sqlite3_column_count(raw) == 0)
    throw std::runtime_error(where + ": must be a read-only query returning rows.");
  return statement;
}

std::vector<Description>
SqlEngine::describe(const std::vector<Statement> &statements) {
  std::vector<Description> descriptions;
  std::vector<std::string> created;
  struct Cleanup {
    sqlite3 *db;
    std::vector<std::string> &created;
    ~Cleanup() {
      for (const auto &name : created)
        sqlite3_exec(db, ("DROP VIEW IF EXISTS temp." + quoteIdentifier(name)).c_str(),
                     nullptr, nullptr, nullptr);
    }
  } cleanup{db_, created};
  std::unordered_set<std::string> names;
  for (std::size_t i = 0; i < statements.size(); ++i) {
    const Statement &current = statements[i];
    if (current.name.empty() || !names.insert(current.name).second)
      break;
    try {
      StatementPtr statement = prepareQuery(label(i, current), current.sql);
      Description description{current.name, {}};
      const int count = sqlite3_column_count(statement.get());
      for (int c = 0; c < count; ++c) {
        const char *name = sqlite3_column_name(statement.get(), c);
        description.columns.emplace_back(name ? name : "");
      }
      statement.reset();
      descriptions.push_back(std::move(description));
      if (i + 1 == statements.size())
        break;
      // A view gives later statements the columns without running the query.
      exec("CREATE TEMP VIEW " + quoteIdentifier(current.name) + " AS " +
           current.sql + "\n");
      created.push_back(current.name);
    } catch (const std::exception &) {
      break;
    }
  }
  return descriptions;
}

Result SqlEngine::run(const std::vector<Statement> &statements,
                      std::size_t maxCells) {
  if (statements.empty())
    throw std::runtime_error("The script has no statement.");
  std::unordered_set<std::string> names;
  for (std::size_t i = 0; i < statements.size(); ++i) {
    if (statements[i].name.empty())
      throw std::runtime_error("Statement " + std::to_string(i + 1) +
                               ": the name is empty.");
    if (!names.insert(statements[i].name).second)
      throw std::runtime_error(label(i, statements[i]) + ": already defined.");
  }

  std::vector<std::string> created;
  struct Cleanup {
    SqlEngine &engine;
    std::vector<std::string> &created;
    ~Cleanup() {
      for (const auto &name : created)
        sqlite3_exec(engine.db_, ("DROP TABLE IF EXISTS temp." + quoteIdentifier(name)).c_str(),
                     nullptr, nullptr, nullptr);
    }
  } cleanup{*this, created};

  for (std::size_t i = 0; i < statements.size(); ++i) {
    const Statement &current = statements[i];
    const std::string where = label(i, current);
    StatementPtr statement = prepareQuery(where, current.sql);
    sqlite3_stmt *raw = statement.get();

    if (i + 1 < statements.size()) {
      statement.reset();
      try {
        exec("CREATE TEMP TABLE " + quoteIdentifier(current.name) + " AS " +
             current.sql + "\n");
      } catch (const std::exception &error) {
        throw std::runtime_error(where + ": " + error.what());
      }
      created.push_back(current.name);
      continue;
    }

    Result result;
    const int count = sqlite3_column_count(raw);
    for (int c = 0; c < count; ++c) {
      const char *name = sqlite3_column_name(raw, c);
      result.columns.emplace_back(name ? name : "");
    }
    int code;
    while ((code = sqlite3_step(raw)) == SQLITE_ROW) {
      if ((result.rows.size() + 1) * static_cast<std::size_t>(count) > maxCells)
        throw std::runtime_error(where + ": the result has more than " +
                                 std::to_string(maxCells) + " cells.");
      std::vector<Value> row;
      row.reserve(static_cast<std::size_t>(count));
      for (int c = 0; c < count; ++c)
        row.push_back(column(raw, c));
      result.rows.push_back(std::move(row));
    }
    if (code != SQLITE_DONE)
      throw std::runtime_error(where + ": " + sqlite3_errmsg(db_));
    return result;
  }
  throw std::logic_error("unreachable");
}

} // namespace rdv
