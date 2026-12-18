import { describe, expect, it, vi } from "vitest";
import { NO_FONT, svgToPng } from "../../src/report/png.ts";

// resvg as on a machine without fonts: it draws, but finds no box around text.
vi.mock(import("@resvg/resvg-js"), () => {
  class Resvg {
    innerBBox(): undefined {
      return undefined;
    }
    render(): never {
      throw new Error("drawn without fonts");
    }
  }
  return { Resvg } as never;
});

describe("svgToPng without fonts", () => {
  it("says so in one line and draws nothing", async () => {
    const log: string[] = [];
    expect(await svgToPng("<svg/>", (line) => log.push(line))).toBeUndefined();
    expect(log).toEqual([NO_FONT]);
  });
});
