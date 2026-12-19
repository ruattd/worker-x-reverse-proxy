import { createExecutionContext, env, SELF, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

describe("Worker runtime wiring in workerd", () => {
  it("runs the default export directly for health without calling X", async () => {
    const response = await worker.fetch(new IncomingRequest("https://example.test/healthz"), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("serves capability discovery through the deployed fetch handler", async () => {
    const response = await SELF.fetch("https://example.test/v1/capabilities");
    expect(response.status).toBe(200);
    const body = await response.json() as any;
    expect(body.data.source).toBe("x-web-guest");
    expect(body.data.endpoints.map((item: any) => item.id)).toContain("likes");
  });

  it("returns a structured 400 for invalid input before touching the network", async () => {
    const response = await SELF.fetch("https://example.test/v1/users/bad.name");
    expect(response.status).toBe(400);
    expect((await response.json() as any).error).toMatchObject({ code: "invalid_path", parameter: "username" });
  });

  it("returns structured 501 for unavailable guest endpoints", async () => {
    const response = await SELF.fetch("https://example.test/v1/users/XDevelopers/following");
    expect(response.status).toBe(501);
    expect((await response.json() as any).error).toMatchObject({ code: "capability_unavailable", capability: "following" });
  });
});
