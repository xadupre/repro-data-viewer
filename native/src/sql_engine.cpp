#include "sql_engine.h"

#include <sqlite3.h>

#include <cctype>
#include <cstdio>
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


// Viewer functions: PIVOT(...) and ADD_COLUMN(...) are translated into SQL.

std::size_t skipSpace(const std::string &text, std::size_t i) {
  while (i < text.size()) {
    if (std::isspace(static_cast<unsigned char>(text[i]))) {
      ++i;
    } else if (text.compare(i, 2, "--") == 0) {
      const auto end = text.find('\n', i);
      i = end == std::string::npos ? text.size() : end + 1;
    } else if (text.compare(i, 2, "/*") == 0) {
      const auto end = text.find("*/", i + 2);
      i = end == std::string::npos ? text.size() : end + 2;
    } else {
      break;
    }
  }
  return i;
}

/** Index after the quoted token starting at `i`. */
std::size_t skipQuoted(const std::string &text, std::size_t i) {
  const char close = text[i] == '[' ? ']' : text[i];
  for (++i; i < text.size(); ++i)
    if (text[i] == close) {
      if (close != ']' && i + 1 < text.size() && text[i + 1] == close)
        ++i;
      else
        return i + 1;
    }
  return text.size();
}

bool isQuote(char c) { return c == '\'' || c == '"' || c == '`' || c == '['; }

/** Splits on top-level commas, outside quotes, comments and parentheses. */
std::vector<std::string> splitArguments(const std::string &text) {
  std::vector<std::string> parts;
  std::string current;
  int depth = 0;
  std::size_t i = 0;
  while (i < text.size()) {
    const std::size_t next = skipSpace(text, i);
    if (next != i) {
      current += ' ';
      i = next;
      continue;
    }
    const char c = text[i];
    if (isQuote(c)) {
      const std::size_t end = skipQuoted(text, i);
      current += text.substr(i, end - i);
      i = end;
      continue;
    }
    if (c == '(')
      ++depth;
    else if (c == ')')
      --depth;
    if (c == ',' && depth == 0) {
      parts.push_back(current);
      current.clear();
    } else {
      current += c;
    }
    ++i;
  }
  parts.push_back(current);
  for (auto &part : parts) {
    const auto first = part.find_first_not_of(' ');
    const auto last = part.find_last_not_of(' ');
    part = first == std::string::npos ? "" : part.substr(first, last - first + 1);
  }
  return parts;
}

/** A plain or double-quoted name. */
std::string parseName(const std::string &function, const std::string &text,
                      const char *what) {
  if (text.size() >= 2 && text.front() == '"' && text.back() == '"' &&
      skipQuoted(text, 0) == text.size()) {
    std::string name;
    for (std::size_t i = 1; i + 1 < text.size(); ++i) {
      name += text[i];
      if (text[i] == '"')
        ++i;
    }
    if (!name.empty())
      return name;
  } else if (simpleName(text)) {
    return text;
  }
  throw std::runtime_error(function + ": " + what + " must be a name, not \"" +
                           text + "\".");
}

std::string lower(std::string text) {
  for (auto &c : text)
    c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
  return text;
}

std::string literal(const Value &value) {
  if (const auto *integer = std::get_if<std::int64_t>(&value))
    return std::to_string(*integer);
  if (const auto *real = std::get_if<double>(&value)) {
    char buffer[32];
    std::snprintf(buffer, sizeof(buffer), "%.17g", *real);
    return buffer;
  }
  if (const auto *text = std::get_if<std::string>(&value)) {
    std::string quoted = "'";
    for (char c : *text) {
      if (c == '\'')
        quoted += '\'';
      quoted += c;
    }
    return quoted + '\'';
  }
  return "NULL";
}

std::string header(const Value &value) {
  if (const auto *integer = std::get_if<std::int64_t>(&value))
    return std::to_string(*integer);
  if (const auto *real = std::get_if<double>(&value)) {
    char buffer[32];
    std::snprintf(buffer, sizeof(buffer), "%.15g", *real);
    return buffer;
  }
  if (const auto *text = std::get_if<std::string>(&value))
    return text->empty() ? "(empty)" : *text;
  return "(null)";
}

