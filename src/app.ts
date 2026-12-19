import { createEditor, type Editor, type FormatType } from "./editor.js";
import { createPreview, type Preview } from "./preview.js";
import {
  isViewMode,
  loadActiveDocumentId,
  loadDocuments,
  loadSidebarCollapsed,
  loadTheme,   
  loadView,
  saveActiveDocumentId,
  saveDocuments,
  saveSidebarCollapsed,
  saveTheme,
  saveView,
  type Doc,
  type Theme,
  type ViewMode,
} from "./storage.js";

const AUTOSAVE_DELAY = 600;
const VIEW_MODES: ViewMode[] = ["write", "split", "preview"];

type SaveState = "saved" | "saving" | "error";

const SAVE_LABELS: Record<SaveState, string> = {
  saved: "Saved",
  saving: "Saving…",
  error: "Not saved",
};

const SAVE_TITLES: Record<SaveState, string> = {
  saved: "All changes saved locally",
  saving: "Saving changes locally…",
  error: "Changes could not be saved in this browser",
};

const mobileQuery = window.matchMedia("(max-width: 1023px)");
const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

const dateFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});
const dateWithYearFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});
const fullDateFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function byId<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) {
    throw new Error(`Markup: missing element #${id}.`);
  }
  return found as T;
}

const elements = {
  app: byId<HTMLDivElement>("app"),
  main: byId<HTMLDivElement>("main"),
  sidebar: byId<HTMLElement>("sidebar"),
  sidebarClose: byId<HTMLButtonElement>("sidebar-close"),
  sidebarOverlay: byId<HTMLDivElement>("sidebar-overlay"),
  sidebarToggle: byId<HTMLButtonElement>("sidebar-toggle"),
  newDocument: byId<HTMLButtonElement>("new-document"),
  documentsCount: byId<HTMLSpanElement>("documents-count"),
  documentList: byId<HTMLUListElement>("document-list"),
  titleInput: byId<HTMLInputElement>("document-title"),
  saveStatus: byId<HTMLDivElement>("save-status"),
  saveLabel: byId<HTMLSpanElement>("save-label"),
  themeToggle: byId<HTMLButtonElement>("theme-toggle"),
  themeColorMeta: byId<HTMLMetaElement>("meta-theme-color"),
  downloadButton: byId<HTMLButtonElement>("download-button"),
  formatButtons: Array.from(document.querySelectorAll<HTMLButtonElement>("[data-format]")),
  viewButtons: Array.from(
    document.querySelectorAll<HTMLButtonElement>(".view-switch [data-view]"),
  ),
  workspace: byId<HTMLElement>("workspace"),
  editorHost: byId<HTMLDivElement>("editor"),
  preview: byId<HTMLElement>("preview"),
  wordCount: byId<HTMLSpanElement>("word-count"),
  characterCount: byId<HTMLSpanElement>("character-count"),
  deleteDialog: byId<HTMLDialogElement>("delete-dialog"),
  deleteDialogDescription: byId<HTMLParagraphElement>("delete-dialog-description"),
  toast: byId<HTMLDivElement>("toast"),
};

let documents: Doc[] = [];
let activeId: string | null = null;
let currentTheme: Theme = "light";
let currentView: ViewMode = "split";
let saveTimer: number | undefined;
let toastTimer: number | undefined;
let isDirty = false;
let loadingDocument = false;
let storageErrorAnnounced = false;
let themeChosen = false;
let pendingDeleteId: string | null = null;
let editor: Editor | null = null;
let preview: Preview = { render() {} };

