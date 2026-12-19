import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { REST_CAPABILITIES } from "../../src/capabilities";
import { renderMarkdown, runCapabilityChecks, type CapabilityReport } from "../../scripts/lib/guest-probe";

/**
 * Live contract suite. The offline suite uses a deterministic fake transport;
 * this suite talks to the real X guest service and requires no secrets.
 * Run with: pnpm test:live  (or use the scheduled GitHub Actions job)
 */
describe("live X guest capability matrix", () => {
  let report: CapabilityReport;
  beforeAll(async () => {
    report = await runCapabilityChecks();
  });

  it("has a check for every declared capability, including something currently unavailable", () => {
    expect(report.checks.map((check) => check.id)).toEqual(REST_CAPABILITIES.map((capability) => capability.id));
    expect(report.checks.some((check) => check.declared_status === "available")).toBe(true);
    expect(report.checks.some((check) => check.declared_status === "unavailable")).toBe(true);
  });

  it.each(REST_CAPABILITIES.map((capability) => [capability.id, capability.status] as const))(
    "%s matches its declared %s status against real X guest responses",
    (id, declaredStatus) => {
      const check = report.checks.find((item) => item.id === id);
      expect(check).toBeDefined();
      expect(check!.declared_status).toBe(declaredStatus);
      // Include concrete evidence in Vitest's failure output for easier triage.
      expect(check!.outcome, `${id}: ${check!.verdict} — ${check!.reason}`).toBe("pass");
      if (declaredStatus === "available") {
        expect(check!.worker.http_status).toBe(200);
      } else {
        expect(check!.worker.http_status).toBe(501);
        expect(check!.worker.code).toBe("capability_unavailable");
        expect(check!.upstream_probe?.http_status).toBe(404);
        expect(check!.upstream_probe?.stage).toBe("graphql");
      }
    },
  );

  it("produces a readable summary containing every endpoint", () => {
    const summary = renderMarkdown(report);
    for (const capability of REST_CAPABILITIES) {
      expect(summary).toContain(capability.id);
      // The human-facing summary shows the concrete request for this run
      // (the sample username and live tweet ID), not the route template.
      const concretePath = capability.path
        .replace(":username", report.sample.username)
        .replace(":id", report.sample.focal_tweet_id);
      expect(summary).toContain(concretePath);
      expect(summary).toContain(capability.summary);
    }
    // Local runs get artifacts as well; GitHub Actions publishes them from check:live.
    const directory = path.resolve(".artifacts");
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, "live-vitest-report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
    fs.writeFileSync(path.join(directory, "live-vitest-summary.md"), summary, "utf8");
  });
});
