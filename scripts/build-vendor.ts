import { copyFile, mkdir, readdir } from "node:fs/promises";
import { build } from "esbuild";

const root = new URL("../", import.meta.url);
const path = (file: string) => new URL(file, root);

await mkdir(path("dist/vendor"), { recursive: true });
await mkdir(path("assets/fonts"), { recursive: true });

await build({
  entryPoints: [path("scripts/vendor-entry.ts").pathname],
  outfile: path("dist/vendor/libs.js").pathname,
  bundle: true,
  format: "esm",
  minify: true,
  target: ["es2020"],
  legalComments: "none",
});

const interFiles = await readdir(path("node_modules/@fontsource-variable/inter/files").pathname);
const monoFiles = await readdir(
  path("node_modules/@fontsource-variable/jetbrains-mono/files").pathname,
);

const fontFiles: { source: string | undefined; target: string }[] = [
  {
    source: interFiles.find((file) => /^inter-latin-wght-normal\.woff2$/.test(file)),
    target: "assets/fonts/inter-latin-normal.woff2",
  },
  {
    source: interFiles.find((file) => /^inter-latin-wght-italic\.woff2$/.test(file)),
    target: "assets/fonts/inter-latin-italic.woff2",
  },
  {
    source: monoFiles.find((file) => /^jetbrains-mono-latin-wght-normal\.woff2$/.test(file)),
    target: "assets/fonts/jetbrains-mono-latin-normal.woff2",
  },
];

for (const font of fontFiles) {
  if (!font.source) {
    console.warn(`Missing font source: ${font.target}`);
    continue;
  }

  const base = font.target.includes("inter")
    ? "node_modules/@fontsource-variable/inter/files"
    : "node_modules/@fontsource-variable/jetbrains-mono/files";

  await copyFile(path(`${base}/${font.source}`), path(font.target));
}

console.log("Built dist/vendor/libs.js and copied local fonts.");
