// A symbol in the sidebar's title row whose card lists machines, and asks a
// question each time an agent finishes a turn.
const machines = [
  { name: "marovo", on: false },
  { name: "pirx", on: true },
  { name: "trurl", on: true },
];
export function register(on, corgi) {
  const { ui, palette: p } = corgi;
  const waiting = [];
  let asked = 0;

  const question = q => ({
    title: "First contact",
    note: `1 of ${waiting.length}`,
    open: q.id,
    content: ui.column(
      ui.row(ui.text("From", p.faint), ui.text("**trurl**", p.strong), corgi.escape(q.name), ui.gap(), ui.text("as reported", p.faint)),
      ui.row(ui.text("To  ", p.faint), ui.text("**pirx** ", p.strong), "Release notes"),
      ui.rule(),
      "rsync is missing in the image. Shall I continue without it,",
      "or should I wait until the image has been rebuilt?",
      "",
      ui.row(
        ui.button("Allow both directions", () => answer(q), { slot: "allow" }),
        ui.button("Refuse", () => answer(q), { slot: "refuse" }),
      ),
    ),
  });
  const list = () => ({
    title: "Messages from machines",
    content: ui.column(
      ...machines.map(m =>
        ui.row(
          ui.text(m.on ? "●" : "○", m.on ? p.accent : p.faint),
          ui.text(m.name.padEnd(8), m.on ? p.strong : p.muted),
          ui.text(m.on ? "connected" : "off", m.on ? p.accent : p.faint),
          ui.gap(),
          ui.button(
            m.on ? "Disable" : "Enable ",
            () => {
              m.on = !m.on;
              draw();
            },
            { slot: m.name },
          ),
        ),
      ),
      ui.rule(),
      ui.text("An agent that finishes a turn asks a question here.", p.muted),
    ),
  });
  const draw = () =>
    corgi.draw("messages", {
      kind: "title",
      text: waiting.length ? `⇄${waiting.length}` : "⇄",
      color: waiting.length ? p.warm : p.accent,
      card: waiting.length ? question(waiting[0]) : list(),
    });
  const answer = q => {
    waiting.splice(waiting.indexOf(q), 1);
    draw();
  };
  on("agent.changed", ({ agent, previous }) => {
    if (!previous || BigInt(agent.completed) <= BigInt(previous.completed) || waiting.length >= 9) return;
    waiting.push({ id: `q${++asked}`, name: agent.name || agent.provider });
    draw();
  });
  draw();
}
