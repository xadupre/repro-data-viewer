import { spawnSync } from "node:child_process";
import { availableParallelism } from "node:os";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const cli = require.resolve("cmake-js/bin/cmake-js");
const result = spawnSync(
  process.execPath,
  [
    cli,
    "compile",
    "-d",
    "native",
    "-O",
    "native/build",
    "-p",
    String(availableParallelism()),
    ...process.argv.slice(2),
  ],
  { stdio: "inherit" },
);
process.exit(result.status ?? 1);
