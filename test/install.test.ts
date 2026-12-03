import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";

const root = path.resolve(__dirname, "../..");
const unixOnly = { skip: process.platform === "win32" };

function runInstaller(legacy: boolean, failInstall = false) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "reprodataviewer-install-"),
  );
  try {
    const log = path.join(directory, "code.log");
    fs.writeFileSync(path.join(directory, "npm"), "#!/bin/sh\nexit 0\n", {
      mode: 0o755,
    });
    fs.writeFileSync(
      path.join(directory, "code"),
      `#!/bin/sh
printf '%s\\n' "$*" >> "$CODE_LOG"
case "$1" in
  --install-extension) [ "$FAIL_INSTALL" = 0 ] ;;
  --list-extensions)
    printf '%s\\n' 'some.other-extension'
    if [ "$LEGACY_INSTALLED" = 1 ]; then
      printf '%s\\n' 'xadupre.reproducible-data-viewer'
    fi
    ;;
  --uninstall-extension) exit 0 ;;
  *) exit 2 ;;
esac
`,
      { mode: 0o755 },
    );
    const result = spawnSync("bash", [path.join(root, "install.sh")], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${directory}${path.delimiter}${process.env.PATH ?? ""}`,
        CODE_LOG: log,
        LEGACY_INSTALLED: legacy ? "1" : "0",
        FAIL_INSTALL: failInstall ? "1" : "0",
      },
    });
    if (result.error) throw result.error;
    return {
      status: result.status,
      stderr: result.stderr,
      calls: fs.readFileSync(log, "utf8").trim().split("\n"),
    };
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test(
  "replaces the old extension after installing the new one",
  unixOnly,
  () => {
    const result = runInstaller(true);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.calls, [
      `--install-extension ${path.join(root, "reprodataviewer-0.1.0.vsix")} --force`,
      "--list-extensions",
      "--uninstall-extension xadupre.reproducible-data-viewer",
    ]);
  },
);

test(
  "does not uninstall an absent extension or after installation fails",
  unixOnly,
  () => {
    const absent = runInstaller(false);
    assert.equal(absent.status, 0, absent.stderr);
    assert.equal(absent.calls.length, 2);

    const failed = runInstaller(true, true);
    assert.notEqual(failed.status, 0);
    assert.equal(failed.calls.length, 1);
  },
);