function createId(): string {
  if (window.crypto && typeof window.crypto.randomUUID === "function") {
    return window.crypto.randomUUID();
  }
  return `doc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function createBlankDocument(timestamp = Date.now()): Doc {
  return {
    id: createId(),
    title: "",
    content: "",
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function getActiveDocument(): Doc {
  return documents.find((doc) => doc.id === activeId) || documents[0];
}

function getDisplayTitle(doc: Doc): string {
  return doc.title.trim() || "Untitled";
}

function isMobileLayout(): boolean {
  return mobileQuery.matches;
}

function formatRelativeTime(timestamp: number): string {
  const now = Date.now();
  const elapsed = Math.max(0, now - timestamp);
  const seconds = Math.floor(elapsed / 1000);

  if (seconds < 45) {
    return "Just now";
  }

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${Math.max(1, minutes)}m ago`;
  }

  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }

  const days = Math.floor(hours / 24);
  if (days < 7) {
    return `${days}d ago`;
  }

  const date = new Date(timestamp);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return (sameYear ? dateFormatter : dateWithYearFormatter).format(date);
}

function createSvgIcon(name: string, className: string): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", className);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");

  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `assets/icons/icons.svg#${name}`);
  svg.append(use);
  return svg;
}

function setSaveStatus(state: SaveState) {
  elements.saveStatus.dataset.state = state;
  elements.saveLabel.textContent = SAVE_LABELS[state] || SAVE_LABELS.saved;
  elements.saveStatus.title = SAVE_TITLES[state] || SAVE_TITLES.saved;
}

function showToast(message: string) {
  window.clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.hidden = false;
  toastTimer = window.setTimeout(() => {
    elements.toast.hidden = true;
  }, 4000);
}

function handleSaveError(error: unknown) {
  console.error("Markup: failed to save to local storage.", error);
  setSaveStatus("error");

  if (!storageErrorAnnounced) {
    storageErrorAnnounced = true;
    showToast("Changes couldn't be saved in this browser.");
  }
}

function persistNow(): boolean {
  window.clearTimeout(saveTimer);
  saveTimer = undefined;

  try {
    saveDocuments(documents);
    saveActiveDocumentId(activeId);
    isDirty = false;
    setSaveStatus("saved");
    syncActiveDocumentMeta();
    return true;
  } catch (error) {
    handleSaveError(error);
    return false;
  }
}

function scheduleSave() {
  isDirty = true;
  setSaveStatus("saving");
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    saveTimer = undefined;
    if (isDirty) {
      persistNow();
    }
  }, AUTOSAVE_DELAY);
}

function updateWordCounts(content: string) {
  const trimmed = content.trim();
  const words = trimmed ? trimmed.split(/\s+/).length : 0;
  const characters = content.length;

  elements.wordCount.textContent = `${words.toLocaleString()} ${
    words === 1 ? "word" : "words"
  }`;
  elements.characterCount.textContent = `${characters.toLocaleString()} ${
    characters === 1 ? "character" : "characters"
  }`;
}

function updateBrowserTitle() {
  const active = getActiveDocument();
  const title = active.title.trim();
  document.title = title ? `${title} — Markup` : "Markup — Markdown editor";
}

function relativeTimeFor(doc: Doc): string {
  return formatRelativeTime(doc.updatedAt);
}

function renderDocumentList() {
  const fragment = document.createDocumentFragment();

  for (const doc of documents) {
    const active = doc.id === activeId;
    const row = document.createElement("li");
    row.className = `document-row${active ? " is-active" : ""}`;
    row.dataset.documentId = doc.id;

    const selectButton = document.createElement("button");
    selectButton.type = "button";
    selectButton.className = "document-select";
    selectButton.dataset.action = "select";
    if (active) {
      selectButton.setAttribute("aria-current", "true");
    }

    selectButton.append(createSvgIcon("icon-file-text", "icon document-icon"));

    const copy = document.createElement("span");
    copy.className = "document-copy";

    const name = document.createElement("span");
    name.className = "document-name";
    name.textContent = getDisplayTitle(doc);

    const time = document.createElement("span");
    time.className = "document-time";
    time.textContent = relativeTimeFor(doc);
    time.title = fullDateFormatter.format(new Date(doc.updatedAt));

    copy.append(name, time);
    selectButton.append(copy);

    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "icon-button document-delete";
    deleteButton.dataset.action = "delete";
    deleteButton.setAttribute("aria-label", `Delete ${getDisplayTitle(doc)}`);
    deleteButton.title = "Delete document";
    deleteButton.append(createSvgIcon("icon-trash", "icon"));

    row.append(selectButton, deleteButton);
    fragment.append(row);
  }

  elements.documentList.replaceChildren(fragment);
  elements.documentsCount.textContent = String(documents.length);
  refreshRelativeTimes();
}

