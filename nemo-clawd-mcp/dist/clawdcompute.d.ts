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
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
export declare const CLAWD_COMPUTE_DEFAULT_MCP_URL = "https://mcp.clawdcompute.us/mcp";
export declare const CLAWD_COMPUTE_DEFAULT_CATALOG_URL = "https://clawdcompute.us/v1/tools";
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
export declare function getClawdComputeConfig(env?: NodeJS.ProcessEnv): ClawdComputeConfig;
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
export declare const BUILTIN_SAFE_TOOLS: readonly string[];
/**
 * Pure fail-closed access decision for proxying a call to a portal tool.
 * Allowed only for read-only-annotated tools, the verified built-in
 * safe list, or explicit allowlist entries.
 */
export declare function decideToolAccess(tool: Pick<RemoteTool, "name" | "readOnlyHint">, config: Pick<ClawdComputeConfig, "allowlist">): ToolAccessDecision;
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
export declare function getClawdComputeStatus(config?: ClawdComputeConfig): Promise<ClawdComputeStatus>;
export interface ListToolsResult {
    source: "mcp" | "catalog";
    endpoint: string;
    count: number;
    tools: RemoteTool[];
}
/** List portal tools via MCP; fall back to the public catalog on failure. */
export declare function listClawdComputeTools(config?: ClawdComputeConfig): Promise<ListToolsResult>;
export interface BridgeCallResult {
    tool: string;
    decision: ToolAccessDecision;
    result: CallToolResult;
}
/**
 * Call a portal tool through the bridge, enforcing the fail-closed
 * access policy before any request is made.
 */
export declare function callClawdComputeTool(name: string, args?: Record<string, unknown>, config?: ClawdComputeConfig): Promise<BridgeCallResult>;
//# sourceMappingURL=clawdcompute.d.ts.map