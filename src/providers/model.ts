import { BoundedText } from "../bounded_text";
import type { Price } from "../usage/prices";
import type { ParsedModel } from "./adapter";
import { infos } from "./infos";
const Text = BoundedText(160);
type Parser = (reported: string) => ParsedModel | null;
const extra: Parser[] = [];
const efforts: Record<string, string> = { low: "Low", medium: "Medium", high: "High", xhigh: "XHigh" };
export class Model {
  id = new Text();
  name = new Text();
  window = 0n;
  price: Price | null = null;
  constructor(fields: Partial<Model> = {}) {
    Object.assign(this, fields);
  }
  label() {
    return this.name.len ? this.name.text() : this.id.text();
  }
  /** Registers a model parser for a dynamically registered provider until the returned function runs. */
  static registerParser(parse: Parser): () => void {
    extra.push(parse);
    return () => {
      const i = extra.indexOf(parse);
      if (i >= 0) extra.splice(i, 1);
    };
  }
  static resolve(reported: string): Model {
    const variant = /^([^#]+)#([^#]+)$/.exec(reported);
    if (variant) {
      const model = Model.resolve(variant[1]);
      model.id = Text.ascii(reported);
      if (model.name.len) model.name = new Text(`${model.name.text()} (${variant[2]})`);
      return model;
    }
    const suffixed = /^(.+)-(low|medium|high|xhigh)$/.exec(reported);
    if (suffixed) {
      const model = Model.resolve(suffixed[1]);
      if (model.name.len) {
        model.id = Text.ascii(reported);
        model.name = new Text(`${model.name.text()} (${efforts[suffixed[2]]})`);
        return model;
      }
    }
    for (const info of Object.values(infos)) {
      const parsed = info.parseModel?.(reported);
      if (parsed)
        return new Model({
          id: Text.ascii(parsed.id ?? reported),
          name: new Text(parsed.name),
          window: parsed.window ?? 0n,
        });
    }
    for (const parse of extra) {
      const parsed = parse(reported);
      if (parsed)
        return new Model({
          id: Text.ascii(parsed.id ?? reported),
          name: new Text(parsed.name),
          window: parsed.window ?? 0n,
        });
    }
    return new Model({ id: Text.ascii(reported) });
  }
}
