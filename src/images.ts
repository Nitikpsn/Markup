import type { MarkedExtension, Tokens } from "marked";
import { cleanupEmptyAlignmentBlocks } from "./alignment.js";

export type ImageMatch = {
  raw: string;
  alt: string;
  src: string;
  title: string;
  width: number | null;
};

export type ImageOccurrence = ImageMatch & {
  index: number;
  from: number;
  to: number;
  line: number;
};

const IMAGE_SOURCE =
  "!\\[((?:\\\\.|[^\\]\\\\])*)\\]\\(\\s*(<[^>\\n]*>|[^)\\s]+)(?:\\s+(\"(?:[^\"\\\\]|\\\\.)*\"|'(?:[^'\\\\]|\\\\.)*'))?\\s*\\)(?:\\{([^{}\\n]*)\\})?";
const IMAGE_GLOBAL = new RegExp(IMAGE_SOURCE, "g");
const IMAGE_START = new RegExp(`^${IMAGE_SOURCE}`);
                        
const ASSET_SCHEME = "markup-asset://";
const ASSET_ID = /^[A-Za-z0-9-]+$/;
const WIDTH_ATTRIBUTE = /(?:^|\s)width[ \t]*=[ \t]*(\d{1,3})%(?=\s|$)/;

export function assetSource(id: string): string {
  return `${ASSET_SCHEME}${id}`;
}

export function parseAssetId(src: string): string | null {
  if (!src.startsWith(ASSET_SCHEME)) {
    return null;
  }
  const id = src.slice(ASSET_SCHEME.length);
  return ASSET_ID.test(id) ? id : null;
}

export function isLocalAssetSource(src: string): boolean {
  return parseAssetId(src) !== null;
}

function unescapeText(value: string): string {
  return value.replace(/\\([\\\]'"()])/g, "$1");
}

function normalizeTitle(value: string | undefined): string {
  if (!value) {
    return "";
  }
  return unescapeText(value.slice(1, -1));
}

function parseWidth(attributes: string | undefined): number | null {
  if (!attributes) {
    return null;
  }
  const match = WIDTH_ATTRIBUTE.exec(attributes);
  if (!match) {
    return null;
  }
  const width = Number.parseInt(match[1], 10);
  return width >= 1 && width <= 100 ? width : null;
}

function toImageMatch(match: RegExpExecArray): ImageMatch {
  const rawSrc = match[2];
  const src = rawSrc.startsWith("<") && rawSrc.endsWith(">") ? rawSrc.slice(1, -1) : rawSrc;

  return {
    raw: match[0],
    alt: unescapeText(match[1]),
    src,
    title: normalizeTitle(match[3]),
    width: parseWidth(match[4]),
  };
}

export function matchImageAtStart(source: string): ImageMatch | null {
  const match = IMAGE_START.exec(source);
  return match ? toImageMatch(match) : null;
}

function isEscaped(source: string, index: number): boolean {
  let backslashes = 0;
  let cursor = index - 1;
  while (cursor >= 0 && source[cursor] === "\\") {
    backslashes += 1;
    cursor -= 1;
  }
  return backslashes % 2 === 1;
}

function codeRanges(line: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let index = 0;

  while (index < line.length) {
    if (line[index] !== "`") {
      index += 1;
      continue;
    }

    let run = 1;
    while (line[index + run] === "`") {
      run += 1;
    }
    const ticks = "`".repeat(run);
    const close = line.indexOf(ticks, index + run);
    if (close === -1) {
      index += run;
      continue;
    }
    ranges.push([index, close + run]);
    index = close + run;
  }

  return ranges;
}

function insideRanges(ranges: Array<[number, number]>, position: number): boolean {
  return ranges.some(([start, end]) => position >= start && position < end);
}

export function scanImages(source: string): ImageOccurrence[] {
  const lines = source.split("\n");
  const occurrences: ImageOccurrence[] = [];
  let offset = 0;
  let fence: { char: string; length: number } | null = null;

  for (let lineNumber = 0; lineNumber < lines.length; lineNumber += 1) {
    const rawLine = lines[lineNumber];
    const line = rawLine.replace(/\r$/, "");

    if (fence) {
      const close = new RegExp(`^ {0,3}${fence.char}{${fence.length},}[ \\t]*$`);
      if (close.test(line)) {
        fence = null;
      }
      offset += rawLine.length + 1;
      continue;
    }

    const fenceOpen = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceOpen) {
      fence = { char: fenceOpen[1][0], length: fenceOpen[1].length };
      offset += rawLine.length + 1;
      continue;
    }

    const ranges = line.includes("`") ? codeRanges(line) : [];
    IMAGE_GLOBAL.lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = IMAGE_GLOBAL.exec(line)) !== null) {
      if (isEscaped(line, match.index) || insideRanges(ranges, match.index)) {
        continue;
      }

      const parsed = toImageMatch(match);
      const from = offset + match.index;
      occurrences.push({
        ...parsed,
        index: occurrences.length,
        from,
        to: from + parsed.raw.length,
        line: lineNumber,
      });
    }

    offset += rawLine.length + 1;
  }

  return occurrences;
}

