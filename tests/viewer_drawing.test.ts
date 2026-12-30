/** When the real viewer loop draws, in a terminal that answers its frames. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { answer, request } from "../src/frame_pacing";
import { Runtime } from "./runtime";
import { Pty, registerCase, waitUntil } from "./support";

type Step = { what: "compose" | "wait" | "news"; at: number };

class ViewerDrawing extends Runtime {
  private log = "";
  private answers = 0;
  /** What the viewer's loop did so far, by its own clock. */
  private steps(): Step[] {
    if (!existsSync(this.log)) return [];
    // The last line may still be being written.
    return readFileSync(this.log, "utf8")
      .split("\n")
      .slice(0, -1)
      .map(line => {
        const [what, at] = line.split(" ");
        return { what: what as Step["what"], at: Number(at) };
      });
  }
  /** What it does over the next `ms`. A busy machine only makes this do less. */
  private async over(ms: number): Promise<Step[]> {
    const from = this.steps().length;
    return waitUntil(() => {
      const steps = this.steps().slice(from);
      return steps.length > 0 && steps.at(-1)!.at - steps[0].at >= ms ? steps : null;
    }, 20) as Promise<Step[]>;
  }
  /** Attaches the viewer in a terminal that answers, and waits for `shown`. */
  private async attach(shown: string): Promise<void> {
    this.log = join(this.temp.name, "loop.log");
    const pty = (this.pty = new Pty(100, 30));
    let read = 0;
    const timer = setInterval(() => {
      for (let at; (at = pty.output.indexOf(request, read)) >= 0; read = at + request.length) {
        this.answers++;
        pty.write(answer);
      }
    }, 2);
    this.addCleanup(() => clearInterval(timer));
    pty.start([process.execPath, join(import.meta.dir, "fixtures/viewer_loop.ts"), this.path, this.log], {
      env: this.env,
      cwd: this.temp.name,
    });
    await pty.waitFor(shown, 15_000);
  }
  /** Attaches a viewer to an agent at work beside a pane running `cat`, long
   * enough ago that nothing counts as recent use. Returns the `cat` pane. */
  private async watchWorkingAgent(): Promise<number> {
    // Without corgis, which play at random, only the agent's spinner moves.
    this.writeConfig({ corgi_intensity: 0 });
    const workspace = (await this.session()).workspaces[0].id;
    const agent = (await this.command("pane.create", { workspace, command: "exec sleep 60" })).pane;
    await this.command("pane.rename", { target: agent, name: "Busy-agent" });
    await this.session_start(agent, "busy");
    await this.rpc({
      op: "hook",
      pane: agent,
      provider: "claude",
      seq: 2,
      event: { hook_event_name: "UserPromptSubmit", session_id: "busy" },
    });
    const cat = (await this.command("pane.create", { workspace, command: "exec cat" })).pane;
    await this.attach("Busy-agent");
    await this.rpc({ op: "focus", pane: cat });
    await this.over(2000);
    return cat;
  }

  async test_a_working_agent_alone_draws_little_more_than_it_shows() {
    await this.watchWorkingAgent();
    const answered = this.answers,
      steps = await this.over(3000);
    const shown = this.answers - answered,
      composed = steps.filter(step => step.what === "compose").length;
    this.assertTrue(shown >= 3, `${shown} frames answered`);
    // At full rate, or with another frame for each answer, it would be twice as many or more.
    this.assertTrue(composed <= shown * 1.6 + 3, `${composed} frames composed to show ${shown}`);
  }

  async test_terminal_output_draws_at_once_with_nobody_typing() {
    const cat = await this.watchWorkingAgent(),
      from = this.steps().length;
    for (let i = 0; i < 8; i++) {
      await this.command("pane.input", { target: cat, data: `OUTPUT-${i}\r` });
      await this.pty.waitFor(`OUTPUT-${i}`);
    }
    await this.over(200);
    // News that comes while the loop is busy ends its next sleep at once, so
    // a frame follows any news before the loop has slept twice.
    let sleeps = -1,
      news = 0;
    for (const { what } of this.steps().slice(from)) {
      if (what === "compose") sleeps = -1;
      else if (what === "wait" && sleeps >= 0) this.assertTrue(++sleeps < 2, "slept through news");
      else if (what === "news") {
        news++;
        if (sleeps < 0) sleeps = 0;
      }
    }
    this.assertTrue(news >= 8, `${news} news`);
  }
}

registerCase("ViewerDrawing", ViewerDrawing, { inherited: false });