constexpr std::size_t maxPivotColumns = 1000;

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

std::vector<std::string> SqlEngine::columnsOf(const std::string &function,
                                             const std::string &source) {
  sqlite3_stmt *raw = nullptr;
  if (sqlite3_prepare_v2(db_, ("SELECT * FROM " + quoteIdentifier(source)).c_str(),
                         -1, &raw, nullptr) != SQLITE_OK) {
    sqlite3_finalize(raw);
    throw std::runtime_error(function + ": no table, sheet or variable named " +
                             displayName(source) + ".");
  }
  StatementPtr statement(raw);
  std::vector<std::string> columns;
  for (int c = 0; c < sqlite3_column_count(raw); ++c) {
    const char *name = sqlite3_column_name(raw, c);
    columns.emplace_back(name ? name : "");
  }
  return columns;
}

std::string SqlEngine::translate(const std::string &sql) {
  std::size_t i = skipSpace(sql, 0);
  std::size_t end = i;
  while (end < sql.size() &&
         (std::isalnum(static_cast<unsigned char>(sql[end])) || sql[end] == '_'))
    ++end;
  const std::string word = lower(sql.substr(i, end - i));
  const std::string function =
      word == "pivot" ? "PIVOT" : word == "add_column" ? "ADD_COLUMN" : "";
  if (function.empty())
    return sql;
  i = skipSpace(sql, end);
  if (i >= sql.size() || sql[i] != '(')
    return sql;
  // Find the closing parenthesis of the call.
  int depth = 0;
  std::size_t close = std::string::npos;
  for (std::size_t j = i; j < sql.size();) {
    const std::size_t next = skipSpace(sql, j);
    if (next != j) {
      j = next;
      continue;
    }
    if (isQuote(sql[j])) {
      j = skipQuoted(sql, j);
      continue;
    }
    if (sql[j] == '(')
      ++depth;
    else if (sql[j] == ')' && --depth == 0) {
      close = j;
      break;
    }
    ++j;
  }
  if (close == std::string::npos)
    throw std::runtime_error(function + ": missing closing parenthesis.");
  if (skipSpace(sql, close + 1) != sql.size())
    throw std::runtime_error(function + "(...) must be the whole statement.");
  const auto args = splitArguments(sql.substr(i + 1, close - i - 1));
  const auto find = [&](const std::vector<std::string> &columns,
                        const std::string &source, const std::string &name) {
    for (const auto &column : columns)
      if (lower(column) == lower(name))
        return column;
    throw std::runtime_error(function + ": " + displayName(source) +
                             " has no column " + displayName(name) + ".");
  };

  if (function == "ADD_COLUMN") {
    if (args.size() < 3 || args[2].empty())
      throw std::runtime_error(
          "ADD_COLUMN expects (source, new_column, formula).");
    const std::string source = parseName(function, args[0], "the source");
    const std::string name = parseName(function, args[1], "the new column");
    std::string formula = args[2];
    for (std::size_t k = 3; k < args.size(); ++k)
      formula += ", " + args[k];
    std::string select;
    bool replaced = false;
    for (const auto &column : columnsOf(function, source)) {
      select += select.empty() ? "" : ", ";
      if (lower(column) == lower(name)) {
        select += "(" + formula + "\n) AS " + quoteIdentifier(name);
        replaced = true;
      } else {
        select += quoteIdentifier(column);
      }
    }
    if (!replaced)
      select += (select.empty() ? "" : ", ") + ("(" + formula + "\n) AS ") +
                quoteIdentifier(name);
    return "SELECT " + select + " FROM " + quoteIdentifier(source);
  }

  if (args.size() < 4 || args.size() > 5)
    throw std::runtime_error(
        "PIVOT expects (source, index, columns, values[, aggregate]).");
  const std::string source = parseName(function, args[0], "the source");
  const auto columns = columnsOf(function, source);
  std::vector<std::string> index;
  if (!args[1].empty() && args[1].front() == '(' && args[1].back() == ')') {
    for (const auto &item : splitArguments(args[1].substr(1, args[1].size() - 2)))
      if (!item.empty())
        index.push_back(find(columns, source, parseName(function, item, "an index column")));
  } else {
    index.push_back(find(columns, source, parseName(function, args[1], "the index")));
  }
  const std::string pivot =
      find(columns, source, parseName(function, args[2], "the columns argument"));
  const std::string values =
      find(columns, source, parseName(function, args[3], "the values argument"));
  std::string aggregate = args.size() == 5 ? lower(args[4]) : "sum";
  if (aggregate == "mean")
    aggregate = "avg";
  if (aggregate != "sum" && aggregate != "avg" && aggregate != "count" &&
      aggregate != "min" && aggregate != "max" && aggregate != "total")
    throw std::runtime_error("PIVOT: unknown aggregate " + args[4] +
                             "; use sum, avg, count, min or max.");

  sqlite3_stmt *raw = nullptr;
  const std::string distinct = "SELECT DISTINCT " + quoteIdentifier(pivot) +
                               " FROM " + quoteIdentifier(source) + " ORDER BY 1";
  if (sqlite3_prepare_v2(db_, distinct.c_str(), -1, &raw, nullptr) != SQLITE_OK) {
    sqlite3_finalize(raw);
    throw std::runtime_error(std::string("PIVOT: ") + sqlite3_errmsg(db_));
  }
  StatementPtr statement(raw);
  std::vector<Value> keys;
  int code;
  while ((code = sqlite3_step(raw)) == SQLITE_ROW) {
    if (keys.size() == maxPivotColumns)
      throw std::runtime_error("PIVOT: " + displayName(pivot) + " has more than " +
                               std::to_string(maxPivotColumns) + " distinct values.");
    keys.push_back(column(raw, 0));
  }
  if (code != SQLITE_DONE)
    throw std::runtime_error(std::string("PIVOT: ") + sqlite3_errmsg(db_));

  std::string select;
  std::unordered_set<std::string> used;
  for (const auto &name : index) {
    select += (select.empty() ? "" : ", ") + quoteIdentifier(name);
    used.insert(lower(name));
  }
  for (const auto &key : keys) {
    std::string name = header(key);
    for (int n = 2; used.count(lower(name)); ++n)
      name = header(key) + " (" + std::to_string(n) + ")";
    used.insert(lower(name));
    select += (select.empty() ? "" : ", ") + aggregate + "(CASE WHEN " +
              quoteIdentifier(pivot) + " IS " + literal(key) + " THEN " +
              quoteIdentifier(values) + " END) AS " + quoteIdentifier(name);
  }
  if (select.empty())
    select = "NULL AS " + quoteIdentifier("(empty)");
  std::string groups;
  for (const auto &name : index)
    groups += (groups.empty() ? "" : ", ") + quoteIdentifier(name);
  return "SELECT " + select + " FROM " + quoteIdentifier(source) +
         (groups.empty() ? "" : " GROUP BY " + groups + " ORDER BY " + groups);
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
      const std::string sql = translate(current.sql);
      StatementPtr statement = prepareQuery(label(i, current), sql);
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
      exec("CREATE TEMP VIEW " + quoteIdentifier(current.name) + " AS " + sql +
           "\n");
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
    std::string sql;
    try {
      sql = translate(current.sql);
    } catch (const std::exception &error) {
      throw std::runtime_error(where + ": " + error.what());
    }
    StatementPtr statement = prepareQuery(where, sql);
    sqlite3_stmt *raw = statement.get();

    if (i + 1 < statements.size()) {
      statement.reset();
      try {
        exec("CREATE TEMP TABLE " + quoteIdentifier(current.name) + " AS " +
             sql + "\n");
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
