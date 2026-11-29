// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * `nemoclawd compute` — Clawd Compute portal connection.
 *
 * Talks JSON-RPC to the Clawd Compute MCP portal at
 * https://mcp.clawdcompute.us/mcp (streamable HTTP). Public read
 * tools answer without auth; gated tools need a Clerk OAuth token
 * (CLAWD_COMPUTE_ACCESS_TOKEN) or a Solana wallet-proof session
 * (CLAWD_COMPUTE_SESSION). This CLI surface is discovery/status only —
 * tool calls go through the nemoclawd-mcp bridge, which enforces the
 * fail-closed read-only policy.
 */

const MCP_URL = process.env.CLAWD_COMPUTE_MCP_URL || "https://mcp.clawdcompute.us/mcp";
const CATALOG_URL = process.env.CLAWD_COMPUTE_CATALOG_URL || "https://clawdcompute.us/v1/tools";

function authHeaders() {
  const headers = {};
  if (process.env.CLAWD_COMPUTE_ACCESS_TOKEN) {
    headers.Authorization = `Bearer ${process.env.CLAWD_COMPUTE_ACCESS_TOKEN}`;
  }
  if (process.env.CLAWD_COMPUTE_SESSION) {
    headers["X-Clawd-Session"] = process.env.CLAWD_COMPUTE_SESSION;
  }
  return headers;
}

async function rpc(method, params, sessionId) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    ...authHeaders(),
  };
  if (sessionId) headers["Mcp-Session-Id"] = sessionId;
  const res = await fetch(MCP_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(30_000),
  });
  const sid = res.headers.get("mcp-session-id") || sessionId || null;
  const text = await res.text();
  // Streamable HTTP may answer with SSE framing; take the JSON payload line.
  const jsonLine = text
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim())
    .pop();
  const body = JSON.parse(jsonLine || text);
  if (body.error) {
    throw new Error(`${method}: ${body.error.message || JSON.stringify(body.error)}`);
  }
  return { result: body.result, sessionId: sid, httpStatus: res.status };
}

async function initialize() {
  const { result, sessionId } = await rpc("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "nemoclawd-cli", version: "0.6.0" },
  });
  if (sessionId) {
    await rpc(
      "notifications/initialized",
      undefined,
      sessionId,
    ).catch(() => undefined);
  }
  return { server: result, sessionId };
}

async function computeStatus(json) {
  const out = {
    endpoint: MCP_URL,
    catalog: CATALOG_URL,
    auth: process.env.CLAWD_COMPUTE_ACCESS_TOKEN
      ? "oauth-token"
      : process.env.CLAWD_COMPUTE_SESSION
        ? "wallet-session"
        : "public-read",
  };
  try {
    const { server, sessionId } = await initialize();
    const { result } = await rpc("tools/list", {}, sessionId);
    out.reachable = true;
    out.server = server.serverInfo;
    out.protocolVersion = server.protocolVersion;
    out.toolCount = result.tools.length;
  } catch (err) {
    out.reachable = false;
    out.error = err && err.message ? err.message : String(err);
  }
  try {
    const res = await fetch(CATALOG_URL, { signal: AbortSignal.timeout(30_000) });
    const body = await res.json();
    out.catalogToolCount = body && body.data ? body.data.count : undefined;
  } catch {
    out.catalogToolCount = undefined;
  }
  if (json) {
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  console.log(`Clawd Compute portal: ${out.endpoint}`);
  console.log(`  Auth mode: ${out.auth}`);
  if (out.reachable) {
    console.log(`  Server: ${out.server.name} v${out.server.version} (${out.server.title || "Clawd Compute MCP Portal"})`);
    console.log(`  Protocol: ${out.protocolVersion}`);
    console.log(`  Tools via MCP: ${out.toolCount}`);
  } else {
    console.log(`  UNREACHABLE: ${out.error}`);
  }
  if (out.catalogToolCount !== undefined) {
    console.log(`  Tools in public x402 catalog: ${out.catalogToolCount}`);
  }
}

async function computeTools(args) {
  const filterIdx = args.indexOf("--filter");
  const filter = filterIdx >= 0 ? args[filterIdx + 1] || "" : "";
  const json = args.includes("--json");
  const { sessionId } = await initialize();
  const { result } = await rpc("tools/list", {}, sessionId);
  let tools = result.tools || [];
  if (filter) tools = tools.filter((t) => t.name.includes(filter));
  if (json) {
    console.log(JSON.stringify(tools, null, 2));
    return;
  }
  for (const t of tools) {
    const ro = t.annotations && t.annotations.readOnlyHint ? " [read-only]" : "";
    console.log(`${t.name}${ro}`);
  }
  console.log(`\n${tools.length} tools${filter ? ` matching "${filter}"` : ""} from ${MCP_URL}`);
}

async function computeCommand(args) {
  const sub = args[0] || "status";
  if (sub === "status") {
    await computeStatus(args.includes("--json"));
    return;
  }
  if (sub === "tools") {
    await computeTools(args.slice(1));
    return;
  }
  console.log("Usage:\n  nemoclawd compute status [--json]\n  nemoclawd compute tools [--filter <substr>] [--json]");
}

module.exports = { computeCommand };
