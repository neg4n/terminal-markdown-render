import { diagramImage } from "./diagram-image";
import type { Lru } from "./lru";
import type { ColorScheme } from "./scheme";

export type Diagram = (code: string, scheme: ColorScheme) => Promise<string | null>;

export interface Drawn {
  image: string | null;
  cached: boolean;
}

export interface Drawing {
  diagram: Diagram;
  images: Lru<string, string>;
  drawing: Map<string, Promise<Drawn>>;
}

export async function drawImage(
  code: string,
  scheme: ColorScheme,
  { diagram, images, drawing }: Drawing,
  use: number,
): Promise<Drawn> {
  const key = `${scheme}:${code}`;
  const cached = images.get(key, use);
  if (cached !== undefined) return { image: cached, cached: false };
  let pending = drawing.get(key);
  if (!pending) {
    const drawn = (async (): Promise<Drawn> => {
      const svg = await diagram(code, scheme);
      const image = svg === null ? null : diagramImage(svg);
      if (image !== null) images.set(key, image, use);
      return { image, cached: image !== null };
    })();
    const forget = (): void => {
      if (drawing.get(key) === drawn) drawing.delete(key);
    };
    drawn.then(forget, forget);
    drawing.set(key, drawn);
    pending = drawn;
  }
  const drawn = await pending;
  if (drawn.image !== null) images.get(key, use);
  return drawn;
}
