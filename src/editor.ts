import type { ChangeSpec, Line } from "@codemirror/state";
import {
  Decoration,
  defaultKeymap,
  drawSelection,
  dropCursor,
  EditorState,
  EditorView,
  highlightSpecialChars,
  HighlightStyle,
  history,
  historyKeymap,
  keymap,
  markdown,
  markdownLanguage,
  placeholder,
  RangeSetBuilder,
  StateField,
  syntaxHighlighting,
  tags,
} from "./vendor/libs.js";
import {
  getAlignmentAt,
  parseAlignmentBlocks,
  type Alignment,
  type AlignmentBlock,
} from "./alignment.js";

const markdownEditorTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "var(--bg)",
    color: "var(--text)",
  },
  "&.cm-focused": {
    outline: "none",
  },
  ".cm-scroller": {
    overflow: "auto",
    overscrollBehavior: "contain",
    fontFamily: "var(--font-mono)",
    fontSize: "14px",
    lineHeight: "1.78",
  },
  ".cm-content": {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "840px",
    margin: "0 auto",
    padding: "28px clamp(20px, 3vw, 36px) 120px",
    caretColor: "var(--text)",
  },
  ".cm-line": {
    padding: "0",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--text)",
    borderLeftWidth: "1.5px",
  },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
    {
      backgroundColor: "var(--selection)",
    },
  ".cm-selectionMatch": {
    backgroundColor: "var(--hover)",
  },
  ".cm-placeholder": {
    color: "var(--text-faint)",
    fontStyle: "normal",
  },
  ".cm-specialChar": {
    color: "var(--text-faint)",
  },
  ".cm-line.cm-align-center": {
    textAlign: "center",
  },
  ".cm-line.cm-align-right": {
    textAlign: "right",
  },
  ".cm-line.cm-align-justify": {
    textAlign: "justify",
  },
  ".cm-line.cm-align-directive": {
    color: "var(--text-faint)",
    fontFamily: "var(--font-ui)",
    fontSize: "11px",
    letterSpacing: "0.04em",
  },
});

