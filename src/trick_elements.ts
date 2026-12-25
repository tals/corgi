import * as tricks from "./tricks";
import * as markup from "./trick_markup";

export type Press = () => void | Promise<void>;
export type Content = string | Element;
export type Element =
  | { kind: "text"; spans: tricks.Span[] }
  | { kind: "button"; spans: tricks.Span[]; press: Press; slot?: string }
  | { kind: "row"; children: Content[] }
  | { kind: "column"; children: Content[] }
  | { kind: "rule" }
  | { kind: "gap" };

export const ui = Object.freeze({
  text(value: string, color?: tricks.Color): Element {
    return { kind: "text", spans: markup.parse(value).map(span => ({ ...span, color: span.color ?? color })) };
  },
  icon(reference: string): Element {
    const icon = markup.icon(reference);
    if (!icon) throw Error("InvalidIcon");
    return { kind: "text", spans: [icon] };
  },
  row(...children: Content[]): Element {
    return { kind: "row", children };
  },
  column(...children: Content[]): Element {
    return { kind: "column", children };
  },
  /** `slot` names the button, so keyboard focus finds it again when others come and go. */
  button(label: string, press: Press, options: { slot?: string } = {}): Element {
    if (typeof press !== "function") throw Error("ExpectedHandler");
    const slot = options.slot;
    // The drawing's key goes before it, within the wire's 120 characters.
    if (slot !== undefined && (typeof slot !== "string" || slot.length > 39)) throw Error("InvalidKey");
    return {
      kind: "button",
      spans: markup.parse(label),
      press,
      ...(slot === undefined ? {} : { slot: tricks.key(slot) }),
    };
  },
  rule(): Element {
    return { kind: "rule" };
  },
  gap(): Element {
    return { kind: "gap" };
  },
});

/** Functions stay in the runner; only bounded descriptions cross the pipe. */
export function encode(content: Content, color?: tricks.Color, card = false) {
  const callbacks: Press[] = [],
    slots = new Set<string>(),
    limit = card ? tricks.max_card_nodes : tricks.max_nodes;
  let count = 0;
  const read = (value: Content, depth: number): tricks.Element => {
    if (++count > limit || depth >= tricks.max_depth) throw Error("DrawingTooLarge");
    const node = typeof value === "string" ? ui.text(value) : value;
    switch (node.kind) {
      case "text":
        return { ...node, spans: node.spans.map(span => ({ ...span, color: span.color ?? color })) };
      case "button": {
        if (typeof node.press !== "function") throw Error("ExpectedHandler");
        callbacks.push(node.press);
        const action = String(callbacks.length - 1),
          slot = node.slot ?? action;
        if (slots.has(slot)) throw Error("DuplicateSlot");
        slots.add(slot);
        return {
          kind: "button",
          spans: node.spans.map(span => ({ ...span, color: span.color ?? color })),
          action,
          ...(node.slot === undefined ? {} : { slot }),
        };
      }
      case "row":
      case "column":
        if (!Array.isArray(node.children) || node.children.length > limit) throw Error("DrawingTooLarge");
        return { kind: node.kind, children: node.children.map(child => read(child, depth + 1)) };
      case "rule":
      case "gap":
        return { kind: node.kind };
      default:
        throw Error("InvalidElement");
    }
  };
  return { content: tricks.element(read(content, 0), false, card), callbacks };
}
