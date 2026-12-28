import { beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import * as tooling from "../scripts/tooling";
import * as heroConfig from "./hero_config";
import * as prerender from "./prerender";
import * as bundle from "./bundle";

let html: string, script: string;
beforeAll(async () => {
  const result = await Bun.build({
    entrypoints: [join(import.meta.dir, "main.js")],
    target: "browser",
    format: "iife",
    minify: true,
  });
  if (!result.success) throw new AggregateError(result.logs);
  script = await result.outputs[0].text();
  html = await prerender.render(await Bun.file(join(import.meta.dir, "index.html")).text(), script);
}, 30000);

test("prerender needs only the hero, without initializing the other demos", async () => {
  const source =
    '<!doctype html><html lang="en"><head></head><body><section class="band"><div id="v-sim"></div></section></body></html>';
  const rendered = await prerender.render(source, script);
  const dom = await tooling.dependency("happy-dom");
  const { Window } = await import(join(dom, "lib", "index.js"));
  const window = new Window();
  try {
    const hero = (page: string) => {
      const container = window.document.createElement("div");
      container.innerHTML = page.replace(/<script\b[\s\S]*?<\/script>/gi, "").replace(/<link\b[^>]*>/gi, "");
      return container.querySelector("#v-sim")!.innerHTML;
    };
    expect(hero(rendered)).toBe(hero(html));
    expect(rendered).not.toContain("data-prerender");
  } finally {
    await window.happyDOM.close();
  }
});

test.each(["unavailable", "rejected"] as const)(
  "manual install-command copying settles animation when clipboard access is %s",
  async clipboard => {
    const dom = await tooling.dependency("happy-dom");
    const { Window } = await import(join(dom, "lib", "index.js"));
    const window = new Window({
      width: 1200,
      settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true },
    });
    try {
      window.structuredClone = structuredClone;
      window.document.write(html.replace(/<script\b[\s\S]*?<\/script>/gi, "").replace(/<link\b[^>]*>/gi, ""));
      Object.defineProperty(window.HTMLElement.prototype, "clientWidth", { get: () => 1200 });
      let clock = 0,
        next = 0;
      const frames = new Map<number, (at: number) => void>();
      Object.defineProperty(window.performance, "now", { value: () => clock });
      window.setInterval = window.setTimeout = () => 0;
      window.requestAnimationFrame = (callback: (at: number) => void) => {
        frames.set(++next, callback);
        return next;
      };
      window.cancelAnimationFrame = (id: number) => frames.delete(id);
      Object.defineProperty(window.navigator, "clipboard", {
        value: clipboard === "unavailable" ? undefined : { writeText: () => Promise.reject(Error("Denied")) },
      });
      const advance = (at: number) => {
        clock = at;
        const ready = [...frames.values()];
        frames.clear();
        ready.forEach(frame => frame(at));
      };
      window.eval(script);
      const command = window.document.getElementById("install-cmd"),
        copy = window.document.getElementById("copy"),
        toggle = window.document.querySelector(".note .omarchy"),
        everywhere = "curl -fsSL https://corgi.computer/install.sh | bash",
        omarchy = "omarchy plugin add https://github.com/tals/corgi-omarchy --enable";
      toggle.click();
      advance(200);
      expect(command.textContent).toMatch(/[\u2800-\u28ff]/);
      copy.click();
      // A delayed rejection must select the command the user switched to.
      if (clipboard === "rejected") toggle.click();
      await Promise.resolve();
      const expected = clipboard === "rejected" ? everywhere : omarchy;
      expect(window.getSelection().toString()).toBe("$ " + expected);
      expect(command.style.width).toBe(`${expected.length + 2}ch`);
      expect(command.style.transition).toBe("");
      advance(1000);
      expect(window.getSelection().toString()).toBe("$ " + expected);
      // Cancelling a sweep must leave subsequent rapid switches working.
      toggle.click();
      advance(1100);
      toggle.click();
      advance(1200);
      copy.click();
      await Promise.resolve();
      expect(window.getSelection().toString()).toBe("$ " + expected);
      advance(2000);
      expect(command.textContent).toBe("$ " + expected);
    } finally {
      await window.happyDOM.close();
    }
  },
);

