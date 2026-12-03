#include <napi.h>

#include <cmath>
#include <memory>
#include <string>

#include "sql_engine.h"

namespace {

constexpr double maxSafeInteger = 9007199254740991.0;

rdv::Value toValue(const Napi::Value &value) {
  if (value.IsNull() || value.IsUndefined())
    return std::monostate{};
  if (value.IsBoolean())
    return value.As<Napi::Boolean>().Value();
  if (value.IsNumber()) {
    const double number = value.As<Napi::Number>().DoubleValue();
    if (std::trunc(number) == number && std::fabs(number) <= maxSafeInteger)
      return static_cast<std::int64_t>(number);
    return number;
  }
  if (value.IsString())
    return value.As<Napi::String>().Utf8Value();
  throw Napi::TypeError::New(value.Env(),
                             "A cell must be text, a number, a boolean or null.");
}

Napi::Value fromValue(Napi::Env env, const rdv::Value &value) {
  if (const auto *integer = std::get_if<std::int64_t>(&value)) {
    // A JavaScript number would silently round larger integers; keep the
    // exact digits as text instead.
    if (*integer > 9007199254740991LL || *integer < -9007199254740991LL)
      return Napi::String::New(env, std::to_string(*integer));
    return Napi::Number::New(env, static_cast<double>(*integer));
  }
  if (const auto *real = std::get_if<double>(&value))
    return Napi::Number::New(env, *real);
  if (const auto *text = std::get_if<std::string>(&value))
    return Napi::String::New(env, *text);
  if (const auto *boolean = std::get_if<bool>(&value))
    return Napi::Boolean::New(env, *boolean);
  return env.Null();
}

Napi::Array array(const Napi::Value &value, const char *what) {
  if (!value.IsArray())
    throw Napi::TypeError::New(value.Env(), std::string(what) + " must be an array.");
  return value.As<Napi::Array>();
}

std::string string(const Napi::Value &value, const char *what) {
  if (!value.IsString())
    throw Napi::TypeError::New(value.Env(), std::string(what) + " must be a string.");
  return value.As<Napi::String>().Utf8Value();
}

class SqlEngine : public Napi::ObjectWrap<SqlEngine> {
public:
  static Napi::Function Define(Napi::Env env) {
    return DefineClass(env, "SqlEngine",
                       {InstanceMethod<&SqlEngine::SetTable>("setTable"),
                        InstanceMethod<&SqlEngine::RemoveTable>("removeTable"),
                        InstanceMethod<&SqlEngine::Tables>("tables"),
                        InstanceMethod<&SqlEngine::Run>("run"),
                        InstanceMethod<&SqlEngine::Describe>("describe")});
  }

  explicit SqlEngine(const Napi::CallbackInfo &info)
      : Napi::ObjectWrap<SqlEngine>(info) {
    try {
      engine_ = std::make_unique<rdv::SqlEngine>();
    } catch (const std::exception &error) {
      throw Napi::Error::New(info.Env(), error.what());
    }
  }

private:
  template <typename F> auto guard(Napi::Env env, F &&action) {
    try {
      return action();
    } catch (const Napi::Error &) {
      throw;
    } catch (const std::exception &error) {
      throw Napi::Error::New(env, error.what());
    }
  }

  Napi::Value SetTable(const Napi::CallbackInfo &info) {
    const Napi::Env env = info.Env();
    const std::string name = string(info[0], "The table name");
    const Napi::Array columnArray = array(info[1], "Columns");
    const Napi::Array rowArray = array(info[2], "Rows");
    std::vector<std::string> columns;
    for (uint32_t i = 0; i < columnArray.Length(); ++i)
      columns.push_back(string(columnArray.Get(i), "A column name"));
    std::vector<std::vector<rdv::Value>> rows;
    rows.reserve(rowArray.Length());
    for (uint32_t r = 0; r < rowArray.Length(); ++r) {
      const Napi::Array cells = array(rowArray.Get(r), "A row");
      std::vector<rdv::Value> row;
      row.reserve(cells.Length());
      for (uint32_t c = 0; c < cells.Length(); ++c)
        row.push_back(toValue(cells.Get(c)));
      rows.push_back(std::move(row));
    }
    guard(env, [&] { engine_->setTable(name, columns, rows); });
    return env.Undefined();
  }

  Napi::Value RemoveTable(const Napi::CallbackInfo &info) {
    const std::string name = string(info[0], "The table name");
    guard(info.Env(), [&] { engine_->removeTable(name); });
    return info.Env().Undefined();
  }

  Napi::Value Tables(const Napi::CallbackInfo &info) {
    const Napi::Env env = info.Env();
    const auto names = guard(env, [&] { return engine_->tables(); });
    Napi::Array result = Napi::Array::New(env, names.size());
    for (uint32_t i = 0; i < names.size(); ++i)
      result.Set(i, names[i]);
    return result;
  }

  static std::vector<rdv::Statement> statements(const Napi::Value &value) {
    const Napi::Array input = array(value, "Statements");
    std::vector<rdv::Statement> result;
    for (uint32_t i = 0; i < input.Length(); ++i) {
      const Napi::Value item = input.Get(i);
      if (!item.IsObject())
        throw Napi::TypeError::New(value.Env(), "A statement must be an object.");
      const Napi::Object object = item.As<Napi::Object>();
      result.push_back({string(object.Get("name"), "A statement name"),
                        string(object.Get("sql"), "A statement SQL")});
    }
    return result;
  }

  Napi::Value Describe(const Napi::CallbackInfo &info) {
    const Napi::Env env = info.Env();
    const auto input = statements(info[0]);
    const auto described = guard(env, [&] { return engine_->describe(input); });
    Napi::Array result = Napi::Array::New(env, described.size());
    for (uint32_t i = 0; i < described.size(); ++i) {
      Napi::Array columns = Napi::Array::New(env, described[i].columns.size());
      for (uint32_t c = 0; c < described[i].columns.size(); ++c)
        columns.Set(c, described[i].columns[c]);
      Napi::Object item = Napi::Object::New(env);
      item.Set("name", described[i].name);
      item.Set("columns", columns);
      result.Set(i, item);
    }
    return result;
  }

  Napi::Value Run(const Napi::CallbackInfo &info) {
    const Napi::Env env = info.Env();
    const auto statements = SqlEngine::statements(info[0]);
    const rdv::Result result = guard(env, [&] { return engine_->run(statements); });
    Napi::Array columns = Napi::Array::New(env, result.columns.size());
    for (uint32_t i = 0; i < result.columns.size(); ++i)
      columns.Set(i, result.columns[i]);
    Napi::Array rows = Napi::Array::New(env, result.rows.size());
    for (uint32_t r = 0; r < result.rows.size(); ++r) {
      const auto &values = result.rows[r];
      Napi::Array row = Napi::Array::New(env, values.size());
      for (uint32_t c = 0; c < values.size(); ++c)
        row.Set(c, fromValue(env, values[c]));
      rows.Set(r, row);
    }
    Napi::Object output = Napi::Object::New(env);
    output.Set("columns", columns);
    output.Set("rows", rows);
    return output;
  }

  std::unique_ptr<rdv::SqlEngine> engine_;
};

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("SqlEngine", SqlEngine::Define(env));
  return exports;
}

} // namespace

NODE_API_MODULE(sqlengine, Init)
