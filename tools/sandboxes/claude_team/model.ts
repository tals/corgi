//! Scripted Anthropic endpoint for the team completion sandbox.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const [dir, corgi] = Bun.argv.slice(2);
const prompt = "Ask a teammate to review the change.";
const task = "Review the change and report back.";
let step = 0;
let finishedAt = 0;

function reply(content: Record<string, any>, stream: boolean, model: string) {
  const usage = { input_tokens: 20, output_tokens: 12 };
  const message = { id: "msg_" + crypto.randomUUID(), type: "message", role: "assistant", model, usage };
  const stop_reason = content.type === "tool_use" ? "tool_use" : "end_turn";
  if (!stream) return Response.json({ ...message, content: [content], stop_reason });
  const delta =
    content.type === "tool_use"
      ? { type: "input_json_delta", partial_json: JSON.stringify(content.input) }
      : { type: "text_delta", text: content.text };
  const frame = (type: string, value: object) =>
    "event: " + type + "\ndata: " + JSON.stringify({ type, ...value }) + "\n\n";
  return new Response(
    [
      frame("message_start", { message: { ...message, content: [], stop_reason: null } }),
      frame("content_block_start", {
        index: 0,
        content_block: content.type === "tool_use" ? { ...content, input: {} } : { type: "text", text: "" },
      }),
      frame("content_block_delta", { index: 0, delta }),
      frame("content_block_stop", { index: 0 }),
      frame("message_delta", { delta: { stop_reason, stop_sequence: null }, usage }),
      frame("message_stop", {}),
    ].join(""),
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

console.log("\n  Claude Code  /  teammate review\n\n  Press Enter to start.\n");
process.stdin.once("data", () => writeFileSync(join(dir, "team-start"), ""));
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 0,
  async fetch(req) {
    if (!new URL(req.url).pathname.endsWith("/v1/messages")) return Response.json({});
    const { messages, tools, stream, model } = await req.json();
    const inputs = messages.filter((m: any) => m.role === "user").map((m: any) => JSON.stringify(m.content));
    const main = tools?.some((t: any) => t.name === "Agent") && inputs.some((s: string) => s.includes(prompt));
    let content: Record<string, any> = { type: "text", text: "Ready." };
    if (main) {
      if (step++ === 0) {
        console.log("  Leader   Asked the reviewer to check the change.");
        content = {
          type: "tool_use",
          id: "toolu_review",
          name: "Agent",
          input: { name: "reviewer", description: "Review the change", prompt: task, subagent_type: "general-purpose" },
        };
      } else if (inputs.at(-1)?.includes("idle_notification")) {
        console.log("  Leader   Received the reviewer's idle notification.");
        content = { type: "text", text: "Review complete. Everything checks out." };
        finishedAt = Date.now();
      } else {
        console.log("  Leader   Finished its reply while the reviewer works.");
        content = { type: "text", text: "The reviewer is checking the change." };
      }
    } else if (inputs.some((s: string) => s.includes(task))) {
      await Bun.sleep(5000);
      console.log("  Reviewer Finished the review.");
      content = { type: "text", text: "Everything checks out." };
    }
    return reply(content, stream, model);
  },
});
writeFileSync(join(dir, "team-model-url"), server.url.origin);
let last = "";
const poll = setInterval(() => {
  if (!step) return;
  const result = Bun.spawnSync([corgi, "list", "--json"]);
  if (result.exitCode !== 0) return;
  const rows = JSON.parse(result.stdout.toString()).result.conversations;
  const lead = rows.find((row: any) => row.parent === null && row.agent?.provider === "claude")?.agent;
  if (!lead) return;
  const final = finishedAt > 0 && Date.now() - finishedAt > 2200;
  const count = lead.observation.completed;
  const status = lead.state + "   /   " + count + (count === 1 ? " completion" : " completions");
  if (status !== last || (final && !count)) {
    console.log("\n  Corgi    " + status + "\n");
    last = status;
  }
  if (final) clearInterval(poll);
}, 350);