function buildAlignmentDecorations(state: EditorState) {
  const builder = new RangeSetBuilder<Decoration>();
  const blocks = parseAlignmentBlocks(state.doc.toString());
  if (blocks.length === 0) {
    return builder.finish();
  }

  const directiveLines = new Map<number, string>();
  const contentAlignment = new Map<number, { align: Alignment; depth: number }>();

  for (const block of blocks) {
    const openLine = block.openLine + 1;
    const closeLine = block.closeLine + 1;
    directiveLines.set(openLine, "cm-align-directive cm-align-open");
    directiveLines.set(closeLine, "cm-align-directive cm-align-close");

    for (let lineNumber = block.openLine + 2; lineNumber <= block.closeLine; lineNumber += 1) {
      if (lineNumber < 1 || lineNumber > state.doc.lines) {
        continue;
      }
      const current = contentAlignment.get(lineNumber);
      if (!current || block.depth >= current.depth) {
        contentAlignment.set(lineNumber, { align: block.align, depth: block.depth });
      }
    }
  }

  let fence: { char: string; length: number } | null = null;

  for (let lineNumber = 1; lineNumber <= state.doc.lines; lineNumber += 1) {
    const line = state.doc.line(lineNumber);
    const text = line.text;
    let codeLine = false;

    if (fence) {
      codeLine = true;
      const close = new RegExp(`^ {0,3}${fence.char}{${fence.length},}[ \\t]*$`);
      if (close.test(text)) {
        fence = null;
      }
    } else {
      const open = /^ {0,3}(`{3,}|~{3,})/.exec(text);
      if (open) {
        fence = { char: open[1][0], length: open[1].length };
        codeLine = true;
      }
    }

    const classes: string[] = [];
    const directiveClass = directiveLines.get(lineNumber);
    if (directiveClass) {
      classes.push(directiveClass);
    }

    const alignment = contentAlignment.get(lineNumber);
    if (!codeLine && !directiveClass && alignment && alignment.align !== "left") {
      classes.push(`cm-align-${alignment.align}`);
    }

    if (classes.length > 0) {
      builder.add(line.from, line.from, Decoration.line({ class: classes.join(" ") }));
    }
  }

  return builder.finish();
}

const alignmentDecorationField = StateField.define({
  create(state) {
    return buildAlignmentDecorations(state);
  },
  update(decorations, transaction) {
    return transaction.docChanged ? buildAlignmentDecorations(transaction.state) : decorations;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const markdownHighlightStyle = HighlightStyle.define([
  { tag: tags.heading, color: "var(--text)", fontWeight: "650" },
  { tag: [tags.heading1, tags.heading2], fontWeight: "700" },
  { tag: tags.strong, color: "var(--text)", fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  {
    tag: tags.strikethrough,
    color: "var(--text-secondary)",
    textDecoration: "line-through",
  },
  {
    tag: tags.link,
    color: "var(--text-secondary)",
    textDecoration: "underline",
    textUnderlineOffset: "3px",
  },
  { tag: tags.url, color: "var(--text-faint)" },
  { tag: tags.monospace, color: "var(--text)" },
  { tag: tags.quote, color: "var(--text-secondary)", fontStyle: "italic" },
  { tag: [tags.meta, tags.processingInstruction], color: "var(--text-faint)" },
  { tag: tags.contentSeparator, color: "var(--text-faint)" },
  { tag: tags.comment, color: "var(--text-faint)", fontStyle: "italic" },
]);

type InlineType = "bold" | "italic" | "code";

export type FormatType = "bold" | "italic" | "heading" | "link" | "code" | "bullet" | "quote";

function countRunBefore(state: EditorState, position: number, character: string): number {
  let count = 0;
  let index = position - 1;
  while (index >= 0 && state.sliceDoc(index, index + 1) === character) {
    count += 1;
    index -= 1;
  }
  return count;
}

function countRunAfter(state: EditorState, position: number, character: string): number {
  let count = 0;
  let index = position;
  const length = state.doc.length;
  while (index < length && state.sliceDoc(index, index + 1) === character) {
    count += 1;
    index += 1;
  }
  return count;
}

function toggleInlineMarker(view: EditorView, type: InlineType) {
  const { state } = view;
  const { from, to } = state.selection.main;
  const hasSelection = from !== to;
  const marker = type === "bold" ? "**" : type === "italic" ? "*" : "`";
  let removeCount = 0;

  if (hasSelection) {
    if (type === "bold") {
      if (countRunBefore(state, from, "*") >= 2 && countRunAfter(state, to, "*") >= 2) {
        removeCount = 2;
      }
    } else if (type === "italic") {
      const before = countRunBefore(state, from, "*");
      const after = countRunAfter(state, to, "*");
      if (before % 2 === 1 && after % 2 === 1) {
        removeCount = 1;
      }
    } else if (
      countRunBefore(state, from, "`") >= 1 &&
      countRunAfter(state, to, "`") >= 1
    ) {
      removeCount = 1;
    }
  }

  if (removeCount > 0) {
    view.dispatch({
      changes: [
        { from: from - removeCount, to: from, insert: "" },
        { from: to, to: to + removeCount, insert: "" },
      ],
      selection: { anchor: from - removeCount, head: to - removeCount },
      scrollIntoView: true,
    });
  } else {
    view.dispatch({
      changes: {
        from,
        to,
        insert: marker + state.sliceDoc(from, to) + marker,
      },
      selection: {
        anchor: from + marker.length,
        head: to + marker.length,
      },
      scrollIntoView: true,
    });
  }

  view.focus();
}

function getSelectedLines(state: EditorState): Line[] {
  const { from, to } = state.selection.main;
  const firstLine = state.doc.lineAt(from);
  const lastLine = state.doc.lineAt(to > from ? to - 1 : to);
  const lines: Line[] = [];

  for (let number = firstLine.number; number <= lastLine.number; number += 1) {
    lines.push(state.doc.line(number));
  }

  return lines;
}

function getBlockTargets(state: EditorState): Line[] {
  const selectedLines = getSelectedLines(state);
  const nonEmptyLines = selectedLines.filter((line) => line.text.trim() !== "");
  return nonEmptyLines.length > 0 ? nonEmptyLines : [state.doc.lineAt(state.selection.main.from)];
}

function dispatchLineChanges(view: EditorView, specs: ChangeSpec[]) {
  if (specs.length === 0) {
    view.focus();
    return;
  }

  const changes = view.state.changes(specs);
  view.dispatch({
    changes,
    selection: view.state.selection.map(changes, 1),
    scrollIntoView: true,
  });
  view.focus();
}

function applyHeading(view: EditorView) {
  const { state } = view;
  const targets = getBlockTargets(state);
  const allH2 = targets.every((line) => /^##\s+/.test(line.text));
  const specs: ChangeSpec[] = [];

  for (const line of targets) {
    const match = line.text.match(/^(#{1,6})\s+/);

    if (allH2 && match) {
      specs.push({
        from: line.from,
        to: line.from + match[0].length,
        insert: "",
      });
    } else if (match) {
      if (match[0] !== "## ") {
        specs.push({
          from: line.from,
          to: line.from + match[0].length,
          insert: "## ",
        });
      }
    } else {
      specs.push({ from: line.from, to: line.from, insert: "## " });
    }
  }

  dispatchLineChanges(view, specs);
}

function applyBulletList(view: EditorView) {
  const { state } = view;
  const targets = getBlockTargets(state);
  const bulletPattern = /^(\s*)([-*+])\s+/;
  const orderedPattern = /^(\s*)\d+[.)]\s+/;
  const allBulleted = targets.every((line) => bulletPattern.test(line.text));
  const specs: ChangeSpec[] = [];

  for (const line of targets) {
    const bulletMatch = line.text.match(bulletPattern);
    const orderedMatch = line.text.match(orderedPattern);

    if (allBulleted) {
      if (bulletMatch) {
        specs.push({
          from: line.from + bulletMatch[1].length,
          to: line.from + bulletMatch[0].length,
          insert: "",
        });
      }
    } else if (bulletMatch) {
      continue;
    } else if (orderedMatch) {
      specs.push({
        from: line.from + orderedMatch[1].length,
        to: line.from + orderedMatch[0].length,
        insert: "- ",
      });
    } else {
      const indent = line.text.match(/^\s*/)![0].length;
      specs.push({ from: line.from + indent, to: line.from + indent, insert: "- " });
    }
  }

  dispatchLineChanges(view, specs);
}

function applyBlockquote(view: EditorView) {
  const { state } = view;
  const targets = getBlockTargets(state);
  const quotePattern = /^>\s?/;
  const allQuoted = targets.every((line) => quotePattern.test(line.text));
  const specs: ChangeSpec[] = [];

  for (const line of targets) {
    const match = line.text.match(quotePattern);

    if (allQuoted) {
      if (match) {
        specs.push({
          from: line.from,
          to: line.from + match[0].length,
          insert: "",
        });
      }
    } else if (!match) {
      specs.push({ from: line.from, to: line.from, insert: "> " });
    }
  }

  dispatchLineChanges(view, specs);
}

function applyCode(view: EditorView) {
  const { state } = view;
  const { from, to } = state.selection.main;
  const selected = state.sliceDoc(from, to);

  if (!selected.includes("\n")) {
    toggleInlineMarker(view, "code");
    return;
  }

  const firstLine = state.doc.lineAt(from);
  let lastLine = state.doc.lineAt(to);

  if (to > from && lastLine.from === to) {
    lastLine = state.doc.lineAt(to - 1);
  }

  const blockFrom = firstLine.from;
  const blockTo = lastLine.to;
  const block = state.sliceDoc(blockFrom, blockTo);
  const isFenced =
    firstLine.text.trimStart().startsWith("```") &&
    lastLine.text.trim() === "```" &&
    lastLine.number > firstLine.number;

  if (isFenced) {
    const innerStart = firstLine.to + 1;
    const innerEnd = Math.max(innerStart, lastLine.from - 1);
    const inner = state.sliceDoc(innerStart, innerEnd);
    view.dispatch({
      changes: { from: blockFrom, to: blockTo, insert: inner },
      selection: { anchor: blockFrom, head: blockFrom + inner.length },
      scrollIntoView: true,
    });
    view.focus();
    return;
  }

  const lineBefore = firstLine.number > 1 ? state.doc.line(firstLine.number - 1) : null;
  const lineAfter =
    lastLine.number < state.doc.lines ? state.doc.line(lastLine.number + 1) : null;

  if (
    lineBefore &&
    lineAfter &&
    lineBefore.text.trimStart().startsWith("```") &&
    lineAfter.text.trim() === "```"
  ) {
    const inner = state.sliceDoc(firstLine.from, lastLine.to);
    view.dispatch({
      changes: { from: lineBefore.from, to: lineAfter.to, insert: inner },
      selection: { anchor: lineBefore.from, head: lineBefore.from + inner.length },
      scrollIntoView: true,
    });
    view.focus();
    return;
  }

  const fence = "```";
  const replacement = `${fence}\n${block}\n${fence}`;
  view.dispatch({
    changes: { from: blockFrom, to: blockTo, insert: replacement },
    selection: {
      anchor: blockFrom + fence.length + 1,
      head: blockFrom + fence.length + 1 + block.length,
    },
    scrollIntoView: true,
  });
  view.focus();
}

function mergedRemovalRanges(
  state: EditorState,
  lineNumbers: number[],
): Array<{ from: number; to: number }> {
  const ranges = lineNumbers
    .map((lineNumber) => {
      const number = Math.max(1, Math.min(state.doc.lines, lineNumber));
      const line = state.doc.line(number);

      if (line.number < state.doc.lines) {
        return {
          from: line.from,
          to: Math.min(state.doc.length, line.to + state.lineBreak.length),
        };
      }

      if (line.number > 1) {
        const previous = state.doc.line(line.number - 1);
        return { from: previous.to, to: line.to };
      }

      return { from: line.from, to: line.to };
    })
    .filter((range) => range.to > range.from)
    .sort((first, second) => first.from - second.from);

  const merged: Array<{ from: number; to: number }> = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range.from <= last.to) {
      last.to = Math.max(last.to, range.to);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

function outermostBlocks(blocks: AlignmentBlock[]): AlignmentBlock[] {
  return blocks.filter(
    (block) =>
      !blocks.some(
        (other) =>
          other !== block &&
          other.openLine < block.openLine &&
          other.closeLine > block.closeLine,
      ),
  );
}

function applyAlignmentToView(
  view: EditorView,
  align: Alignment,
  range?: { from: number; to: number },
  { focus = true, toggle = true }: { focus?: boolean; toggle?: boolean } = {},
) {
  const { state } = view;
  const selection = range ?? state.selection.main;
  const from = Math.max(0, Math.min(selection.from, state.doc.length));
  const to = Math.max(from, Math.min(selection.to, state.doc.length));
  const firstLine = state.doc.lineAt(from).number;
  const lastLine = state.doc.lineAt(to > from ? to - 1 : to).number;
  const blocks = parseAlignmentBlocks(state.doc.toString());
  const intersecting = (block: AlignmentBlock) =>
    block.openLine + 1 <= lastLine && block.closeLine + 1 >= firstLine;

  let specs: Array<{ from: number; to: number; insert: string }> = [];
  let handled = false;

  const containing = blocks
    .filter(
      (block) => block.openLine + 1 <= firstLine && block.closeLine + 1 >= lastLine,
    )
    .sort((first, second) => second.depth - first.depth);

  if (containing.length > 0) {
    const target = containing[0];
    if (align === "left" || (toggle && target.align === align)) {
      const ranges = mergedRemovalRanges(state, [
        target.openLine + 1,
        target.closeLine + 1,
      ]);
      specs = ranges.map((entry) => ({ from: entry.from, to: entry.to, insert: "" }));
    } else if (target.align !== align) {
      specs = [
        {
          from: target.openFrom,
          to: target.openTo,
          insert: `::: ${align}`,
        },
      ];
    }
    handled = true;
  }

  if (!handled) {
    const matches = blocks.filter(intersecting);
    if (matches.length > 0) {
      const tops = outermostBlocks(matches);
      if (align === "left") {
        const linesToRemove: number[] = [];
        for (const block of tops) {
          linesToRemove.push(block.openLine + 1, block.closeLine + 1);
        }
        const ranges = mergedRemovalRanges(state, linesToRemove);
        specs = ranges.map((entry) => ({ from: entry.from, to: entry.to, insert: "" }));
      } else {
        specs = tops
          .filter((block) => toggle || block.align !== align)
          .map((block) => ({
            from: block.openFrom,
            to: block.openTo,
            insert: `::: ${align}`,
          }));
      }
      handled = true;
    }
  }

  if (!handled) {
    if (align === "left") {
      if (focus) {
        view.focus();
      }
      return;
    }

    let startLineNumber = firstLine;
    let endLineNumber = lastLine;
    while (
      startLineNumber <= endLineNumber &&
      state.doc.line(startLineNumber).text.trim() === ""
    ) {
      startLineNumber += 1;
    }
    while (
      endLineNumber >= startLineNumber &&
      state.doc.line(endLineNumber).text.trim() === ""
    ) {
      endLineNumber -= 1;
    }

    if (startLineNumber > endLineNumber) {
      if (focus) {
        view.focus();
      }
      return;
    }

    const startLine = state.doc.line(startLineNumber);
    const endLine = state.doc.line(endLineNumber);
    specs = [
      { from: startLine.from, to: startLine.from, insert: `::: ${align}\n` },
      { from: endLine.to, to: endLine.to, insert: "\n:::" },
    ];
  }

  if (specs.length === 0) {
    if (focus) {
      view.focus();
    }
    return;
  }

  specs.sort((first, second) => first.from - second.from);
  view.dispatch({ changes: specs, scrollIntoView: true });
  if (focus) {
    view.focus();
  }
}

function applyLink(view: EditorView) {
  const { state } = view;
  const { from, to } = state.selection.main;
  const selected = state.sliceDoc(from, to);
  const isSelection = from !== to;
  const label = isSelection ? selected.replace(/\n+/g, " ").replace(/\]/g, "\\]") : "text";
  const prefix = `[${label}](`;
  const url = "url";
  const insert = `${prefix}${url})`;
  const urlStart = from + prefix.length;

  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: urlStart, head: urlStart + url.length },
    scrollIntoView: true,
  });
  view.focus();
}

function applyFormatToView(view: EditorView, type: FormatType): boolean {
  switch (type) {
    case "bold":
      toggleInlineMarker(view, "bold");
      return true;
    case "italic":
      toggleInlineMarker(view, "italic");
      return true;
    case "heading":
      applyHeading(view);
      return true;
    case "link":
      applyLink(view);
      return true;
    case "code":
      applyCode(view);
      return true;
    case "bullet":
      applyBulletList(view);
      return true;
    case "quote":
      applyBlockquote(view);
      return true;
    default:
      return false;
  }
}

function runFormat(view: EditorView, type: FormatType): boolean {
  applyFormatToView(view, type);
  return true;
}

const formattingKeymap = [
  { key: "Mod-b", run: (view: EditorView) => runFormat(view, "bold") },
  { key: "Mod-i", run: (view: EditorView) => runFormat(view, "italic") },
  { key: "Mod-k", run: (view: EditorView) => runFormat(view, "link") },
  { key: "Mod-e", run: (view: EditorView) => runFormat(view, "code") },
];

type EditorOptions = {
  parent?: HTMLElement;
  initialContent?: string;
  onChange?: (value: string) => void;
  onSelectionChange?: (alignment: Alignment) => void;
  onImageFile?: (file: File) => Promise<string | null>;
};

function alignmentAtState(state: EditorState): Alignment {
  const line = state.doc.lineAt(state.selection.main.head);
  return getAlignmentAt(state.doc.toString(), line.number - 1);
}

function firstImageFile(data: DataTransfer | null): File | null {
  if (!data) {
    return null;
  }

  for (const file of Array.from(data.files ?? [])) {
    if (file.type.startsWith("image/")) {
      return file;
    }
  }

  for (const item of Array.from(data.items ?? [])) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) {
        return file;
      }
    }
  }

  return null;
}