export function collectAssetIds(source: string): Set<string> {
  const ids = new Set<string>();
  const pattern = /markup-asset:\/\/([A-Za-z0-9-]+)/g;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(source)) !== null) {
    ids.add(match[1]);
  }

  return ids;
}

export type BuildImageInput = {
  alt: string;
  src: string;
  caption?: string;
  width?: number | null;
};

export function buildImageMarkdown({
  alt,
  src,
  caption = "",
  width = null,
}: BuildImageInput): string {
  const safeAlt = alt
    .replace(/\\/g, "\\\\")
    .replace(/\]/g, "\\]")
    .replace(/\r?\n/g, " ");
  const rawCaption = caption.trim();
  const needsBrackets = /[\s()]/.test(src);
  const safeSrc = needsBrackets && !src.startsWith("<") ? `<${src}>` : src;

  let markdown = `![${safeAlt}](${safeSrc}`;
  if (rawCaption) {
    const safeCaption = rawCaption.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    markdown += ` "${safeCaption}"`;
  }
  markdown += ")";

  if (width !== null && width > 0 && width < 100) {
    markdown += `{width=${Math.min(100, Math.max(1, Math.round(width)))}%}`;
  }

  return markdown;
}

export function removeImageFromSource(source: string, index: number): string {
  const occurrence = scanImages(source)[index];
  if (!occurrence) {
    return source;
  }

  const lineStart = source.lastIndexOf("\n", occurrence.from - 1) + 1;
  const nextNewline = source.indexOf("\n", occurrence.to);
  const lineEnd = nextNewline === -1 ? source.length : nextNewline;
  const lineText = source.slice(lineStart, lineEnd);

  let updated: string;
  if (lineText.trim() === occurrence.raw) {
    if (nextNewline === -1) {
      updated = lineStart > 0 ? source.slice(0, lineStart - 1) : "";
    } else {
      updated = source.slice(0, lineStart) + source.slice(nextNewline + 1);
    }
  } else {
    updated = source.slice(0, occurrence.from) + source.slice(occurrence.to);
  }

  return cleanupEmptyAlignmentBlocks(updated);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function createImageExtension(nextIndex: () => number): MarkedExtension {
  return {
    extensions: [
      {
        name: "markupImage",
        level: "inline",
        start(src: string) {
          const index = src.indexOf("![");
          return index === -1 ? undefined : index;
        },
        tokenizer(src: string) {
          const match = matchImageAtStart(src);
          if (!match) {
            return undefined;
          }

          return {
            type: "markupImage",
            raw: match.raw,
            alt: match.alt,
            src: match.src,
            title: match.title,
            width: match.width,
            index: nextIndex(),
            tokens: [],
          };
        },
        renderer(token: Tokens.Generic) {
          const index = token.index as number;
          const alt = token.alt as string;
          const src = token.src as string;
          const title = token.title as string;
          const width = token.width as number | null;
          const assetId = parseAssetId(src);

          let attributes = `data-image-index="${index}" alt="${escapeHtml(alt)}"`;
          if (assetId) {
            attributes += ` data-markup-asset="${escapeHtml(assetId)}"`;
          } else {
            attributes += ` src="${escapeHtml(src)}"`;
          }
          if (title) {
            attributes += ` title="${escapeHtml(title)}"`;
          }

          const image = `<img ${attributes}>`;
          if (!title && width === null) {
            return image;
          }

          const widthAttribute = width === null ? "" : ` data-width="${width}%"`;
          const caption = title ? `<figcaption>${escapeHtml(title)}</figcaption>` : "";
          return `<figure class="md-figure"${widthAttribute}>${image}${caption}</figure>`;
        },
      },
    ],
  };
}