function syncActiveDocumentMeta() {
  const active = getActiveDocument();
  const rows = elements.documentList.querySelectorAll<HTMLElement>(".document-row");

  for (const row of rows) {
    if (row.dataset.documentId !== active.id) {
      continue;
    }

    const name = row.querySelector<HTMLElement>(".document-name");
    const time = row.querySelector<HTMLElement>(".document-time");
    const deleteButton = row.querySelector<HTMLButtonElement>(".document-delete");

    if (name) {
      name.textContent = getDisplayTitle(active);
    }
    if (time) {
      time.textContent = relativeTimeFor(active);
      time.title = fullDateFormatter.format(new Date(active.updatedAt));
    }
    if (deleteButton) {
      deleteButton.setAttribute("aria-label", `Delete ${getDisplayTitle(active)}`);
    }
  }
}

function refreshRelativeTimes() {
  const byId = new Map(documents.map((doc) => [doc.id, doc]));
  const times = elements.documentList.querySelectorAll<HTMLElement>(".document-time");

  for (const time of times) {
    const row = time.closest<HTMLElement>(".document-row");
    const doc = row?.dataset.documentId ? byId.get(row.dataset.documentId) : undefined;
    if (doc) {
      time.textContent = relativeTimeFor(doc);
    }
  }
}

function focusActiveDocumentButton() {
  const button = elements.documentList.querySelector<HTMLButtonElement>(
    ".document-row.is-active .document-select",
  );
  if (button) {
    button.focus();
  }
}

function updateFormatButtons() {
  const disabled = !editor || currentView === "preview";
  for (const button of elements.formatButtons) {
    button.disabled = disabled;
  }
}

function applyTheme(theme: Theme, { persist = false }: { persist?: boolean } = {}) {
  currentTheme = theme === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = currentTheme;
  elements.themeColorMeta.setAttribute(
    "content",
    currentTheme === "dark" ? "#1b1b19" : "#fcfcfb",
  );

  const label =
    currentTheme === "dark" ? "Switch to light theme" : "Switch to dark theme";
  elements.themeToggle.setAttribute("aria-label", label);
  elements.themeToggle.title = label;

  if (persist) {
    themeChosen = true;
    try {
      saveTheme(currentTheme);
    } catch (error) {
      console.warn("Markup: could not save the theme preference.", error);
    }
  }
}

function applyView(view: ViewMode, { persist = false }: { persist?: boolean } = {}) {
  currentView = VIEW_MODES.includes(view) ? view : "split";
  elements.workspace.dataset.view = currentView;

  for (const button of elements.viewButtons) {
    button.setAttribute("aria-pressed", String(button.dataset.view === currentView));
  }

  updateFormatButtons();

  if (persist) {
    try {
      saveView(currentView);
    } catch (error) {
      console.warn("Markup: could not save the view preference.", error);
    }
  }

  if (currentView !== "preview" && editor) {
    window.requestAnimationFrame(() => editor?.refresh());
  }
}

function showEditorFailure() {
  const message = document.createElement("p");
  message.className = "pane-message";
  message.textContent = "The editor couldn't load. Reload the page to try again.";
  elements.editorHost.replaceChildren(message);
}

function showPreviewFailure() {
  elements.preview.classList.add("preview-empty");
  const message = document.createElement("p");
  message.className = "preview-error";
  message.textContent = "The preview couldn't load. Reload the page to try again.";
  elements.preview.replaceChildren(message);
}

function loadActiveDocument({ focus = false }: { focus?: boolean } = {}) {
  const active = getActiveDocument();

  loadingDocument = true;
  try {
    editor?.loadDocument(active.content);
  } catch (error) {
    console.error("Markup: failed to load the document into the editor.", error);
    showEditorFailure();
  } finally {
    loadingDocument = false;
  }

  preview.render(active.content, { immediate: true });
  updateWordCounts(active.content);
  elements.titleInput.value = active.title;

  const pane = elements.preview.closest<HTMLElement>(".preview-pane");
  if (pane) {
    pane.scrollTop = 0;
  }

  updateBrowserTitle();

  if (focus && editor && currentView !== "preview") {
    editor.focus();
    // CodeMirror puts the old scroll offset back when it gets focus again.
    editor.resetScroll();
  }
}

