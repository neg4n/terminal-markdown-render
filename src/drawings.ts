import { diagramImage } from "./diagram-image";
import type { RenderCache } from "./lru";
import type { Late } from "./render";
import type { ColorScheme } from "./scheme";

export type Diagram = (code: string, scheme: ColorScheme) => Promise<string | null>;

export interface Drawn {
  image: string | null;
  late: Late;
}

export class Drawings {
  readonly #diagram: Diagram;
  readonly #cache: RenderCache<string, string>;
  readonly #inFlight = new Map<string, Promise<Drawn>>();

  constructor(diagram: Diagram, cache: RenderCache<string, string>) {
    this.#diagram = diagram;
    this.#cache = cache;
  }

  async draw(code: string, scheme: ColorScheme, use: number): Promise<Drawn> {
    const key = `${scheme}:${code}`;
    const cached = this.#cache.get(key, use);
    if (cached !== undefined) return { image: cached, late: { cached: false } };
    let pending = this.#inFlight.get(key);
    if (!pending) {
      const drawn = this.#drawOnce(key, code, scheme, use);
      const forget = (): void => {
        if (this.#inFlight.get(key) === drawn) this.#inFlight.delete(key);
      };
      void drawn.then(forget);
      this.#inFlight.set(key, drawn);
      pending = drawn;
    }
    const drawn = await pending;
    if (drawn.image !== null) this.#cache.get(key, use);
    return drawn;
  }

  async #drawOnce(key: string, code: string, scheme: ColorScheme, use: number): Promise<Drawn> {
    try {
      const svg = await this.#diagram(code, scheme);
      const image = svg === null ? null : diagramImage(svg);
      if (image !== null) this.#cache.set(key, image, use);
      return { image, late: { cached: image !== null } };
    } catch {
      return { image: null, late: { cached: false } };
    }
  }
}
