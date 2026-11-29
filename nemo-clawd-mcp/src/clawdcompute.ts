/**
 * Clawd Compute bridge — connects nemoclawd-mcp to the Clawd Compute
 * MCP portal at https://mcp.clawdcompute.us/mcp (streamable HTTP).
 *
 * The portal mirrors the PumpAI, Perps, Musebook, Equities, Clawd Desk
 * and Backpack MCP servers (270+ tools). Public read tools answer
 * without auth; gated tools require one of:
 *
 *   - Clerk OAuth access token  → CLAWD_COMPUTE_ACCESS_TOKEN
 *     (sent as `Authorization: Bearer <token>`; issuer
 *     clerk.clawdcompute.us, resource https://mcp.clawdcompute.us)
 *   - Solana wallet-proof session → CLAWD_COMPUTE_SESSION
 *     (sent as `X-Clawd-Session: <session>`; obtained by signing the
 *     server's SIWS-style challenge with a $CLAWD-holding wallet)
 *
 * FAIL-CLOSED POLICY: this bridge never proxies a tool call unless the
 * remote tool is annotated `readOnlyHint: true` by the portal, or the
 * tool name appears in CLAWD_COMPUTE_TOOL_ALLOWLIST. Trading / write
 * tools stay blocked even when a token is configured — listing them is
 * always allowed, calling them is not. No credentials are ever logged
 * or returned; status output carries booleans only.
 *
 * Discovery fallback: when the MCP endpoint is unreachable, tool
 * discovery falls back to the public no-auth catalog at
 * https://clawdcompute.us/v1/tools (the same tools, sold per-call via
 * x402 over HTTP — this bridge does not pay x402; it only reads the
 * catalog for discovery).
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export const CLAWD_COMPUTE_DEFAULT_MCP_URL = "https://mcp.clawdcompute.us/mcp";
export const CLAWD_COMPUTE_DEFAULT_CATALOG_URL = "https://clawdcompute.us/v1/tools";

export interface ClawdComputeConfig {
  mcpUrl: string;
  catalogUrl: string;
  /** True when a Clerk OAuth bearer token is configured. */
  hasAccessToken: boolean;
  /** True when a wallet-proof session is configured. */
  hasSession: boolean;
  /** Tool names explicitly allowed for calls despite missing readOnlyHint. */
  allowlist: string[];
}

export function getClawdComputeConfig(
  env: NodeJS.ProcessEnv = process.env,
): ClawdComputeConfig {
  const allowlist = (env.CLAWD_COMPUTE_TOOL_ALLOWLIST ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return {
    mcpUrl: env.CLAWD_COMPUTE_MCP_URL || CLAWD_COMPUTE_DEFAULT_MCP_URL,
    catalogUrl: env.CLAWD_COMPUTE_CATALOG_URL || CLAWD_COMPUTE_DEFAULT_CATALOG_URL,
    hasAccessToken: Boolean(env.CLAWD_COMPUTE_ACCESS_TOKEN),
    hasSession: Boolean(env.CLAWD_COMPUTE_SESSION),
    allowlist,
  };
}

function authHeaders(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const headers: Record<string, string> = {};
  if (env.CLAWD_COMPUTE_ACCESS_TOKEN) {
    headers["Authorization"] = `Bearer ${env.CLAWD_COMPUTE_ACCESS_TOKEN}`;
  }
  if (env.CLAWD_COMPUTE_SESSION) {
    headers["X-Clawd-Session"] = env.CLAWD_COMPUTE_SESSION;
  }
  return headers;
}

export interface RemoteTool {
  name: string;
  description?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
}

export interface ToolAccessDecision {
  allowed: boolean;
  reason: string;
}

/**
 * Portal meta tools that carry no annotations upstream but were
 * verified live on 2026-11-29 to be argument-free public reads
 * (identity card / server listing). Everything else needs the
 * readOnlyHint annotation or an explicit allowlist entry.
 */
export const BUILTIN_SAFE_TOOLS: readonly string[] = [
  "portal_identity",
  "portal_list_servers",
];

/**
 * Pure fail-closed access decision for proxying a call to a portal tool.
 * Allowed only for read-only-annotated tools, the verified built-in
 * safe list, or explicit allowlist entries.
 */
export function decideToolAccess(
  tool: Pick<RemoteTool, "name" | "readOnlyHint">,
  config: Pick<ClawdComputeConfig, "allowlist">,
): ToolAccessDecision {
  if (config.allowlist.includes(tool.name)) {
    return {
      allowed: true,
      reason: `tool "${tool.name}" is in CLAWD_COMPUTE_TOOL_ALLOWLIST`,
    };
  }
  if (tool.readOnlyHint === true) {
    return {
      allowed: true,
      reason: `tool "${tool.name}" is annotated readOnlyHint by the portal`,
    };
  }
  if (BUILTIN_SAFE_TOOLS.includes(tool.name)) {
    return {
      allowed: true,
      reason: `tool "${tool.name}" is on the verified built-in safe list (public read, no annotations upstream)`,
    };
  }
  return {
    allowed: false,
    reason:
      `tool "${tool.name}" is not annotated read-only and is not in ` +
      `CLAWD_COMPUTE_TOOL_ALLOWLIST — refusing to proxy (fail-closed). ` +
      `Trading/write tools stay blocked by design.`,
  };
}

async function connectClient(
  config: ClawdComputeConfig,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(config.mcpUrl), {
    requestInit: { headers: authHeaders(env) },
  });
  const client = new Client(
    { name: "nemoclawd-mcp-clawdcompute-bridge", version: "0.2.0" },
    { capabilities: {} },
  );
  await client.connect(transport);
  return client;
}