function handleEditorChange(value: string) {
  if (loadingDocument) {
    return;
  }

  const active = getActiveDocument();
  active.content = value;
  active.updatedAt = Date.now();

  preview.render(value);
  updateWordCounts(value);
  scheduleSave();
}

function selectDocument(id: string) {
  const target = documents.find((doc) => doc.id === id);
  if (!target) {
    return;
  }

  const mobile = isMobileLayout();

  if (id === activeId) {
    if (mobile) {
      closeSidebar({ returnFocus: currentView === "preview" });
    }
    if (currentView !== "preview") {
      editor?.focus();
    }
    return;
  }

  activeId = id;
  persistNow();
  renderDocumentList();

  if (mobile) {
    closeSidebar({ returnFocus: currentView === "preview" });
  }

  const shouldFocusEditor = currentView !== "preview";
  loadActiveDocument({ focus: shouldFocusEditor && !mobile });

  if (shouldFocusEditor) {
    if (mobile) {
      editor?.focus();
    }
  } else if (!mobile) {
    focusActiveDocumentButton();
  }
}

function createNewDocument() {
  const doc = createBlankDocument();
  documents.unshift(doc);
  activeId = doc.id;

  if (isMobileLayout()) {
    closeSidebar({ returnFocus: false });
  }

  persistNow();
  renderDocumentList();
  loadActiveDocument({ focus: false });

  elements.titleInput.focus();
  elements.titleInput.select();
}

function deleteDocument(id: string) {
  const index = documents.findIndex((doc) => doc.id === id);
  if (index === -1) {
    return;
  }

  const mobile = isMobileLayout();
  const deletingActive = id === activeId;
  documents.splice(index, 1);

  if (documents.length === 0) {
    documents.push(createBlankDocument());
  }

  if (deletingActive) {
    const nextIndex = Math.min(index, documents.length - 1);
    activeId = documents[nextIndex].id;
  }

  if (mobile) {
    closeSidebar({ returnFocus: false });
  }

  persistNow();
  renderDocumentList();

  if (deletingActive) {
    loadActiveDocument({ focus: currentView !== "preview" && !mobile });
    if (currentView === "preview") {
      if (mobile) {
        elements.sidebarToggle.focus();
      } else {
        focusActiveDocumentButton();
      }
    } else if (mobile) {
      editor?.focus();
    }
  } else if (mobile) {
    if (currentView !== "preview") {
      editor?.focus();
    } else {
      elements.sidebarToggle.focus();
    }
  } else {
    focusActiveDocumentButton();
  }
}

function requestDelete(doc: Doc) {
  pendingDeleteId = doc.id;
  elements.deleteDialogDescription.textContent = `“${getDisplayTitle(
    doc,
  )}” will be permanently deleted. This cannot be undone.`;

  if (typeof elements.deleteDialog.showModal === "function") {
    elements.deleteDialog.returnValue = "";
    elements.deleteDialog.showModal();
  } else if (window.confirm(elements.deleteDialogDescription.textContent || "")) {
    const id = pendingDeleteId;
    pendingDeleteId = null;
    if (id) {
      deleteDocument(id);
    }
  }
}

function getDownloadFilename(title: string): string {
  const cleaned = title
    .trim()
    .replace(/\.md$/i, "")
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const slug = cleaned
    .slice(0, 80)
    .replace(/\s/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "");

  return `${slug || "untitled"}.md`;
}

