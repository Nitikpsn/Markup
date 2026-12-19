import type { ChangeSpec, Line } from "@codemirror/state";
import {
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
  syntaxHighlighting,
  tags,
} from "./vendor/libs.js";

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
};

export function createEditor({
  parent,
  initialContent = "",
  onChange = () => {},
}: EditorOptions = {}) {
  if (!parent) {
    throw new Error("Markup editor: a parent element is required.");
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
    placeholder("Start writing…"),
    keymap.of([...formattingKeymap, ...defaultKeymap, ...historyKeymap]),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        onChange(update.state.doc.toString());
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

  return {
    getContent() {
      return view.state.doc.toString();
    },
    loadDocument(content: string) {
      view.setState(createState(content));
      view.scrollDOM.scrollTop = 0;
      view.scrollDOM.scrollLeft = 0;
    },
    applyFormat(type: FormatType) {
      return applyFormatToView(view, type);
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
