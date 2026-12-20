import { getAlignmentAt, isAlignment, type Alignment } from "./alignment.js";
import {
  deleteAssets,
  listAssetIds,
  readAssetDataUrl,
  resolveAssetUrl,
  saveAsset,
  validateImageFile,
} from "./assets.js";
import { createEditor, type Editor, type FormatType } from "./editor.js";
import {
  assetSource,
  buildImageMarkdown,
  collectAssetIds,
  parseAssetId,
  removeImageFromSource,
  scanImages,
  type ImageOccurrence,
} from "./images.js";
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
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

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
  imageButton: byId<HTMLButtonElement>("image-button"),
  formatButtons: Array.from(document.querySelectorAll<HTMLButtonElement>("[data-format]")),
  alignButtons: Array.from(document.querySelectorAll<HTMLButtonElement>("[data-align]")),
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
  imageDialog: byId<HTMLDialogElement>("image-dialog"),
  imageForm: byId<HTMLFormElement>("image-form"),
  imageDialogTitle: byId<HTMLHeadingElement>("image-dialog-title"),
  imageDropzone: byId<HTMLLabelElement>("image-dropzone"),
  imageDropzoneLabel: byId<HTMLSpanElement>("image-dropzone-label"),
  imageFile: byId<HTMLInputElement>("image-file"),
  imageFileName: byId<HTMLSpanElement>("image-file-name"),
  imageUrl: byId<HTMLInputElement>("image-url"),
  imagePreviewWrap: byId<HTMLDivElement>("image-preview-wrap"),
  imagePreview: byId<HTMLImageElement>("image-preview"),
  imageError: byId<HTMLParagraphElement>("image-error"),
  imageAlt: byId<HTMLInputElement>("image-alt"),
  imageCaption: byId<HTMLInputElement>("image-caption"),
  imageAlignButtons: Array.from(
    document.querySelectorAll<HTMLButtonElement>("[data-image-align]"),
  ),
  imageWidth: byId<HTMLInputElement>("image-width"),
  imageWidthValue: byId<HTMLOutputElement>("image-width-value"),
  imageRemove: byId<HTMLButtonElement>("image-remove"),
  imageCancel: byId<HTMLButtonElement>("image-cancel"),
  imageSave: byId<HTMLButtonElement>("image-save"),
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
let activeAlignment: Alignment = "left";
let imageDialogEditingIndex: number | null = null;
let editingImage: ImageOccurrence | null = null;
let pendingImageFile: File | null = null;
let previewObjectUrl: string | null = null;
let previewRequestToken = 0;
let imageAlignChoice: Alignment = "left";
let downloadInProgress = false;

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
  for (const button of elements.alignButtons) {
    button.disabled = disabled;
  }
  elements.imageButton.disabled = disabled;
}

function updateActiveAlignment(alignment: Alignment) {
  activeAlignment = alignment;
  for (const button of elements.alignButtons) {
    button.setAttribute("aria-pressed", String(button.dataset.align === activeAlignment));
  }
}

function defaultAltText(name: string): string {
  return name
    .replace(/\.[^.]+$/, "")
    .replace(/[-_]+/g, " ")
    .trim();
}

async function fileToImageMarkdown(file: File): Promise<string | null> {
  const problem = validateImageFile(file);
  if (problem) {
    showToast(problem);
    return null;
  }

  try {
    const asset = await saveAsset(file);
    return buildImageMarkdown({
      alt: defaultAltText(asset.name),
      src: assetSource(asset.id),
    });
  } catch (error) {
    console.error("Markup: failed to save an image in this browser.", error);
    showToast("Couldn't save that image in this browser.");
    return null;
  }
}

async function cleanupUnusedAssets() {
  try {
    const used = new Set<string>();
    for (const doc of documents) {
      for (const id of collectAssetIds(doc.content)) {
        used.add(id);
      }
    }

    const stored = await listAssetIds();
    const unused = stored.filter((id) => !used.has(id));
    if (unused.length > 0) {
      await deleteAssets(unused);
    }
  } catch (error) {
    console.warn("Markup: could not clean up unused images.", error);
  }
}

function validateImageUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return "Choose an image file or enter an image URL.";
  }
  if (/\s/.test(trimmed)) {
    return "The image URL cannot contain spaces.";
  }
  if (URL_SCHEME.test(trimmed) && !/^https?:\/\//i.test(trimmed)) {
    return "Use an http(s) URL or a relative path.";
  }
  return null;
}

function showImageError(message: string) {
  elements.imageError.textContent = message;
  elements.imageError.hidden = false;
}

function clearImageError() {
  elements.imageError.textContent = "";
  elements.imageError.hidden = true;
}

function releasePreviewObjectUrl() {
  if (previewObjectUrl) {
    URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = null;
  }
}

function showImageDialogPreview(source: string | null) {
  if (source) {
    elements.imagePreview.src = source;
    elements.imagePreviewWrap.hidden = false;
  } else {
    elements.imagePreview.removeAttribute("src");
    elements.imagePreviewWrap.hidden = true;
  }
}

function setImageDialogAlignment(alignment: Alignment) {
  imageAlignChoice = alignment;
  for (const button of elements.imageAlignButtons) {
    button.setAttribute(
      "aria-pressed",
      String(button.dataset.imageAlign === alignment),
    );
  }
}

function resetImageDialog() {
  clearImageError();
  releasePreviewObjectUrl();
  pendingImageFile = null;
  editingImage = null;
  imageDialogEditingIndex = null;
  previewRequestToken += 1;
  elements.imageFile.value = "";
  elements.imageFileName.textContent = "";
  elements.imageDropzoneLabel.textContent = "Choose an image or drop it here";
  elements.imageDropzone.classList.remove("is-dragover");
  elements.imageUrl.value = "";
  elements.imageAlt.value = "";
  elements.imageCaption.value = "";
  elements.imageWidth.value = "100";
  elements.imageWidthValue.textContent = "100%";
  elements.imageRemove.hidden = true;
  elements.imageRemove.disabled = false;
  elements.imageSave.disabled = false;
  setImageDialogAlignment("left");
  showImageDialogPreview(null);
}

function clearPendingImageFile() {
  pendingImageFile = null;
  elements.imageFile.value = "";
  elements.imageFileName.textContent = "";
  releasePreviewObjectUrl();
}

function choosePendingImageFile(file: File) {
  clearImageError();
  const problem = validateImageFile(file);
  if (problem) {
    showImageError(problem);
    return;
  }

  clearPendingImageFile();
  pendingImageFile = file;
  elements.imageFileName.textContent = file.name;
  previewObjectUrl = URL.createObjectURL(file);
  showImageDialogPreview(previewObjectUrl);
}

function openImageInsertDialog() {
  if (!editor) {
    return;
  }
  resetImageDialog();         
  elements.imageDialogTitle.textContent = "Insert image";
  elements.imageDropzoneLabel.textContent = "Choose an image or drop it here";
  elements.imageSave.textContent = "Insert";
  if (typeof elements.imageDialog.showModal === "function") {
    elements.imageDialog.showModal();
  }
  elements.imageDropzone.focus();
}

function openImageOptions(index: number) {
  if (!editor) {
    return;
  }
  const source = editor.getContent();
  const occurrence = scanImages(source)[index];
  if (!occurrence) {
    showToast("That image could not be found in the document.");
    return;
  }

  resetImageDialog();
  imageDialogEditingIndex = index;
  editingImage = occurrence;
  elements.imageDialogTitle.textContent = "Image options";
  elements.imageDropzoneLabel.textContent = "Choose a replacement image or drop one here";
  elements.imageSave.textContent = "Save changes";
  elements.imageRemove.hidden = false;
  elements.imageAlt.value = occurrence.alt;
  elements.imageCaption.value = occurrence.title;
  const width = occurrence.width ?? 100;
  elements.imageWidth.value = String(width);
  elements.imageWidthValue.textContent = `${width}%`;
  setImageDialogAlignment(getAlignmentAt(source, occurrence.line));

  const assetId = parseAssetId(occurrence.src);
  if (assetId) {
    elements.imageUrl.value = "";
    const token = ++previewRequestToken;
    void resolveAssetUrl(assetId).then((url) => {
      if (token === previewRequestToken && elements.imageDialog.open) {
        showImageDialogPreview(url);
      }
    });
  } else {
    elements.imageUrl.value = occurrence.src;
    showImageDialogPreview(occurrence.src);
  }

  if (typeof elements.imageDialog.showModal === "function") {
    elements.imageDialog.showModal();
  }
  elements.imageAlt.focus();
  elements.imageAlt.select();
}

