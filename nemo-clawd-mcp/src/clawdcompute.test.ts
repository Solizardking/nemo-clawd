import { describe, expect, it } from "vitest";
import {
  CLAWD_COMPUTE_DEFAULT_MCP_URL,
  decideToolAccess,
  getClawdComputeConfig,
} from "./clawdcompute.js";

describe("getClawdComputeConfig", () => {
  it("defaults to the public portal with no credentials", () => {
    const cfg = getClawdComputeConfig({});
    expect(cfg.mcpUrl).toBe(CLAWD_COMPUTE_DEFAULT_MCP_URL);
    expect(cfg.hasAccessToken).toBe(false);
    expect(cfg.hasSession).toBe(false);
    expect(cfg.allowlist).toEqual([]);
  });

  it("parses the allowlist and credential presence without exposing values", () => {
    const cfg = getClawdComputeConfig({
      CLAWD_COMPUTE_ACCESS_TOKEN: "secret-token",
      CLAWD_COMPUTE_TOOL_ALLOWLIST: "a_tool, b_tool ,",
    });
    expect(cfg.hasAccessToken).toBe(true);
    expect(cfg.allowlist).toEqual(["a_tool", "b_tool"]);
    expect(JSON.stringify(cfg)).not.toContain("secret-token");
  });
});

describe("decideToolAccess (fail-closed)", () => {
  const cfg = { allowlist: [] as string[] };

  it("allows read-only annotated tools", () => {
    const d = decideToolAccess({ name: "pumpai_get_health", readOnlyHint: true }, cfg);
    expect(d.allowed).toBe(true);
  });

  it("blocks tools without a read-only annotation", () => {
    const d = decideToolAccess(
      { name: "pumpai_imperial_place_order", readOnlyHint: undefined },
      cfg,
    );
    expect(d.allowed).toBe(false);
    expect(d.reason).toContain("fail-closed");
  });

  it("blocks explicitly non-read-only tools", () => {
    const d = decideToolAccess({ name: "some_write", readOnlyHint: false }, cfg);
    expect(d.allowed).toBe(false);
  });

  it("allows the verified built-in portal meta tools", () => {
    for (const name of ["portal_identity", "portal_list_servers"]) {
      const d = decideToolAccess({ name, readOnlyHint: undefined }, cfg);
      expect(d.allowed).toBe(true);
    }
  });

  it("allows allowlisted tools even without the annotation", () => {
    const d = decideToolAccess(
      { name: "operator_tool", readOnlyHint: undefined },
      { allowlist: ["operator_tool"] },
    );
    expect(d.allowed).toBe(true);
  });
});
