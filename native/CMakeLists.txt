cmake_minimum_required(VERSION 3.20)
project(reprodataviewer_sql LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

include(FetchContent)
FetchContent_Declare(
  sqlite3
  URL https://www.sqlite.org/2026/sqlite-amalgamation-3540100.zip
  URL_HASH SHA3_256=92281c86e2957f9b9305890f9ac04204caa7b677cc868dc326d942689df28e30
  DOWNLOAD_EXTRACT_TIMESTAMP TRUE)
FetchContent_MakeAvailable(sqlite3)

add_library(sqlite3_static STATIC ${sqlite3_SOURCE_DIR}/sqlite3.c)
target_include_directories(sqlite3_static PUBLIC ${sqlite3_SOURCE_DIR})
# Double-quoted strings are identifiers only, and extensions cannot be loaded.
target_compile_definitions(
  sqlite3_static
  PUBLIC SQLITE_DQS=0 SQLITE_OMIT_LOAD_EXTENSION=1 SQLITE_THREADSAFE=0
         SQLITE_DEFAULT_MEMSTATUS=0)

add_library(sql_engine STATIC src/sql_engine.cpp)
target_include_directories(sql_engine PUBLIC src)
target_link_libraries(sql_engine PUBLIC sqlite3_static)

if(CMAKE_JS_VERSION)
  execute_process(
    COMMAND node -p "require('node-addon-api').include_dir"
    WORKING_DIRECTORY ${CMAKE_CURRENT_SOURCE_DIR}/..
    OUTPUT_VARIABLE NODE_ADDON_API_DIR
    OUTPUT_STRIP_TRAILING_WHITESPACE COMMAND_ERROR_IS_FATAL ANY)
  get_filename_component(NODE_ADDON_API_DIR ${NODE_ADDON_API_DIR} ABSOLUTE
                         BASE_DIR ${CMAKE_CURRENT_SOURCE_DIR}/..)
  add_library(sqlengine SHARED src/addon.cpp ${CMAKE_JS_SRC})
  set_target_properties(sqlengine PROPERTIES PREFIX "" SUFFIX ".node")
  target_include_directories(sqlengine PRIVATE ${CMAKE_JS_INC}
                                               ${NODE_ADDON_API_DIR})
  target_compile_definitions(sqlengine PRIVATE NAPI_VERSION=8
                                               NAPI_CPP_EXCEPTIONS)
  target_link_libraries(sqlengine PRIVATE sql_engine ${CMAKE_JS_LIB})
  if(MSVC AND CMAKE_JS_NODELIB_DEF AND CMAKE_JS_NODELIB_TARGET)
    execute_process(COMMAND ${CMAKE_AR} /def:${CMAKE_JS_NODELIB_DEF}
                            /out:${CMAKE_JS_NODELIB_TARGET} ${CMAKE_STATIC_LINKER_FLAGS})
  endif()
else()
  enable_testing()
  add_executable(sql_engine_test test/sql_engine_test.cpp)
  target_link_libraries(sql_engine_test PRIVATE sql_engine)
  add_test(NAME sql_engine_test COMMAND sql_engine_test)
endif()