function downloadMarkdown() {
  const active = getActiveDocument();

  try {
    const blob = new Blob([active.content], {
      type: "text/markdown;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = getDownloadFilename(active.title);
    link.rel = "noopener";
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
    console.error("Markup: failed to download the Markdown file.", error);
    showToast("Couldn't download this document.");
  }
}

function updateSidebarToggle() {
  const mobile = isMobileLayout();
  const open = elements.app.classList.contains("sidebar-open");
  const collapsed = elements.app.classList.contains("sidebar-collapsed");
  const label = mobile
    ? open
      ? "Close sidebar"
      : "Open sidebar"
    : collapsed
      ? "Show sidebar"
      : "Hide sidebar";
  const expanded = mobile ? open : !collapsed;

  elements.sidebarToggle.setAttribute("aria-label", label);
  elements.sidebarToggle.title = label;
  elements.sidebarToggle.setAttribute("aria-expanded", String(expanded));
}

function openSidebar() {
  if (!isMobileLayout()) {
    return;
  }

  elements.app.classList.add("sidebar-open");
  elements.main.inert = true;
  updateSidebarToggle();
  elements.sidebarClose.focus();
}

function closeSidebar({ returnFocus = true }: { returnFocus?: boolean } = {}) {
  if (!elements.app.classList.contains("sidebar-open")) {
    return;
  }

  elements.app.classList.remove("sidebar-open");
  elements.main.inert = false;
  updateSidebarToggle();

  if (returnFocus) {
    elements.sidebarToggle.focus();
  }
}

function setSidebarCollapsed(collapsed: boolean, { persist = false }: { persist?: boolean } = {}) {
  elements.app.classList.toggle("sidebar-collapsed", collapsed);
  updateSidebarToggle();

  if (persist) {
    try {
      saveSidebarCollapsed(collapsed);
    } catch (error) {
      console.warn("Markup: could not save the sidebar preference.", error);
    }
  }

  if (!collapsed && editor) {
    window.requestAnimationFrame(() => editor?.refresh());
  }
}

function toggleSidebar() {
  if (isMobileLayout()) {
    if (elements.app.classList.contains("sidebar-open")) {
      closeSidebar();
    } else {
      openSidebar();
    }
  } else {
    setSidebarCollapsed(!elements.app.classList.contains("sidebar-collapsed"), {
      persist: true,
    });
  }
}

function handleLayoutChange() {
  if (!isMobileLayout() && elements.app.classList.contains("sidebar-open")) {
    elements.app.classList.remove("sidebar-open");
    elements.main.inert = false;
  }

  updateSidebarToggle();
  if (editor) {
    window.requestAnimationFrame(() => editor?.refresh());
  }
}

function bindEvents() {
  elements.sidebarToggle.addEventListener("click", toggleSidebar);
  elements.sidebarClose.addEventListener("click", () => closeSidebar());
  elements.sidebarOverlay.addEventListener("click", () => closeSidebar());

  elements.newDocument.addEventListener("click", createNewDocument);
  elements.downloadButton.addEventListener("click", downloadMarkdown);

  elements.themeToggle.addEventListener("click", () => {
    applyTheme(currentTheme === "dark" ? "light" : "dark", { persist: true });
  });

  for (const button of elements.viewButtons) {
    button.addEventListener("click", () => {
      const nextView = button.dataset.view;
      if (!isViewMode(nextView)) {
        return;
      }

      applyView(nextView, { persist: true });

      if (nextView !== "preview" && editor) {
        window.requestAnimationFrame(() => {
          editor?.refresh();
          editor?.focus();
        });
      }
    });
  }

  for (const button of elements.formatButtons) {
    button.addEventListener("click", () => {
      if (!editor || currentView === "preview") {
        return;
      }

      const format = button.dataset.format as FormatType | undefined;
      if (format) {
        editor.applyFormat(format);
      }
    });
  }

  const formatToolbar = elements.formatButtons[0]?.parentElement;
  if (formatToolbar) {
    formatToolbar.addEventListener("keydown", (event) => {
      if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) {
        return;
      }

      const enabled = elements.formatButtons.filter((button) => !button.disabled);
      const currentIndex = enabled.indexOf(document.activeElement as HTMLButtonElement);
      if (currentIndex === -1) {
        return;
      }

      let nextIndex = currentIndex;
      if (event.key === "ArrowRight") {
        nextIndex = (currentIndex + 1) % enabled.length;
      } else if (event.key === "ArrowLeft") {
        nextIndex = (currentIndex - 1 + enabled.length) % enabled.length;
      } else if (event.key === "Home") {
        nextIndex = 0;
      } else if (event.key === "End") {
        nextIndex = enabled.length - 1;
      }

      event.preventDefault();
      enabled[nextIndex].focus();
    });
  }

  elements.titleInput.addEventListener("input", () => {
    const active = getActiveDocument();
    active.title = elements.titleInput.value;
    active.updatedAt = Date.now();
    scheduleSave();
    updateBrowserTitle();
    syncActiveDocumentMeta();
  });

  elements.titleInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === "Escape") {
      event.preventDefault();
      elements.titleInput.blur();
      if (editor && currentView !== "preview") {
        editor.focus();
      }
    }
  });

  elements.documentList.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) {
      return;
    }

    const row = target.closest<HTMLElement>(".document-row");
    if (!row) {
      return;
    }

    const id = row.dataset.documentId;
    if (!id) {
      return;
    }

    if (target.closest('[data-action="delete"]')) {
      const doc = documents.find((item) => item.id === id);
      if (doc) {
        requestDelete(doc);
      }
      return;
    }

    if (target.closest('[data-action="select"]')) {
      selectDocument(id);
    }
  });

  elements.deleteDialog.addEventListener("close", () => {
    const id = pendingDeleteId;
    pendingDeleteId = null;

    if (elements.deleteDialog.returnValue === "confirm" && id) {
      deleteDocument(id);
    }
  });

  document.addEventListener("keydown", (event) => {
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      event.key.toLowerCase() === "s"
    ) {
      event.preventDefault();
      persistNow();
      return;
    }

    if (
      event.key === "Escape" &&
      elements.app.classList.contains("sidebar-open") &&
      !elements.deleteDialog.open
    ) {
      closeSidebar();
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && isDirty) {
      persistNow();
    }
  });

  window.addEventListener("pagehide", () => {
    if (isDirty) {
      persistNow();
    }
  });

  mobileQuery.addEventListener("change", handleLayoutChange);

  darkQuery.addEventListener("change", (event) => {
    if (!themeChosen) {
      applyTheme(event.matches ? "dark" : "light");
    }
  });

  window.setInterval(() => {
    if (!document.hidden) {
      refreshRelativeTimes();
    }
  }, 60_000);
}