function insertBlockAt(view: EditorView, markdown: string, from: number, to: number) {
  const length = view.state.doc.length;
  const safeFrom = Math.max(0, Math.min(from, length));
  const safeTo = Math.max(safeFrom, Math.min(to, length));

  let prefix = "";
  if (safeFrom > 0) {
    const beforeTwo = view.state.sliceDoc(Math.max(0, safeFrom - 2), safeFrom);
    if (beforeTwo === "\n\n") {
      prefix = "";
    } else if (beforeTwo.endsWith("\n")) {
      prefix = "\n";
    } else {
      prefix = "\n\n";
    }
  }

  let suffix = "";
  if (safeTo < length) {
    const afterTwo = view.state.sliceDoc(safeTo, Math.min(length, safeTo + 2));
    if (afterTwo === "\n\n") {
      suffix = "";
    } else if (afterTwo.startsWith("\n")) {
      suffix = "\n";
    } else {
      suffix = "\n\n";
    }
  }

  const insert = `${prefix}${markdown}${suffix}`;

  view.dispatch({
    changes: { from: safeFrom, to: safeTo, insert },
    selection: { anchor: safeFrom + insert.length },
    scrollIntoView: true,
  });
  view.focus();
}

export function createEditor({
  parent,
  initialContent = "",
  onChange = () => {},
  onSelectionChange = () => {},
  onImageFile,
}: EditorOptions = {}) {
  if (!parent) {
    throw new Error("Markup editor: a parent element is required.");
  }

  async function handleImageFile(
    file: File,
    view: EditorView,
    from: number,
    to: number,
  ) {
    if (!onImageFile) {
      return;
    }

    try {
      const markdown = await onImageFile(file);
      if (markdown) {
        insertBlockAt(view, markdown, from, to);
      }
    } catch (error) {
      console.error("Markup: could not insert an image.", error);
    }
  }

  const extensions = [
    history(),
    drawSelection(),
    dropCursor(),
    highlightSpecialChars(),
    EditorState.tabSize.of(2),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({
      "aria-label": "Markdown content",
      spellcheck: "true",
    }),
    markdown({ base: markdownLanguage }),
    syntaxHighlighting(markdownHighlightStyle),
    markdownEditorTheme,
    alignmentDecorationField,
    placeholder("Start writing…"),
    keymap.of([...formattingKeymap, ...defaultKeymap, ...historyKeymap]),
    EditorView.domEventHandlers({
      paste(event, view) {
        if (!onImageFile) {
          return false;
        }
        const file = firstImageFile((event as ClipboardEvent).clipboardData);
        if (!file) {
          return false;
        }
        event.preventDefault();
        const { from, to } = view.state.selection.main;
        void handleImageFile(file, view, from, to);
        return true;
      },
      drop(event, view) {
        if (!onImageFile) {
          return false;
        }
        const dropEvent = event as DragEvent;
        const file = firstImageFile(dropEvent.dataTransfer);
        if (!file) {
          return false;
        }
        event.preventDefault();
        const position =
          view.posAtCoords({ x: dropEvent.clientX, y: dropEvent.clientY }) ??
          view.state.selection.main.from;
        void handleImageFile(file, view, position, position);
        return true;
      },
      dragover(event) {
        if (onImageFile && firstImageFile((event as DragEvent).dataTransfer)) {
          event.preventDefault();
          return true;
        }
        return false;
      },
    }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        onChange(update.state.doc.toString());
      }
      if (update.docChanged || update.selectionSet) {
        onSelectionChange(alignmentAtState(update.state));
      }
    }),
  ];

  function createState(content: string) {
    return EditorState.create({
      doc: typeof content === "string" ? content : "",
      extensions,
    });
  }

  const view = new EditorView({
    state: createState(initialContent),
    parent,
  });

  onSelectionChange(alignmentAtState(view.state));

  return {
    getContent() {
      return view.state.doc.toString();
    },
    loadDocument(content: string) {
      view.setState(createState(content));
      view.scrollDOM.scrollTop = 0;
      view.scrollDOM.scrollLeft = 0;
      onSelectionChange(alignmentAtState(view.state));
    },
    applyFormat(type: FormatType) {
      return applyFormatToView(view, type);
    },
    applyAlignment(
      alignment: Alignment,
      range?: { from: number; to: number },
      options?: { focus?: boolean; toggle?: boolean },
    ) {
      applyAlignmentToView(view, alignment, range, options);
    },
    getActiveAlignment() {
      return alignmentAtState(view.state);
    },
    getSelection() {
      const { from, to } = view.state.selection.main;
      return { from, to };
    },
    setSelection(from: number, to: number) {
      view.dispatch({
        selection: { anchor: Math.max(0, from), head: Math.max(0, to) },
        scrollIntoView: true,
      });
    },
    replaceRange(from: number, to: number, insert: string) {
      view.dispatch({ changes: { from, to, insert }, scrollIntoView: true });
    },
    replaceAll(content: string) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: content },
      });
    },
    insertBlock(content: string) {
      const { from, to } = view.state.selection.main;
      insertBlockAt(view, content, from, to);
    },
    focus() {
      view.focus();
    },
    resetScroll() {
      view.scrollDOM.scrollTop = 0;
      view.scrollDOM.scrollLeft = 0;
    },
    refresh() {
      view.requestMeasure();
    },
    destroy() {
      view.destroy();
    },
  };
}

export type Editor = ReturnType<typeof createEditor>;