function handleImageButtonClick() {
  if (!editor || currentView === "preview") {
    return;
  }

  const source = editor.getContent();
  const selection = editor.getSelection();
  const images = scanImages(source);
  const target = images.find(
    (image) => selection.from >= image.from && selection.from <= image.to,
  );

  if (target) {
    openImageOptions(target.index);
  } else {
    openImageInsertDialog();
  }
}

function closeImageDialog() {
  if (elements.imageDialog.open) {
    elements.imageDialog.close();
  }
}

function handleImageDialogClose() {
  previewRequestToken += 1;
  releasePreviewObjectUrl();
  pendingImageFile = null;
  editingImage = null;
  imageDialogEditingIndex = null;
  elements.imagePreview.removeAttribute("src");
  elements.imagePreviewWrap.hidden = true;
}

async function handleImageSubmit(event: SubmitEvent) {
  event.preventDefault();
  if (!editor) {
    return;
  }

  clearImageError();
  elements.imageSave.disabled = true;

  try {
    let src = "";
    if (pendingImageFile) {
      try {
        const asset = await saveAsset(pendingImageFile);
        src = assetSource(asset.id);
      } catch (error) {
        console.error("Markup: failed to save an image in this browser.", error);
        showImageError(
          error instanceof Error ? error.message : "Couldn't save that image.",
        );
        return;
      }
    } else {
      const url = elements.imageUrl.value.trim();
      if (url) {
        const problem = validateImageUrl(url);
        if (problem) {
          showImageError(problem);
          return;
        }
        src = url;
      } else if (imageDialogEditingIndex !== null && editingImage) {
        src = editingImage.src;
      } else {
        showImageError("Choose an image file or enter an image URL.");
        return;
      }
    }

    const widthValue = Number.parseInt(elements.imageWidth.value, 10);
    const width = Number.isFinite(widthValue) ? widthValue : null;
    const markdown = buildImageMarkdown({
      alt: elements.imageAlt.value.trim(),
      src,
      caption: elements.imageCaption.value.trim(),
      width,
    });

    if (imageDialogEditingIndex === null) {
      const block =
        imageAlignChoice === "left"
          ? markdown
          : `::: ${imageAlignChoice}\n${markdown}\n:::`;
      editor.insertBlock(block);
      closeImageDialog();
      return;
    }

    const occurrence = editingImage;
    const editingIndex = imageDialogEditingIndex;
    if (!occurrence) {
      closeImageDialog();
      return;
    }

    editor.replaceRange(occurrence.from, occurrence.to, markdown);
    const updatedSource = editor.getContent();
    const updated = scanImages(updatedSource)[editingIndex];
    if (updated) {
      editor.applyAlignment(
        imageAlignChoice,
        { from: updated.from, to: updated.to },
        { focus: false, toggle: false },
      );
    }

    closeImageDialog();
    void cleanupUnusedAssets();
  } finally {
    elements.imageSave.disabled = false;
  }
}

