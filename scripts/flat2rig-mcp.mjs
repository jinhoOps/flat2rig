#!/usr/bin/env node
/**
 * Zero-dependency Node ESM stdio MCP server for flat2rig's embedded Rust local bridge.
 * Speaks JSON-RPC 2.0 over stdin/stdout (Content-Length framed or newline-delimited JSON).
 */
const BRIDGE_URL = process.env.FLAT2RIG_BRIDGE_URL || "http://127.0.0.1:17420";

const TOOLS = [
  {
    name: "flat2rig_get_state",
    description: "Read current expression, agent state, parameters, and iPhone UDP packet count from flat2rig.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "flat2rig_set_expression",
    description: "Switch the active expression preset on flat2rig.",
    inputSchema: {
      type: "object",
      required: ["expression"],
      properties: { expression: { type: "string" } },
    },
  },
  {
    name: "flat2rig_set_agent_state",
    description: "Set semantic agent companion state (idle|listening|thinking|speaking|working|error) and optional mouthOpen.",
    inputSchema: {
      type: "object",
      required: ["state"],
      properties: {
        state: {
          type: "string",
          enum: ["idle", "listening", "thinking", "speaking", "working", "error"],
        },
        expression: { type: "string" },
        mouthOpen: { type: "number" },
      },
    },
  },
  {
    name: "flat2rig_set_parameters",
    description: "Update clamped Live2D parameter overrides (angleX, angleY, angleZ, eyeL, eyeR, mouth, etc.).",
    inputSchema: {
      type: "object",
      additionalProperties: { type: "number" },
    },
  },
];

async function callBridge(path, method = "GET", body) {
  const res = await fetch(`${BRIDGE_URL}${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${text}`);
  }
  return text ? JSON.parse(text) : {};
}

function sendJson(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleMessage(msg) {
  const { id, method, params } = msg;
  if (method === "initialize") {
    sendJson({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "flat2rig-mcp", version: "1.0.0" },
      },
    });
    return;
  }
  if (method === "notifications/initialized") {
    return;
  }
  if (method === "tools/list") {
    sendJson({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    return;
  }
  if (method === "tools/call") {
    try {
      const name = params?.name;
      const args = params?.arguments ?? {};
      let payload;
      if (name === "flat2rig_get_state") payload = await callBridge("/api/state", "GET");
      else if (name === "flat2rig_set_expression") payload = await callBridge("/api/expression", "POST", args);
      else if (name === "flat2rig_set_agent_state") payload = await callBridge("/api/agent/state", "POST", args);
      else if (name === "flat2rig_set_parameters") payload = await callBridge("/api/parameters", "POST", args);
      else throw new Error(`Unknown tool: ${name}`);

      sendJson({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        },
      });
    } catch (err) {
      sendJson({
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        },
      });
    }
    return;
  }
  if (id !== undefined) {
    sendJson({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split(/\r?\n/);
  buffer = lines.pop() ?? "";
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("Content-Length:")) continue;
    try {
      void handleMessage(JSON.parse(trimmed));
    } catch {
      /* ignore malformed frames */
    }
  }
});
