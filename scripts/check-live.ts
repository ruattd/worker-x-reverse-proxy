import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { renderMarkdown, runCapabilityChecks } from "./lib/guest-probe";

function argument(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value && !value.startsWith("--") ? value : fallback;
}

const reportPath = path.resolve(argument("--report", ".artifacts/live-report.json"));
const summaryPath = path.resolve(argument("--summary", ".artifacts/live-summary.md"));

let exitCode = 1;
try {
  const report = await runCapabilityChecks({ webBearer: process.env.X_WEB_BEARER?.trim() || undefined });
  const markdown = renderMarkdown(report);
  for (const output of [reportPath, summaryPath]) fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  fs.writeFileSync(summaryPath, markdown, "utf8");
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown, "utf8");
  process.stdout.write(`${markdown}\nJSON report: ${reportPath}\nMarkdown summary: ${summaryPath}\n`);
  exitCode = report.overall === "pass" ? 0 : 1;
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  const fallback = `# X guest REST API capability report\n\n❌ The capability check itself failed: ${message}\n`;
  fs.mkdirSync(path.dirname(summaryPath), { recursive: true });
  fs.writeFileSync(summaryPath, fallback, "utf8");
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, fallback, "utf8");
  console.error(`Capability check failed: ${message}`);
  exitCode = 1;
}
process.exitCode = exitCode;