function handleImageRemove() {
  if (!editor || imageDialogEditingIndex === null) {
    return;
  }

  const source = editor.getContent();
  const updated = removeImageFromSource(source, imageDialogEditingIndex);
  if (updated !== source) {
    editor.replaceAll(updated);
  }
  closeImageDialog();
  void cleanupUnusedAssets();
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
    button.setAttribute("aria-pressed", String(button.dataset.v152iew === currentView));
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
    editor = null;
    updateFormatButtons();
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
  void cleanupUnusedAssets();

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
  } else {
    const id = pendingDeleteId;
    pendingDeleteId = null;
    if (id && window.confirm(elements.deleteDialogDescription.textContent || "")) {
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

async function downloadMarkdown() {
  if (downloadInProgress) {
    return;
  }

  const active = getActiveDocument();
  downloadInProgress = true;

  try {
    let content = active.content;
    const assetIds = collectAssetIds(content);
    let missingAsset = false;

    for (const id of assetIds) {
      const dataUrl = await readAssetDataUrl(id);
      if (dataUrl) {
        content = content.split(assetSource(id)).join(dataUrl);
      } else {
        missingAsset = true;
      }
    }

    const blob = new Blob([content], {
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

    if (missingAsset) {
      showToast("Downloaded, but some local images could not be embedded.");
    }
  } catch (error) {
    console.error("Markup: failed to download the Markdown file.", error);
    showToast("Couldn't download this document.");
  } finally {
    downloadInProgress = false;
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

  if (editor) {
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
  elements.downloadButton.addEventListener("click", () => {
    void downloadMarkdown();
  });
  elements.imageButton.addEventListener("click", handleImageButtonClick);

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

  for (const button of elements.alignButtons) {
    button.addEventListener("click", () => {
      if (!editor || currentView === "preview") {
        return;
      }

      const alignment = button.dataset.align;
      if (isAlignment(alignment)) {
        editor.applyAlignment(alignment);
      }
    });
  }

  elements.imageDialog.addEventListener("close", handleImageDialogClose);

  elements.imageCancel.addEventListener("click", closeImageDialog);
  elements.imageRemove.addEventListener("click", handleImageRemove);
  elements.imageForm.addEventListener("submit", (event) => {
    void handleImageSubmit(event as SubmitEvent);
  });

  elements.imageFile.addEventListener("change", () => {
    const file = elements.imageFile.files?.[0];
    if (file) {
      choosePendingImageFile(file);
    }
  });

  elements.imageDropzone.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      elements.imageFile.click();
    }
  });

  elements.imageDropzone.addEventListener("dragover", (event) => {
    event.preventDefault();
    elements.imageDropzone.classList.add("is-dragover");
  });

  elements.imageDropzone.addEventListener("dragleave", () => {
    elements.imageDropzone.classList.remove("is-dragover");
  });

  elements.imageDropzone.addEventListener("drop", (event) => {
    event.preventDefault();
    elements.imageDropzone.classList.remove("is-dragover");
    const file = event.dataTransfer?.files?.[0];
    if (!file) {
      return;
    }
    if (!file.type.startsWith("image/")) {
      showImageError("Choose an image file.");
      return;
    }
    choosePendingImageFile(file);
  });

  elements.imageUrl.addEventListener("input", () => {
    clearImageError();
    if (pendingImageFile) {
      clearPendingImageFile();
    }
    const value = elements.imageUrl.value.trim();
    if (!value) {
      if (editingImage) {
        const assetId = parseAssetId(editingImage.src);
        if (assetId) {
          const token = ++previewRequestToken;
          void resolveAssetUrl(assetId).then((url) => {
            if (token === previewRequestToken && elements.imageDialog.open) {
              showImageDialogPreview(url);
            }
          });
          return;
        }
      }
      showImageDialogPreview(null);
      return;
    }
    previewRequestToken += 1;
    showImageDialogPreview(value);
  });

  for (const button of elements.imageAlignButtons) {
    button.addEventListener("click", () => {
      const alignment = button.dataset.imageAlign;
      if (isAlignment(alignment)) {
        setImageDialogAlignment(alignment);
      }
    });
  }

  elements.imageWidth.addEventListener("input", () => {
    elements.imageWidthValue.textContent = `${elements.imageWidth.value}%`;
  });

  const formatToolbar = elements.formatButtons[0]?.parentElement;
  if (formatToolbar) {
    const toolbarButtons = Array.from(
      formatToolbar.querySelectorAll<HTMLButtonElement>("button"),
    );
    formatToolbar.addEventListener("keydown", (event) => {
      if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) {
        return;
      }

      const enabled = toolbarButtons.filter((button) => !button.disabled);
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
    preview = createPreview({
      container: elements.preview,
      onImageSelect: openImageOptions,
      onImageFile: async (file) => {
        const markdown = await fileToImageMarkdown(file);
        if (markdown && editor) {
          editor.insertBlock(markdown);
        }
      },
    });
  } catch (error) {
    console.error("Markup: failed to initialize the preview.", error);
    showPreviewFailure();
  }

  try {
    editor = createEditor({
      parent: elements.editorHost,
      initialContent: active.content,
      onChange: handleEditorChange,
      onSelectionChange: updateActiveAlignment,
      onImageFile: fileToImageMarkdown,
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

