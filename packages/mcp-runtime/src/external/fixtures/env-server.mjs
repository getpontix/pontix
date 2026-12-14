// A stdio MCP server that tells what its own environment holds, and writes to
// stderr, so the launcher is proved against a real child process.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const server = new McpServer({ name: "env-fixture", version: "1.0.0" });
server.registerTool("env", { description: "The child's environment" }, async () => ({
  content: [{ type: "text", text: JSON.stringify({ ...process.env, __cwd: process.cwd() }) }],
}));
// Lines for the stderr tests: a secret, a very long one, and a plain one.
const secret = process.env.FIXTURE_TOKEN ?? "";
process.stderr.write(`plain line\n`);
process.stderr.write(`leaks ${secret} here\n`);
process.stderr.write(`${"x".repeat(2000)}\n`);
if (process.env.FIXTURE_SPLIT !== undefined) {
  // A line with no newline whose secret is split across two writes, so the
  // launcher's forced flush falls in the middle of it.
  const [head, tail] = process.env.FIXTURE_SPLIT.split("|");
  process.stderr.write(head);
  await new Promise((resolve) => setTimeout(resolve, 100));
  process.stderr.write(`${tail}\n`);
}
await server.connect(new StdioServerTransport());