for (const [name, width] of [
  ["desktop", heroConfig.mobile.breakpoint + 1],
  ["mobile", heroConfig.mobile.breakpoint - 1],
] as const) {
  test(`${name} types corgi from its prerendered prompt, then opens the interactive session`, async () => {
    const dom = await tooling.dependency("happy-dom");
    const { Window } = await import(join(dom, "lib", "index.js"));
    const window = new Window({
      width,
      settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true },
    });
    try {
      window.structuredClone = structuredClone;
      window.document.write(html.replace(/<script\b[\s\S]*?<\/script>/gi, "").replace(/<link\b[^>]*>/gi, ""));
      Object.defineProperty(window.HTMLElement.prototype, "clientWidth", { get: () => width });
      let clock = 0;
      const ticks: (() => void)[] = [];
      let revealHero = () => {};
      Object.defineProperty(window.performance, "now", { value: () => clock });
      window.setInterval = (callback: () => void) => {
        ticks.push(callback);
        return 0;
      };
      window.setTimeout = window.requestAnimationFrame = () => 0;
      window.IntersectionObserver = class {
        constructor(readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
        observe(target: Element) {
          if (target.id === "v-sim") revealHero = () => this.callback([{ isIntersecting: true }]);
        }
        unobserve() {}
        disconnect() {}
      } as unknown as typeof window.IntersectionObserver;
      const screen = window.document.getElementById("v-sim"),
        initial = screen.querySelector(`.hero-initial-${name}`);
      const cols = Number(initial.dataset.cols),
        rows = [...initial.querySelectorAll(":scope > .r")];
      const text = (row: Element) =>
        [...row.querySelectorAll(":scope > span")]
          .slice(0, cols)
          .map(cell => cell.textContent)
          .join("");
      const before = rows.map(text),
        links = initial.querySelectorAll("a.game-link").length;
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every(row => row.querySelectorAll(":scope > span").length === cols)).toBe(true);
      expect(before.some(row => row.trim().length > 0)).toBe(true);
      expect(before.join("\n")).toContain("$ ");
      expect(links).toBe(0);
      expect(initial.querySelector<HTMLImageElement>(".badge")?.hidden).toBe(true);

      window.eval(script);
      expect(screen.querySelector(".hero-initial")).toBeNull();
      const live = [...screen.querySelectorAll(":scope > .r")];
      expect(live.length).toBe(rows.length);
      expect(live.every(row => !row.hidden)).toBe(true);
      expect(live.map(text)).toEqual(before);
      expect(screen.querySelectorAll("a.game-link").length).toBe(links);
      expect(screen.querySelectorAll(":scope > .badge").length).toBe(1);
      expect(screen.tabIndex).toBe(-1);

      revealHero();
      clock = 520;
      ticks.forEach(tick => tick());
      expect(live.map(text).join("\n")).toContain("$ cor");
      expect(screen.querySelector(".k-text")).not.toBeNull();
      expect(screen.querySelector(".badge").hidden).toBe(true);

      clock = 1250;
      ticks.forEach(tick => tick());
      expect(live.map(text).join("\n")).toContain("$ corgi");
      expect(screen.tabIndex).toBe(-1);

      clock = 1350;
      ticks.forEach(tick => tick());
      expect(screen.querySelector(".k-text")).not.toBeNull();

      clock = 1500;
      ticks.forEach(tick => tick());
      expect(live.map(text).join("\n")).toContain("workspaces");
      expect(screen.querySelectorAll(":scope > .r").length).toBe(rows.length);
      expect(screen.querySelector(".badge").hidden).toBe(false);
      expect(screen.querySelectorAll("a.game-link").length).toBeGreaterThan(0);
      expect(screen.querySelector("a.game-link").getAttribute("target")).toBe("_blank");
      expect(screen.tabIndex).toBe(0);
    } finally {
      await window.happyDOM.close();
    }
  });
}

