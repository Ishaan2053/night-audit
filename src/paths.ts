import { extname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The path of a module next to the one at `metaUrl`, given without extension. It takes the extension of
 * `metaUrl`: `.ts` in the checkout, `.js` in the build under `dist/`.
 */
export function siblingScript(metaUrl: string, name: string): string {
  const ext = extname(new URL(metaUrl).pathname);
  return fileURLToPath(new URL(`${name}${ext}`, metaUrl));
}
