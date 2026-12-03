//! A window on the daemon's ring. At the end it follows new events. Scrolling
//! into history pins the window to an entry even as more events arrive.
import * as keys from "./keys";
import { Provider } from "./providers";
import type { Page } from "./event_log";
import { Dialog } from "./name_dialog";
import type { Connection } from "./rpc";

export class View {
  search: Dialog | null = null;
  typing = false;
  unavailable = false;
  path = "";
  private listed: Page | null = null;
  private query = "";
  private before: number | null = null;
  private unfiltered: number | null = null;
  private offset = 0;
  private limit = 1;
  private due = 0;
  private loading = false;

  get page() {
    return this.query === (this.search?.raw() ?? "") ? this.listed : null;
  }
  startSearch() {
    if (!this.search) {
      this.unfiltered = this.before;
      this.search = new Dialog({ search: null });
    }
    this.typing = true;
  }
  leaveSearch(): boolean {
    if (!this.search) return false;
    this.search = null;
    this.typing = false;
    this.reset(this.unfiltered);
    return true;
  }
  private reset(before: number | null) {
    this.query = this.search?.raw() ?? "";
    this.before = before;
    this.offset = 0;
    this.listed = null;
    this.due = 0;
  }
  key(byte: number): boolean {
    if (!this.typing || !this.search) {
      if (byte !== 47) return false;
      this.startSearch();
      return true;
    }
    if (byte === 27 || ((byte === 127 || byte === 8) && !this.search.len)) return this.leaveSearch();
    if (byte === 13) {
      this.typing = false;
      if (!this.search.len) this.leaveSearch();
      return true;
    }
    if (byte === 14 || byte === 16) this.move(byte === 14 ? 1 : -1);
    else this.search.key(byte);
    return true;
  }
  move(delta: number) {
    if (!this.page) return;
    this.before ??= this.page.end;
    this.offset += delta;
    this.due = 0;
  }
  sequence(text: string): boolean {
    const key = keys.parse(text);
    switch (key) {
      case "up":
      case "down":
        this.move(key === "up" ? -1 : 1);
        return true;
      case "page_up":
      case "page_down":
        this.move(key === "page_up" ? -this.limit : this.limit);
        return true;
    }
    if (this.typing && this.search) {
      this.search.sequence(text);
      return true;
    }
    if (key !== "home" && key !== "end") return false;
    this.before = key === "home" ? 0 : null;
    this.offset = 0;
    this.due = 0;
    return true;
  }
  async poll(conn: Pick<Connection, "call">, limit: number, now: number): Promise<boolean> {
    const query = this.search?.raw() ?? "";
    if (query !== this.query) this.reset(null);
    if (this.loading || (limit === this.limit && now < this.due)) return false;
    this.limit = limit;
    this.loading = true;
    this.due = now + 1000;
    const before = this.before,
      offset = this.offset,
      current = () => this.before === before && this.offset === offset && (this.search?.raw() ?? "") === query;
    try {
      const page = await conn.call("log.list", { before, limit, query, offset, activity_and_warnings: !query.trim() });
      if (!current()) return false;
      for (const { subject } of page.entries) if (subject) subject.provider = Provider.parse(subject.provider);
      const path = typeof page.path === "string" ? page.path : this.path,
        changed =
          this.unavailable ||
          !this.listed ||
          this.path !== path ||
          this.listed.end !== page.end ||
          this.listed.next !== page.next ||
          this.listed.found !== page.found ||
          !Bun.deepEquals(this.listed.entries, page.entries);
      this.path = path;
      this.listed = page;
      this.unavailable = false;
      this.before = page.end === page.next ? null : page.end;
      this.offset = 0;
      return changed;
    } catch {
      if (!current()) return false;
      const changed = !this.unavailable;
      this.unavailable = true;
      return changed;
    } finally {
      this.loading = false;
    }
  }
}