function initialize() {
  documents = loadDocuments();

  if (documents.length === 0) {
    documents = [createBlankDocument()];
  }

  documents.sort((first, second) => second.updatedAt - first.updatedAt);

  activeId = loadActiveDocumentId();
  if (!documents.some((doc) => doc.id === activeId)) {
    activeId = documents[0].id;
  }

  const active = getActiveDocument();

  const savedTheme = loadTheme();
  themeChosen = savedTheme !== null;
  currentTheme = savedTheme || (darkQuery.matches ? "dark" : "light");
  applyTheme(currentTheme);

  try {
    preview = createPreview({ container: elements.preview });
  } catch (error) {
    console.error("Markup: failed to initialize the preview.", error);
    showPreviewFailure();
  }

  try {
    editor = createEditor({
      parent: elements.editorHost,
      initialContent: active.content,
      onChange: handleEditorChange,
    });
  } catch (error) {
    console.error("Markup: failed to initialize the editor.", error);
    showEditorFailure();
    editor = null;
  }

  const savedView = loadView();
  applyView(savedView || (isMobileLayout() ? "write" : "split"));

  if (!isMobileLayout() && loadSidebarCollapsed()) {
    elements.app.classList.add("sidebar-collapsed");
  }
  updateSidebarToggle();

  elements.titleInput.value = active.title;
  preview.render(active.content, { immediate: true });
  updateWordCounts(active.content);
  updateBrowserTitle();
  renderDocumentList();

  bindEvents();
  persistNow();

  if (editor && currentView !== "preview" && !isMobileLayout()) {
    window.requestAnimationFrame(() => editor?.focus());
  }
}

initialize();

