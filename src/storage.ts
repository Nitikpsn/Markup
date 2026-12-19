export type ViewMode = "write" | "split" | "preview";
export type Theme = "light" | "dark";

export type Doc = {
  id: string;
  title: string;
  content: string;
  createdAt: number;
  updatedAt: number;
};

const KEYS = {
  documents: "markup.documents.v1",
  activeDocument: "markup.active-document.v1",
  theme: "markup.theme",
  view: "markup.view.v1",
  sidebarCollapsed: "markup.sidebar-collapsed.v1",
};

const VIEW_MODES: ViewMode[] = ["write", "split", "preview"];

function read<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch (error) {
    console.warn(`Markup: could not read "${key}" from local storage.`, error);
    return fallback;
  }
}

function write(key: string, value: unknown) {
  // Let it throw so the UI can show that saving failed.
  window.localStorage.setItem(key, JSON.stringify(value));
}

function timestamp(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function normalizeDocuments(value: unknown): Doc[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const seen = new Set<string>();
  const docs: Doc[] = [];

  for (const item of value) {
    if (!item || typeof item !== "object") {
      continue;
    }

    const row = item as Record<string, unknown>;
    if (typeof row.id !== "string") {
      continue;
    }

    const id = row.id.trim();
    if (!id || seen.has(id)) {
      continue;
    }

    seen.add(id);
    const now = Date.now();
    const createdAt = timestamp(row.createdAt, now);
    const updatedAt = timestamp(row.updatedAt, createdAt);

    docs.push({
      id,
      title: typeof row.title === "string" ? row.title : "",
      content: typeof row.content === "string" ? row.content : "",
      createdAt,
      updatedAt,
    });
  }

  return docs;
}

export function loadDocuments(): Doc[] {
  return normalizeDocuments(read<unknown>(KEYS.documents, []));
}

export function saveDocuments(docs: Doc[]) {
  write(
    KEYS.documents,
    docs.map(({ id, title, content, createdAt, updatedAt }) => ({
      id,
      title,
      content,
      createdAt,
      updatedAt,
    })),
  );
}

export function loadActiveDocumentId(): string | null {
  const value = read<unknown>(KEYS.activeDocument, null);
  return typeof value === "string" && value ? value : null;
}

export function saveActiveDocumentId(id: string | null) {
  write(KEYS.activeDocument, id);
}

export function loadTheme(): Theme | null {
  const value = read<unknown>(KEYS.theme, null);
  return value === "light" || value === "dark" ? value : null;
}

export function saveTheme(theme: Theme) {
  write(KEYS.theme, theme);
}

export function isViewMode(value: unknown): value is ViewMode {
  return typeof value === "string" && (VIEW_MODES as string[]).includes(value);
}

export function loadView(): ViewMode | null {
  const value = read<unknown>(KEYS.view, null);
  return isViewMode(value) ? value : null;
}

export function saveView(view: ViewMode) {
  if (isViewMode(view)) {
    write(KEYS.view, view);
  }
}

export function loadSidebarCollapsed(): boolean {
  return read<unknown>(KEYS.sidebarCollapsed, false) === true;
}

export function saveSidebarCollapsed(collapsed: boolean) {
  write(KEYS.sidebarCollapsed, Boolean(collapsed));
}