export interface ClawdComputeStatus {
  endpoint: string;
  catalogUrl: string;
  reachable: boolean;
  serverName?: string;
  serverVersion?: string;
  toolCount?: number;
  auth: {
    mode: "oauth-token" | "wallet-session" | "public-read";
    accessTokenConfigured: boolean;
    sessionConfigured: boolean;
  };
  allowlist: string[];
  error?: string;
}

export async function getClawdComputeStatus(
  config: ClawdComputeConfig = getClawdComputeConfig(),
): Promise<ClawdComputeStatus> {
  const base: ClawdComputeStatus = {
    endpoint: config.mcpUrl,
    catalogUrl: config.catalogUrl,
    reachable: false,
    auth: {
      mode: config.hasAccessToken
        ? "oauth-token"
        : config.hasSession
          ? "wallet-session"
          : "public-read",
      accessTokenConfigured: config.hasAccessToken,
      sessionConfigured: config.hasSession,
    },
    allowlist: config.allowlist,
  };
  let client: Client | undefined;
  try {
    client = await connectClient(config);
    const tools = await client.listTools(undefined, { timeout: 30_000 });
    const serverVersion = client.getServerVersion();
    return {
      ...base,
      reachable: true,
      serverName: serverVersion?.name,
      serverVersion: serverVersion?.version,
      toolCount: tools.tools.length,
    };
  } catch (error) {
    return {
      ...base,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    await client?.close().catch(() => undefined);
  }
}

export interface ListToolsResult {
  source: "mcp" | "catalog";
  endpoint: string;
  count: number;
  tools: RemoteTool[];
}

/** List portal tools via MCP; fall back to the public catalog on failure. */
export async function listClawdComputeTools(
  config: ClawdComputeConfig = getClawdComputeConfig(),
): Promise<ListToolsResult> {
  let client: Client | undefined;
  try {
    client = await connectClient(config);
    const result = await client.listTools(undefined, { timeout: 30_000 });
    const tools: RemoteTool[] = result.tools.map((t) => ({
      name: t.name,
      description: t.description,
      readOnlyHint: t.annotations?.readOnlyHint,
      destructiveHint: t.annotations?.destructiveHint,
    }));
    return { source: "mcp", endpoint: config.mcpUrl, count: tools.length, tools };
  } catch {
    const res = await fetch(config.catalogUrl, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      throw new Error(
        `Clawd Compute MCP unreachable and catalog fallback failed: HTTP ${res.status}`,
      );
    }
    const body = (await res.json()) as {
      data?: { tools?: Array<{ name: string; description?: string }> };
    };
    const tools: RemoteTool[] = (body.data?.tools ?? []).map((t) => ({
      name: t.name,
      description: t.description,
    }));
    return { source: "catalog", endpoint: config.catalogUrl, count: tools.length, tools };
  } finally {
    await client?.close().catch(() => undefined);
  }
}

export interface BridgeCallResult {
  tool: string;
  decision: ToolAccessDecision;
  result: CallToolResult;
}

/**
 * Call a portal tool through the bridge, enforcing the fail-closed
 * access policy before any request is made.
 */
export async function callClawdComputeTool(
  name: string,
  args: Record<string, unknown> = {},
  config: ClawdComputeConfig = getClawdComputeConfig(),
): Promise<BridgeCallResult> {
  let client: Client | undefined;
  try {
    client = await connectClient(config);
    const listed = await client.listTools(undefined, { timeout: 30_000 });
    const remote = listed.tools.find((t) => t.name === name);
    if (!remote) {
      throw new Error(`Clawd Compute portal has no tool named "${name}"`);
    }
    const decision = decideToolAccess(
      { name: remote.name, readOnlyHint: remote.annotations?.readOnlyHint },
      config,
    );
    if (!decision.allowed) {
      throw new Error(decision.reason);
    }
    const raw = await client.callTool(
      { name, arguments: args },
      undefined,
      { timeout: 60_000 },
    );
    // SDK 1.32 types the client result as a union with a legacy
    // `toolResult` compat shape; the portal answers with the standard
    // content shape (verified live), so normalize to CallToolResult.
    const result = raw as CallToolResult;
    return { tool: name, decision, result };
  } finally {
    await client?.close().catch(() => undefined);
  }
}
