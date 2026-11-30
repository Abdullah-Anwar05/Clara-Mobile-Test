// End-to-end check: spawn the server as two different users and call tools via a real MCP client.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import assert from "node:assert/strict";

async function connect(token: string) {
  const c = new Client({ name: "smoke", version: "0" });
  await c.connect(new StdioClientTransport({ command: "npx", args: ["tsx", "src/server.ts"], env: { ...process.env, CLARRA_USER_TOKEN: token } as Record<string, string> }));
  return c;
}
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
  const r: any = await c.callTool({ name, arguments: args });
  return { err: !!r.isError, body: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};

const alice = await connect("tok-alice");
const bob = await connect("tok-bob");

assert.equal((await alice.listTools()).tools.length, 4);
assert.equal((await call(alice, "search_matters")).body.total, 2, "Alice sees only Firm A matters");

const bobMatters = (await call(bob, "search_matters")).body.items;
assert.deepEqual(bobMatters.map((m: any) => m.id).sort(), ["M-1", "M-3"], "Bob sees own + Exchange-shared");
assert.ok(bobMatters.find((m: any) => m.id === "M-1").sharedViaExchange);

assert.ok((await call(bob, "list_upcoming_deadlines", { matterId: "M-2" })).err, "Bob can't read unshared M-2");
assert.ok(!("rate" in (await call(bob, "get_timeslips", { matterId: "M-1" })).body[0]), "Rates hidden from co-counsel");
assert.equal((await call(alice, "get_timeslips", { matterId: "M-1" })).body[0].rate, 450);

const slip = { matterId: "M-1", hours: 0.3, utbmsCode: "L120", narrative: "Call with expert" };
assert.ok((await call(alice, "create_timeslip", slip)).body.preview, "Write needs confirmation");
assert.equal((await call(alice, "create_timeslip", { ...slip, confirm: true })).body.id, "T-2");
assert.ok((await call(bob, "create_timeslip", { ...slip, confirm: true })).err, "Read-only Exchange user can't write");
assert.ok((await call(alice, "create_timeslip", { ...slip, hours: 0.25, confirm: true })).err, "0.1h increments enforced");

console.log("All smoke checks passed");
await alice.close(); await bob.close();