for (const cols of [42, 16]) {
  test(`the ${cols}-column SSH demo pastes an image and opens the server and screenshot locally`, async () => {
    const dom = await tooling.dependency("happy-dom");
    const { Window } = await import(join(dom, "lib", "index.js"));
    const window = new Window({
      width: cols === 16 ? 375 : 1200,
      settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true },
    });
    try {
      window.structuredClone = structuredClone;
      window.document.write(html.replace(/<script\b[\s\S]*?<\/script>/gi, "").replace(/<link\b[^>]*>/gi, ""));
      const band = window.document.getElementById("local"),
        prompt = band.querySelector("#remote-paste");
      prompt.style.setProperty("--cols", String(cols));
      let clock = 0;
      const ticks: (() => void)[] = [];
      Object.defineProperty(window.performance, "now", { value: () => clock });
      window.setInterval = (callback: () => void) => ticks.push(callback);
      window.setTimeout = window.requestAnimationFrame = () => 0;
      window.IntersectionObserver = class {
        constructor(readonly callback: (entries: { target: Element; isIntersecting: boolean }[]) => void) {}
        observe(target: Element) {
          if (target === prompt) this.callback([{ target, isIntersecting: true }]);
        }
        unobserve() {}
        disconnect() {}
      } as unknown as typeof window.IntersectionObserver;
      window.eval(script);
      const advance = (ms: number) => {
        clock = ms;
        ticks.forEach(tick => tick());
        return prompt.textContent;
      };
      const preview = prompt.querySelector("img"),
        lane = prompt.closest(".lane");
      expect(preview.getAttribute("src")).toBe(lane.querySelector(".copy-photo img").getAttribute("src"));
      expect(preview.hidden).toBe(true);
      advance(0);
      expect(lane.dataset.phase).toBe("selecting");
      advance(700);
      expect(lane.dataset.phase).toBe("copied");
      expect(lane.querySelector(".copy-source .key-flash kbd").textContent).toBe("⌘C");
      expect(prompt.textContent).not.toContain("Uploading...");
      expect(advance(1400)).toContain("0%");
      expect(prompt.textContent).toContain("Uploading...");
      expect(lane.dataset.phase).toBe("paste");
      expect(prompt.querySelector(".key-flash kbd").textContent).toBe("⌘V");
      expect(advance(2400)).toContain("50%");
      expect(advance(3350)).toContain("90%");
      expect(preview.hidden).toBe(true);
      expect(prompt.textContent).not.toContain("[Image #1]");
      expect(prompt.textContent).toContain("Uploading...");
      expect(advance(3400)).toContain("[Image #1]");
      expect(prompt.textContent).not.toContain("Uploading...");
      expect(prompt.textContent.includes("Uploaded")).toBe(cols === 42);
      expect(preview.hidden).toBe(false);
      expect(advance(4400)).toContain("[Image #1]");
      expect(prompt.textContent).not.toContain("Uploaded");
      expect(preview.hidden).toBe(false);
      expect(advance(6000)).not.toContain("[Image #1]");
      expect(preview.hidden).toBe(true);

      const server = band.querySelector("#remote-server");
      expect(server.textContent).toContain("bun run dev");
      expect(server.textContent).toContain(cols === 16 ? "localhost:3000" : "http://localhost:3000/");
      expect(server.querySelectorAll("a")).toHaveLength(1);
      expect(server.querySelector("a").getAttribute("href")).toBe("/en/moonlander");
      expect(band.querySelector(".browser").getAttribute("href")).toBe("/en/moonlander");
      const shot = band.querySelector("#remote-shot");
      expect(shot.textContent).toContain(cols === 16 ? "descent.png" : "shots/descent.png");
      expect(shot.querySelector("button").getAttribute("popovertarget")).toBe("remote-preview");
      expect(band.querySelector("#remote-preview img").getAttribute("src")).toBe("./shots/descent.jpg");
    } finally {
      await window.happyDOM.close();
    }
  }, 30000);
}

