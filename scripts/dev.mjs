// Cross-platform launcher for Wrangler dev. On Windows, workerd may fail if
// the inherited TEMP/TMP is not writable by its sandboxed child process; keep
// the local runtime scratch directory in the ignored .wrangler folder there.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = { ...process.env };
if (process.platform === "win32") {
  const localTmp = path.join(root, ".wrangler", "tmp");
  try {
    fs.mkdirSync(localTmp, { recursive: true });
    env.TEMP = localTmp;
    env.TMP = localTmp;
  } catch (error) {
    console.warn(`Could not prepare ${localTmp}; using inherited TEMP/TMP: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const wrangler = path.join(root, "node_modules", "wrangler", "bin", "wrangler.js");
const child = spawn(process.execPath, [wrangler, "dev", ...process.argv.slice(2)], {
  cwd: root,
  env,
  stdio: "inherit",
});
child.on("error", (error) => {
  console.error(`Unable to start Wrangler: ${error.message}`);
  process.exitCode = 1;
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exitCode = code ?? 1;
});
