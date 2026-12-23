import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { RpcClient } from "@earendil-works/pi-coding-agent";
import { nth } from "../helpers.ts";

const codex = "cx/gpt-6.2-sol", openai = "openai/gpt-5.4-mini";

interface Wire { model: string; tools: { function: { name: string; strict?: boolean; parameters: { required: string[] } } }[]; messages: {role: string; content: unknown}[] }
for (const native of [true, false]) {
  test(`actual Pi /9router-config → next request, native catalog=${native}`, { timeout: 55_000 }, async () => {
    const dir = await mkdtemp(join(tmpdir(), "router-command-rpc-"));
    const bodies: Wire[] = []; let stall = false;
    const server = createServer(async (req, res) => {
      if (req.url !== "/v1/chat/completions") { res.writeHead(404).end(); return; }
      let text = ""; for await (const chunk of req) text += chunk;
      const body: Wire = JSON.parse(text); bodies.push(body);
      if (stall) return; // no headers; test the real configured one-second timer
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(`data: ${JSON.stringify({ id: "wire", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta: { role: "assistant", content: "WIRE_OK" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
    });
    let client: RpcClient | undefined;
    try {
      await new Promise<void>(go => server.listen(0, "127.0.0.1", go)); const addr = server.address(); assert.ok(addr && typeof addr !== "string");
      const baseUrl = `http://127.0.0.1:${addr.port}/v1`;
      const models = [codex, "cx/other", openai, "ag/probe", "my-alias", "cx/manual-on", "cx/manual-off"].map(id => ({ id, name: id, api: "openai-completions", contextWindow: 128000, maxTokens: 4096, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }));
      const config = JSON.stringify({ providers: { "9router": { baseUrl, models, modelOverrides: { "cx/manual-off": { compat: { supportsStrictMode: false } }, "cx/manual-on": { compat: { supportsStrictMode: true } } } }, other: { baseUrl, apiKey: "dummy", models } } });
      await writeFile(join(dir, "models.json"), config);
      await writeFile(join(dir, "settings.json"), JSON.stringify({ retry: { enabled: false, provider: { maxRetries: 0 } }, packages: [] }));
      if (native) await writeFile(join(dir, "models-store.json"), JSON.stringify({ "9router": { checkedAt: Date.now(), models: models.map(m => ({ ...m, provider: "9router", baseUrl })) } }));
      const probe = join(dir, "probe.ts");
      await writeFile(probe, `export default function (pi) { for (const name of ["optional_probe", "prefers_strict"]) pi.registerTool({ name, label: name, description: "Optional field probe", parameters: { type: "object", properties: { task: { type: "string" }, extra: { type: "string" } }, required: ["task"] }, ...(name === "prefers_strict" ? { constrainedSampling: { type: "json_schema", strict: "prefer" } } : {}), async execute() { throw Error("Unexpected execution"); } }); }`);
      client = new RpcClient({ cliPath: process.env.PI_9ROUTER_TEST_CLI ?? resolve("node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"), cwd: dir, env: { PI_CODING_AGENT_DIR: dir, NINE_ROUTER_API_KEY: "dummy" }, provider: "9router", model: codex,
        args: ["--offline", "--approve", "--no-extensions", "-e", resolve("src/index.ts"), "-e", probe, "--no-session", "--no-mcp", "--no-prompt-templates", "--no-skills", "--no-context-files", "--tools", "optional_probe,prefers_strict", "--thinking", "off"] });
      await client.start(); const rpc = client;
      assert.ok((await rpc.getCommands()).some(entry => entry.name === "9router-config"));
      const notices: string[] = [];
      rpc.onEvent(e => { if ("method" in e && e.method === "notify" && "message" in e) notices.push(String(e.message)); });
      async function command(args: string, expect: RegExp) {
        const before = bodies.length; notices.length = 0;
        assert.equal(await rpc.prompt(`/9router-config ${args}`), "handled"); assert.equal(bodies.length, before, "commands must not make model calls"); assert.match(notices.join("\n"), expect);
      }
      async function wire(id: string, strict: boolean, provider = "9router") {
        await rpc.setModel(provider, id); const before = bodies.length;
        const events = await rpc.promptAndWait("Reply WIRE_OK.", undefined, 8000);
        assert.ok(events.some(e => e.type === "message_end" && e.message.role === "assistant" && e.message.stopReason === "stop")); assert.equal(bodies.length, before + 1);
        const body = bodies.at(-1)!; assert.equal(body.model, id);
        const ordinary = body.tools.find(t => t.function.name === "optional_probe")!.function;
        assert.equal(ordinary.strict, strict ? false : undefined, `${provider}/${id}`); assert.deepEqual(ordinary.parameters.required, ["task"]);
        const optedIn = body.tools.find(t => t.function.name === "prefers_strict")!.function;
        if (native || !strict) assert.equal(optedIn.strict, strict ? true : undefined, "native constrained-sampling semantics preserved");
        return body;
      }
      await command("status", /On · default for cx\/\*/);
      await wire(codex, true); await wire("cx/other", true); await wire(openai, true);
      await wire("my-alias", false);
      await command("set tool-fix on cx/*", /Saved/); await wire("cx/other", true); await wire("cx/manual-off", false);
      await command("status", /Off · set in models\.json/);
      await command("set tool-fix off cx/*", /Saved/); await wire("cx/manual-on", true); await wire(codex, false); await wire(openai, true);
      await command("set tool-fix default cx/*", /Saved/); await wire(codex, true);
      await command("set tool-fix off openai/*", /Saved/); await wire(openai, false);
      await command(`set tool-fix on ${openai}`, /Saved/); await wire(openai, true);
      await command(`set tool-fix default ${openai}`, /Saved/); await wire(openai, false);
      await command("set tool-fix default openai/*", /Saved/); await wire(openai, true);
      await command("set tool-fix on my-alias", /Saved/); await wire("my-alias", true);
      await wire(codex, false, "other"); await command("status", /This model: Not a routed chat model/);
      const ag = await wire("ag/probe", false); await command("set antigravity-prompt off", /Saved/);
      const unmodified = await wire("ag/probe", false);
      assert.match(String(nth(ag.messages, 0).content), /running inside a coding agent harness/); assert.match(String(nth(unmodified.messages, 0).content), /running inside pi, a coding agent harness/);
      await command("set first-content-timeout 1s", /Saved/);
      if (native) {
        stall = true; const before = bodies.length; const events = await rpc.promptAndWait("Wait for the server.", undefined, 6500); stall = false;
        assert.ok(events.some(e => e.type === "message_end" && e.message.role === "assistant" && e.message.errorMessage?.includes("within 1 second;")));
        assert.equal(bodies.length, before + 1, "Pi retry.enabled=false was respected");
      } else await command("status", /inactive until \/model loads 9router/);
      await command("set first-content-timeout off", /Saved/); await wire(codex, true);
      assert.equal(await readFile(join(dir, "models.json"), "utf8"), config, "no models.json modifications");
    } finally {
      await client?.stop(); server.closeAllConnections(); await new Promise<void>(go => server.close(() => go())); await rm(dir, { recursive: true, force: true });
    }
  });
}
