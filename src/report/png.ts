import { CARD_FONT } from "./card.ts";

/** Turns an SVG into a PNG, or says in one line why it made none. Throws for other problems. */
export type SvgToPng = (svg: string, log: (line: string) => void) => Promise<Uint8Array | undefined>;

export const NO_FONT = "no font found, so no card was made";

/** Only text. Without a font, resvg draws nothing and finds no box. */
const PROBE = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="50"><text x="10" y="35" font-size="24" font-family="${CARD_FONT}">Night Audit</text></svg>`;

/**
 * Draws the SVG at its own size. resvg is loaded only here, so that other commands do not load it.
 * Without fonts resvg does not fail but draws no text, so a small SVG with text is drawn first.
 */
export const svgToPng: SvgToPng = async (svg, log) => {
  const { Resvg } = await import("@resvg/resvg-js");
  const options = { fitTo: { mode: "original" as const }, font: { loadSystemFonts: true } };
  if (new Resvg(PROBE, options).innerBBox() === undefined) {
    log(NO_FONT);
    return undefined;
  }
  return new Uint8Array(new Resvg(svg, options).render().asPng());
};
