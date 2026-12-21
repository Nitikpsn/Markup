import type { MarkedExtension, Tokens } from "marked";

export type Alignment = "left" | "center" | "right" | "justify";

export const ALIGNMENTS: Alignment[] = ["left", "center", "right", "justify"];

export type AlignmentBlock = {
  align: Alignment;
  openLine: number;
  closeLine: number;
  openFrom: number;
  openTo: number;
  closeFrom: number;
  closeTo: number;
  depth: number;
};

type Fence = { char: string; length: number };

const OPEN_DIRECTIVE = /^:::[ \t]*(left|center|right|justify)[ \t]*$/;
const CLOSE_DIRECTIVE = /^:::[ \t]*$/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;

function fenceForLine(line: string, fence: Fence | null): Fence | null {
  if (fence) {
    const close = new RegExp(`^ {0,3}${fence.char}{${fence.length},}[ \\t]*$`);
    return close.test(line) ? null : fence;
  }

  const match = FENCE_OPEN.exec(line);
  if (!match) {
    return null;
  }

  return { char: match[1][0], length: match[1].length };
}

export function isAlignment(value: unknown): value is Alignment {
  return typeof value === "string" && (ALIGNMENTS as string[]).includes(value);
}

export function parseAlignmentBlocks(source: string): AlignmentBlock[] {
  const lines = source.split("\n");
  const starts: number[] = [];
  let offset = 0;

  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }

  type Pending = {
    align: Alignment;
    line: number;
    from: number;
    to: number;
    depth: number;
  };

  const stack: Pending[] = [];
  const blocks: AlignmentBlock[] = [];
  let fence: Fence | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    const text = lines[index].replace(/\r$/, "");
    const nextFence = fenceForLine(text, fence);
    if (nextFence !== fence) {
      fence = nextFence;
      continue;
    }
    if (fence) {
      continue;
    }

    const open = OPEN_DIRECTIVE.exec(text);
    if (open) {
      const from = starts[index];
      stack.push({
        align: open[1] as Alignment,
        line: index,
        from,
        to: from + text.length,
        depth: stack.length,
      });
      continue;
    }

    if (CLOSE_DIRECTIVE.test(text) && stack.length > 0) {
      const pending = stack.pop()!;
      const from = starts[index];
      blocks.push({
        align: pending.align,
        openLine: pending.line,
        closeLine: index,
        openFrom: pending.from,
        openTo: pending.to,
        closeFrom: from,
        closeTo: from + text.length,
        depth: pending.depth,
      });
    }
  }

  blocks.sort((first, second) => first.openLine - second.openLine);
  return blocks;
}

export function getAlignmentAt(source: string, lineNumber: number): Alignment {
  const candidates = parseAlignmentBlocks(source).filter(
    (block) => block.openLine <= lineNumber && lineNumber <= block.closeLine,
  );

  if (candidates.length === 0) {
    return "left";
  }

  candidates.sort((first, second) => second.depth - first.depth);
  return candidates[0].align;
}

export function cleanupEmptyAlignmentBlocks(source: string): string {
  let current = source;

  for (;;) {
    const blocks = parseAlignmentBlocks(current);
    if (blocks.length === 0) {
      return current;
    }

    const lines = current.split("\n");
    const remove = new Set<number>();

    for (const block of blocks) {
      let hasContent = false;
      for (let index = block.openLine + 1; index < block.closeLine; index += 1) {
        if ((lines[index] ?? "").trim() !== "") {
          hasContent = true;
          break;
        }
      }

      if (!hasContent) {
        for (let index = block.openLine; index <= block.closeLine; index += 1) {
          remove.add(index);
        }
      }
    }

    if (remove.size === 0) {
      return current;
    }

    current = lines.filter((_, index) => !remove.has(index)).join("\n");
  }
}

const alignmentExtension: MarkedExtension = {
  extensions: [
    {
      name: "alignment",
      level: "block",
      start(src: string) {
        const match = /(^|\n):::[ \t]*(?:left|center|right|justify)[ \t]*(?=\n|$)/.exec(src);
        return match ? match.index + match[1].length : undefined;
      },
      tokenizer(src: string) {
        const open = /^:::[ \t]*(left|center|right|justify)[ \t]*\r?\n/.exec(src);
        if (!open) {
          return undefined;
        }

        const openRaw = open[0];
        const innerStart = openRaw.length;
        let index = innerStart;
        let depth = 1;
        let fence: Fence | null = null;
        let closeStart = -1;
        let closeEnd = -1;

        while (index <= src.length) {
          const newline = src.indexOf("\n", index);
          const lineEnd = newline === -1 ? src.length : newline;
          const line = src.slice(index, lineEnd).replace(/\r$/, "");

          const nextFence = fenceForLine(line, fence);
          if (nextFence !== fence) {
            fence = nextFence;
          } else if (!fence) {
            if (OPEN_DIRECTIVE.test(line)) {
              depth += 1;
            } else if (CLOSE_DIRECTIVE.test(line)) {
              depth -= 1;
              if (depth === 0) {
                closeStart = index;
                closeEnd = newline === -1 ? lineEnd : newline + 1;
                break;
              }
            }
          }

          if (newline === -1) {
            break;
          }
          index = newline + 1;
        }

        if (closeStart === -1) {
          return undefined;
        }

        const inner = src.slice(innerStart, closeStart);
        const tokens = this.lexer.blockTokens(inner, []);

        return {
          type: "alignment",
          raw: src.slice(0, closeEnd),
          align: open[1] as Alignment,
          tokens,
        };
      },
      renderer(token: Tokens.Generic) {
        const align = token.align as Alignment;
        const inner = this.parser.parse(token.tokens || []);
        return `<div class="md-align md-align-${align}">\n${inner}</div>\n`;
      },
    },
  ],
};

export { alignmentExtension };
