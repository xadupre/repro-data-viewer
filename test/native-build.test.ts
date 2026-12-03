import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import * as path from "node:path";
import test from "node:test";

test("cmake-js uses bundled Node-API headers without downloading a runtime", () => {
  const requireFromCmake = createRequire(
    require.resolve("cmake-js/package.json"),
  );
  const headers = requireFromCmake("node-api-headers") as {
    include_dir: string;
  };
  const output = execFileSync(
    process.execPath,
    [
      require.resolve("cmake-js/bin/cmake-js"),
      "print-cmakejs-include",
      "--directory",
      path.join(process.cwd(), "native"),
      "--runtime-version",
      "999.0.0",
      "--log-level",
      "error",
    ],
    { encoding: "utf8", timeout: 30_000 },
  );
  assert.ok(output.trim().split(";").includes(headers.include_dir));
});