for (const language of ["en", "zh", "ja", "ko", "ru"] as const) {
  test(`${language} keeps the sidebar's header and resource labels, without the scope control`, async () => {
    const result = await Bun.build({
      entrypoints: [join(import.meta.dir, "main.js")],
      target: "browser",
      format: "iife",
      plugins: [bundle.frames(language)],
    });
    if (!result.success) throw new AggregateError(result.logs);
    const dom = await tooling.dependency("happy-dom");
    const { Window } = await import(join(dom, "lib", "index.js"));
    const window = new Window({
      url: `http://localhost/${language}/`,
      width: 1200,
      settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true },
    });
    try {
      window.structuredClone = structuredClone;
      const source = await prerender.page(await Bun.file(join(import.meta.dir, "index.html")).text(), language);
      window.document.write(source.replace(/<script\b[\s\S]*?<\/script>/gi, "").replace(/<link\b[^>]*>/gi, ""));
      Object.defineProperty(window.HTMLElement.prototype, "clientWidth", { get: () => 1200 });
      let clock = 0;
      const ticks: (() => void)[] = [];
      let revealHero = () => {};
      Object.defineProperty(window.performance, "now", { value: () => clock });
      window.setInterval = (callback: () => void) => {
        ticks.push(callback);
        return 0;
      };
      window.setTimeout = window.requestAnimationFrame = () => 0;
      window.IntersectionObserver = class {
        constructor(readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
        observe(target: Element) {
          if (target.id === "v-sim") revealHero = () => this.callback([{ isIntersecting: true }]);
        }
        unobserve() {}
        disconnect() {}
      } as unknown as typeof window.IntersectionObserver;
      window.eval(await result.outputs[0].text());
      revealHero();
      const recordings = await Bun.file(
        join(import.meta.dir, language === "en" ? "frames.json" : `frames/${language}.json`),
      ).json();
      const normalize = (value: string) =>
        value
          .replace(/[▌│]/g, "")
          .replace(/\d+(?:\.\d+)?[%GM]/g, "#")
          .replace(/\s+/g, " ")
          .trim();
      for (const at of [1500, 11500, 21500]) {
        clock = at;
        ticks.forEach(tick => tick());
        const rows = [...window.document.querySelectorAll("#v-sim > .r")];
        const cells = (row: number) => [...rows[row].querySelectorAll(":scope > span")].slice(0, 34);
        const sidebar = (row: number) =>
          cells(row)
            .map(cell => cell.textContent)
            .join("");
        const recordedStatus = recordings.frames.w34_C00[3].map(([text]: [string, number]) => text).join("");
        const toolCount = recordedStatus.match(/\d+(?:\.\d+)?[EPTGMk]?⚒/)?.[0].slice(0, -1);
        if (!toolCount) throw Error("Recorded sidebar has no tool count");
        expect(sidebar(3)).not.toContain(toolCount);
        for (const row of [4, 7]) {
          const recorded = recordings.frames.w34_C00[row].map(([text]: [string, number]) => text).join("");
          expect(normalize(sidebar(row))).toBe(normalize(recorded));
        }
        // The header keeps its place and Corgi's bold.
        const header = recordings.frames.w34_C00[0]
          .map(([text]: [string, number]) => text)
          .join("")
          .search(/\S/);
        expect(sidebar(0).search(/\S/)).toBe(header);
        expect(cells(0)[header].classList.contains("b")).toBe(true);
        // With no scopes to switch, the agents header keeps only its name and New.
        expect(sidebar(11)).not.toMatch(/:|corgi/);
      }
    } finally {
      await window.happyDOM.close();
    }
  }, 30000);
}
