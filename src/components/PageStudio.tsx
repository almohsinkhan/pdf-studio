import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import {
  ArrowDown,
  ArrowUp,
  Check,
  FilePlus2,
  Files,
  ImagePlus,
  ListOrdered,
  RotateCw,
  Save,
  Stamp,
  Trash2,
  Type,
  Undo2,
  X,
} from "lucide-react";
import type {
  Annotation,
  ImageAnnotation,
  TextAnnotationStyle,
} from "../types/annotations";
import {
  addPageNumbers,
  addWatermark,
  exportStudioPages,
  formatPageRanges,
  parsePageSelection,
  protectOrUnlockPdf,
  type StudioPage,
  type StudioSourceDoc,
} from "../utils/pdfTools";
import { exportEditedPdf } from "../utils/pdfSave";
import { PasswordPrompt } from "./PasswordPrompt";
import {
  PdfViewer,
  type PdfPageNumberOverlay,
  type PdfViewerProps,
  type PdfWatermarkOverlay,
} from "./PdfViewer";
import type { ImageAnnotationChanges } from "./ImageAnnotationLayer";
import type { TextAnnotationChanges } from "./TextAnnotationLayer";
import type { EditTool } from "./EditToolbar";
import {
  getFilePdfCacheKey,
  getPdfCacheKey,
  PdfThumbnail,
} from "./PdfThumbnail";

type StudioTool =
  | "rearrange"
  | "merge"
  | "remove"
  | "text"
  | "image"
  | "watermark"
  | "numbers";

const EMPTY_ROTATIONS: Record<number, number> = {};
const EMPTY_DELETED_PAGES = new Set<number>();

type PageNumberPosition =
  | "top-left"
  | "top-center"
  | "top-right"
  | "bottom-left"
  | "bottom-center"
  | "bottom-right";

interface StudioAnnotation {
  pageId: string;
  annotation: Annotation;
}

interface StudioStructure {
  sources: StudioSourceDoc[];
  pages: StudioPage[];
}

interface StudioSnapshot extends StudioStructure {
  annotations: StudioAnnotation[];
}

interface WatermarkConfig {
  enabled: boolean;
  text: string;
  opacity: number;
  fontSize: number;
  angle: number;
  color: string;
  scope: "all" | "range";
  range: string;
}

interface PageNumberConfig {
  enabled: boolean;
  position: PageNumberPosition;
  startNum: number;
  fontSize: number;
  format: "number" | "page" | "fraction";
  scope: "all" | "range";
  range: string;
}

interface PageStudioProps {
  openPdfBytes: Uint8Array | null;
  openPdfName: string | null;
  pdfPassword: string | null;
  onSaveOutput: (bytes: Uint8Array, fileName: string) => Promise<boolean>;
  editorProps: Omit<PdfViewerProps, "editMode" | "activeTool"> | null;
  textStyleDefaults: TextAnnotationStyle;
  onTextStyleChange: (changes: Partial<TextAnnotationStyle>) => void;
}

interface PageCardProps {
  page: StudioPage;
  pageNumber: number;
  source: StudioSourceDoc;
  removeMode: boolean;
  onToggleSelected: (pageId: string) => void;
  onRotate: (pageId: string) => void;
  onToggleDeleted: (pageId: string) => void;
  onDragStart: (pageId: string) => void;
  onDrop: (pageId: string) => void;
}

const PageCard = memo(function PageCard({
  page,
  pageNumber,
  source,
  removeMode,
  onToggleSelected,
  onRotate,
  onToggleDeleted,
  onDragStart,
  onDrop,
}: PageCardProps) {
  return (
    <article
      className={`page-studio-card ${page.deleted ? "deleted" : ""} ${
        page.selected ? "selected" : ""
      }`}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      }}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        const droppedId = event.dataTransfer.getData("text/plain");
        if (droppedId) {
          onDragStart(droppedId);
        }
        onDrop(page.id);
      }}
    >
      <div
        className="page-studio-preview"
        onClick={() =>
          removeMode
            ? onToggleDeleted(page.id)
            : onToggleSelected(page.id)
        }
      >
        <PdfThumbnail
          pdfDoc={source.pdfDoc}
          pdfCacheKey={source.id}
          pageNumber={page.pageIndex + 1}
          className="page-studio-thumbnail-content"
          showPlaceholderPageNumber={false}
          imageRotation={page.rotation}
          cachePageIndex={page.pageIndex}
        />
        <span className="page-studio-number">{pageNumber}</span>
        <label
          className="page-studio-select"
          title={removeMode ? "Select page" : "Select page for bulk actions"}
          onClick={(event) => event.stopPropagation()}
        >
          <input
            type="checkbox"
            checked={page.selected}
            onChange={() => onToggleSelected(page.id)}
            aria-label={`Select page ${pageNumber}`}
          />
          <span aria-hidden="true">
            {page.selected ? <Check size={12} /> : null}
          </span>
        </label>
        {page.deleted && (
          <span className="page-studio-deleted-label">Removed</span>
        )}
      </div>
      <div className="page-studio-caption" title={source.name}>
        {source.name} · page {page.pageIndex + 1}
      </div>
      <div className="page-studio-card-actions">
        <button
          type="button"
          className="page-studio-drag"
          draggable
          title="Drag to reorder"
          aria-label={`Drag page ${pageNumber} to reorder`}
          onDragStart={(event) => {
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", page.id);
            onDragStart(page.id);
          }}
        >
          ⠿
        </button>
        <button
          type="button"
          title="Rotate 90° clockwise"
          aria-label={`Rotate page ${pageNumber}`}
          onClick={() => onRotate(page.id)}
        >
          <RotateCw size={14} />
        </button>
        <button
          type="button"
          className={page.deleted ? "restore" : "delete"}
          title={page.deleted ? "Restore page" : "Remove page"}
          aria-label={`${page.deleted ? "Restore" : "Remove"} page ${pageNumber}`}
          onClick={() => onToggleDeleted(page.id)}
        >
          {page.deleted ? <Undo2 size={14} /> : <Trash2 size={14} />}
        </button>
      </div>
    </article>
  );
});

function messageFromError(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function scopeToPageSet(
  scope: "all" | "range",
  range: string,
  pageCount: number
): Set<number> {
  if (scope === "all") {
    return new Set(Array.from({ length: pageCount }, (_unused, index) => index + 1));
  }
  if (!range.trim()) return new Set();
  try {
    return new Set(parsePageSelection(range, pageCount));
  } catch {
    return new Set();
  }
}

function getImageData(file: File): Promise<{
  dataUrl: string;
  mimeType: ImageAnnotation["mimeType"];
  aspectRatio: number;
}> {
  return new Promise((resolve, reject) => {
    void (async () => {
      const bitmap = await createImageBitmap(file);
      try {
        const sourceType =
          file.type ||
          (file.name.toLowerCase().endsWith(".jpg") ||
          file.name.toLowerCase().endsWith(".jpeg")
            ? "image/jpeg"
            : file.name.toLowerCase().endsWith(".webp")
              ? "image/webp"
              : "image/png");
        if (!["image/png", "image/jpeg", "image/webp"].includes(sourceType)) {
          throw new Error("Choose a PNG, JPEG, or WebP image.");
        }
        if (sourceType === "image/webp") {
          const canvas = document.createElement("canvas");
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          const context = canvas.getContext("2d");
          if (!context) throw new Error("Could not prepare the selected image.");
          context.drawImage(bitmap, 0, 0);
          resolve({
            dataUrl: canvas.toDataURL("image/png"),
            mimeType: "image/png",
            aspectRatio: bitmap.width / bitmap.height,
          });
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result !== "string") {
            reject(new Error("Could not read the selected image."));
            return;
          }
          resolve({
            dataUrl: reader.result,
            mimeType: sourceType as ImageAnnotation["mimeType"],
            aspectRatio: bitmap.width / bitmap.height,
          });
        };
        reader.onerror = () =>
          reject(reader.error ?? new Error("Could not read the selected image."));
        reader.readAsDataURL(file);
      } finally {
        bitmap.close();
      }
    })().catch(reject);
  });
}

export default function PageStudio({
  openPdfBytes,
  openPdfName,
  pdfPassword,
  onSaveOutput,
  editorProps,
  textStyleDefaults,
  onTextStyleChange,
}: PageStudioProps) {
  const [sources, setSources] = useState<StudioSourceDoc[]>([]);
  const [pages, setPages] = useState<StudioPage[]>([]);
  const [committedStructure, setCommittedStructure] = useState<StudioStructure>({
    sources: [],
    pages: [],
  });
  const [undoStack, setUndoStack] = useState<StudioSnapshot[]>([]);
  const [activeTool, setActiveTool] = useState<StudioTool>("rearrange");
  const [selectedAnnotationId, setSelectedAnnotationId] = useState<string | null>(
    null
  );
  const [annotations, setAnnotations] = useState<StudioAnnotation[]>([]);
  const [currentStagePage, setCurrentStagePage] = useState(1);
  const [watermark, setWatermark] = useState<WatermarkConfig>({
    enabled: false,
    text: "CONFIDENTIAL",
    opacity: 0.25,
    fontSize: 48,
    angle: -45,
    color: "#808080",
    scope: "all",
    range: "",
  });
  const [pageNumbers, setPageNumbers] = useState<PageNumberConfig>({
    enabled: false,
    position: "bottom-center",
    startNum: 1,
    fontSize: 12,
    format: "number",
    scope: "all",
    range: "",
  });
  const [removeRange, setRemoveRange] = useState("");
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stageLoading, setStageLoading] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [passwordPrompt, setPasswordPrompt] = useState<{
    filename: string;
    incorrect: boolean;
    onSubmit: (password: string) => void;
    onCancel: () => void;
  } | null>(null);
  const [imageOpacity, setImageOpacity] = useState(1);
  const [editTool, setEditTool] = useState<EditTool>("text");
  const draggedPageId = useRef<string | null>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const viewerPageRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const stageTaskRef = useRef<pdfjsLib.PDFDocumentLoadingTask | null>(null);
  const sourceTasks = useRef<Set<pdfjsLib.PDFDocumentLoadingTask>>(new Set());
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const sourcesRef = useRef(sources);
  sourcesRef.current = sources;
  const committedStructureRef = useRef(committedStructure);
  committedStructureRef.current = committedStructure;
  const stageInputRef = useRef(committedStructure);
  stageInputRef.current = committedStructure;
  const [stageDoc, setStageDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(
    null
  );

  useEffect(
    () => () => {
      for (const task of sourceTasks.current) {
        void task.destroy().catch(() => undefined);
      }
      void stageTaskRef.current?.destroy().catch(() => undefined);
      sourceTasks.current.clear();
    },
    []
  );

  const sourceById = useMemo(
    () => new Map(sources.map((source) => [source.id, source])),
    [sources]
  );
  const keptPages = useMemo(
    () => committedStructure.pages.filter((page) => !page.deleted),
    [committedStructure.pages]
  );
  const draftKeptPages = useMemo(
    () => pages.filter((page) => !page.deleted),
    [pages]
  );
  const selectedCount = useMemo(
    () => pages.filter((page) => page.selected && !page.deleted).length,
    [pages]
  );
  const structureSignature = useMemo(
    () =>
      `${committedStructure.sources.map((source) => source.id).join(",")}|${committedStructure.pages
        .map((page) => `${page.id}:${page.rotation}:${page.deleted ? 1 : 0}`)
        .join(",")}`,
    [committedStructure]
  );

  const mergeDirty =
    sources.length !== committedStructure.sources.length ||
    sources.some((source, index) => source.id !== committedStructure.sources[index]?.id) ||
    pages.length !== committedStructure.pages.length ||
    pages.some((page, index) => page.id !== committedStructure.pages[index]?.id);
  const orderDirty =
    !mergeDirty &&
    pages.some(
      (page, index) =>
        page.id !== committedStructure.pages[index]?.id ||
        page.rotation !== committedStructure.pages[index]?.rotation
    );

  useEffect(() => {
    const snapshot = stageInputRef.current;
    if (!snapshot.sources.length || !snapshot.pages.some((page) => !page.deleted)) {
      setStageDoc(null);
      setStageLoading(false);
      return;
    }

    let active = true;
    let task: pdfjsLib.PDFDocumentLoadingTask | null = null;
    setStageDoc(null);
    setStageLoading(true);
    setError(null);
    void (async () => {
      try {
        const bytes = await exportStudioPages(
          snapshot.sources,
          snapshot.pages
        );
        if (!active) return;
        task = pdfjsLib.getDocument({ data: bytes.slice() });
        stageTaskRef.current = task;
        const doc = await task.promise;
        if (!active) {
          await task.destroy().catch(() => undefined);
          return;
        }
        setStageDoc(doc);
        setCurrentStagePage((previous) =>
          Math.max(1, Math.min(doc.numPages, previous))
        );
      } catch (cause) {
        if (active) {
          setError(messageFromError(cause, "Could not prepare the editing stage."));
        }
      } finally {
        if (active) setStageLoading(false);
      }
    })();

    return () => {
      active = false;
      if (task) {
        if (stageTaskRef.current === task) stageTaskRef.current = null;
        void task.destroy().catch(() => undefined);
      }
    };
  }, [structureSignature]);

  const appendPdf = useCallback(async (
    bytes: Uint8Array,
    name: string,
    key: string,
    initialPassword?: string | null
  ) => {
    setBusy(true);
    setError(null);
    setStatus(null);
    let task: pdfjsLib.PDFDocumentLoadingTask | null = null;
    let taskDestroyed = false;
    let cancelled = false;
    let acceptedPassword = initialPassword ?? null;
    let sourcePassword: string | undefined;
    let workingBytes: Uint8Array = bytes;
    let decryptedByQpdf = false;
    if (initialPassword !== undefined && initialPassword !== null) {
      try {
        workingBytes = await protectOrUnlockPdf(bytes, "unlock", initialPassword);
        decryptedByQpdf = true;
      } catch {
        sourcePassword = initialPassword;
      }
    }
    try {
      task = pdfjsLib.getDocument({
        data: workingBytes.slice(),
        ...(sourcePassword !== undefined ? { password: sourcePassword } : {}),
      });
      sourceTasks.current.add(task);
      task.onPassword = (
        updatePassword: (password: string) => void,
        reason: number
      ) => {
        setPasswordPrompt({
          filename: name,
          incorrect:
            reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD,
          onSubmit: (password) => {
            acceptedPassword = password;
            setPasswordPrompt(null);
            updatePassword(password);
          },
          onCancel: () => {
            cancelled = true;
            setPasswordPrompt(null);
            if (task && !taskDestroyed) {
              taskDestroyed = true;
              void task.destroy().catch(() => undefined);
            }
          },
        });
      };
      const pdfDoc = await task.promise;
      if (cancelled) return;
      if (
        acceptedPassword !== null &&
        !decryptedByQpdf &&
        sourcePassword === undefined
      ) {
        try {
          workingBytes = await protectOrUnlockPdf(
            workingBytes,
            "unlock",
            acceptedPassword
          );
          decryptedByQpdf = true;
        } catch {
          sourcePassword = acceptedPassword;
        }
      }
      const source: StudioSourceDoc = {
        id: `${key}:${crypto.randomUUID()}`,
        name,
        bytes: workingBytes,
        pdfDoc,
        password: sourcePassword,
      };
      const currentSources = sourcesRef.current;
      const currentPages = pagesRef.current;
      const nextSources = [...currentSources, source];
      const addedPages = [
        ...Array.from({ length: pdfDoc.numPages }, (_unused, pageIndex) => ({
          id: crypto.randomUUID(),
          sourceId: source.id,
          pageIndex,
          rotation: 0,
          selected: false,
          deleted: false,
        })),
      ];
      const nextPages = [...currentPages, ...addedPages];
      setSources(nextSources);
      setPages(nextPages);
      if (
        currentSources.length === 0 &&
        committedStructureRef.current.sources.length === 0
      ) {
        const initialStructure = { sources: nextSources, pages: nextPages };
        setCommittedStructure(initialStructure);
        committedStructureRef.current = initialStructure;
      }
      if (sourcePassword) {
        setStatus(
          "Opened for viewing; encryption could not be removed, so PDF edits may require qpdf."
        );
      }
    } catch (cause) {
      if (!cancelled) {
        setError(messageFromError(cause, "Could not load this PDF."));
      }
      if (task) {
        sourceTasks.current.delete(task);
        if (!taskDestroyed) {
          taskDestroyed = true;
          await task.destroy().catch(() => undefined);
        }
      }
    } finally {
      setBusy(false);
    }
  }, []);

  const handlePdfFile = useCallback(
    async (file: File | undefined) => {
      if (!file) return;
      if (
        file.type !== "application/pdf" &&
        !file.name.toLowerCase().endsWith(".pdf")
      ) {
        setError("Choose a PDF file.");
        return;
      }
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        await appendPdf(bytes, file.name, await getFilePdfCacheKey(bytes));
      } catch (cause) {
        setError(messageFromError(cause, "Could not read the selected PDF."));
      }
    },
    [appendPdf]
  );

  const addOpenPdf = useCallback(() => {
    if (!openPdfBytes) return;
    void appendPdf(
      openPdfBytes,
      openPdfName || "Document.pdf",
      getPdfCacheKey(openPdfBytes),
      pdfPassword
    );
  }, [appendPdf, openPdfBytes, openPdfName, pdfPassword]);

  const resetOrder = useCallback(() => {
    const ranks = new Map(sourcesRef.current.map((source, index) => [source.id, index]));
    setPages((previous) =>
      [...previous].sort(
        (left, right) =>
          (ranks.get(left.sourceId) ?? Number.MAX_SAFE_INTEGER) -
            (ranks.get(right.sourceId) ?? Number.MAX_SAFE_INTEGER) ||
          left.pageIndex - right.pageIndex
      )
    );
  }, []);

  const reorderSource = useCallback(
    (sourceIndex: number, offset: -1 | 1) => {
      const currentSources = sourcesRef.current;
      const destination = sourceIndex + offset;
      if (destination < 0 || destination >= currentSources.length) return;
      const nextSources = [...currentSources];
      [nextSources[sourceIndex], nextSources[destination]] = [
        nextSources[destination],
        nextSources[sourceIndex],
      ];
      const rank = new Map(nextSources.map((source, index) => [source.id, index]));
      setSources(nextSources);
      setPages((previous) =>
        [...previous].sort(
          (left, right) =>
            (rank.get(left.sourceId) ?? Number.MAX_SAFE_INTEGER) -
              (rank.get(right.sourceId) ?? Number.MAX_SAFE_INTEGER) ||
            left.pageIndex - right.pageIndex
        )
      );
    },
    []
  );

  const removeSource = useCallback((sourceId: string) => {
    setSources((previous) => previous.filter((source) => source.id !== sourceId));
    setPages((previous) => previous.filter((page) => page.sourceId !== sourceId));
    setRemoveRange("");
    setRemoveError(null);
  }, []);

  const updateSelection = useCallback(
    (selectedIds: Set<string>) => {
      setPages((previous) =>
        previous.map((page) => {
          const selected = selectedIds.has(page.id);
          return page.selected === selected ? page : { ...page, selected };
        })
      );
    },
    []
  );

  const toggleSelected = useCallback((pageId: string) => {
    const selectedIds = new Set(
      pagesRef.current.filter((page) => page.selected).map((page) => page.id)
    );
    if (selectedIds.has(pageId)) selectedIds.delete(pageId);
    else selectedIds.add(pageId);
    setPages((previous) =>
      previous.map((page) => {
        const selected = selectedIds.has(page.id);
        return page.selected === selected ? page : { ...page, selected };
      })
    );
  }, []);

  const choosePages = useCallback((selector: (page: StudioPage, index: number) => boolean) => {
    updateSelection(
      new Set(
        pagesRef.current.flatMap((page, index) =>
          selector(page, index) ? [page.id] : []
        )
      )
    );
  }, [updateSelection]);

  const toggleDeleted = useCallback((pageId: string) => {
    const next = pagesRef.current.map((page) =>
      page.id === pageId ? { ...page, deleted: !page.deleted } : page
    );
    setPages(next);
    setRemoveRange(
      formatPageRanges(
        next.flatMap((page, index) => (page.deleted ? [index + 1] : []))
      )
    );
    setRemoveError(null);
  }, []);

  const setRemovedPagePositions = useCallback((positions: Set<number>) => {
    const next = pagesRef.current.map((page, index) => {
      const deleted = positions.has(index);
      return page.deleted === deleted ? page : { ...page, deleted };
    });
    setPages(next);
    setRemoveRange(
      formatPageRanges(
        next.flatMap((page, index) => (page.deleted ? [index + 1] : []))
      )
    );
    setRemoveError(null);
  }, []);

  const handleRemoveRangeChange = (value: string) => {
    setRemoveRange(value);
    if (!value.trim()) {
      setRemovedPagePositions(new Set());
      return;
    }
    try {
      setRemovedPagePositions(
        new Set(parsePageSelection(value, pages.length).map((page) => page - 1))
      );
    } catch (cause) {
      setRemoveError(messageFromError(cause, "Enter a valid page range."));
    }
  };

  const bulkRotate = useCallback(() => {
    setPages((previous) =>
      previous.map((page) =>
        page.selected && !page.deleted
          ? { ...page, rotation: (page.rotation + 90) % 360 }
          : page
      )
    );
  }, []);

  const reorderPage = useCallback((pageId: string) => {
    draggedPageId.current = pageId;
  }, []);

  const dropPage = useCallback((targetId: string) => {
    const sourceId = draggedPageId.current;
    draggedPageId.current = null;
    if (!sourceId || sourceId === targetId) return;
    const currentPages = pagesRef.current;
    const fromIndex = currentPages.findIndex((page) => page.id === sourceId);
    const toIndex = currentPages.findIndex((page) => page.id === targetId);
    if (fromIndex < 0 || toIndex < 0) return;
    const next = [...currentPages];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    setPages(next);
    setRemoveRange(
      formatPageRanges(
        next.flatMap((page, index) => (page.deleted ? [index + 1] : []))
      )
    );
  }, []);

  const rotatePage = useCallback((pageId: string) => {
    setPages((previous) =>
      previous.map((page) =>
        page.id === pageId
          ? { ...page, rotation: (page.rotation + 90) % 360 }
          : page
      )
    );
  }, []);

  const pushUndoSnapshot = useCallback(() => {
    const snapshot = committedStructureRef.current;
    setUndoStack((previous) => [
      ...previous,
      {
        sources: snapshot.sources,
        pages: snapshot.pages.map((page) => ({
          ...page,
          selected: false,
          deleted: false,
        })),
        annotations,
      },
    ].slice(-8));
  }, [annotations]);

  const confirmRemove = useCallback(() => {
    const markedIds = new Set(
      pagesRef.current.filter((page) => page.deleted).map((page) => page.id)
    );
    if (!markedIds.size || mergeDirty || orderDirty) return;
    const nextPages = committedStructureRef.current.pages
      .filter((page) => !markedIds.has(page.id))
      .map((page) => ({ ...page, selected: false, deleted: false }));
    if (!nextPages.length) return;
    pushUndoSnapshot();
    const nextStructure = {
      sources: committedStructureRef.current.sources,
      pages: nextPages,
    };
    setPages(nextPages);
    setCommittedStructure(nextStructure);
    committedStructureRef.current = nextStructure;
    setAnnotations((previous) =>
      previous.filter(({ pageId }) => nextPages.some((page) => page.id === pageId))
    );
    setRemoveRange("");
    setRemoveError(null);
    setStatus(`Removed ${markedIds.size} page${markedIds.size === 1 ? "" : "s"}.`);
    setError(null);
  }, [mergeDirty, orderDirty, pushUndoSnapshot]);

  const confirmMerge = useCallback(() => {
    const currentPages = pagesRef.current;
    if (!mergeDirty || currentPages.some((page) => page.deleted)) return;
    pushUndoSnapshot();
    const nextPages = currentPages.map((page) => ({
      ...page,
      selected: false,
      deleted: false,
    }));
    const nextStructure = {
      sources: sourcesRef.current,
      pages: nextPages,
    };
    setPages(nextPages);
    setCommittedStructure(nextStructure);
    committedStructureRef.current = nextStructure;
    setRemoveRange("");
    setRemoveError(null);
    setStatus(
      `Merged ${nextStructure.sources.length} PDFs • ${nextPages.length} total pages`
    );
    setError(null);
  }, [mergeDirty, pushUndoSnapshot]);

  const confirmOrder = useCallback(() => {
    const currentPages = pagesRef.current;
    if (
      !orderDirty ||
      mergeDirty ||
      currentPages.some((page) => page.deleted)
    ) {
      return;
    }
    pushUndoSnapshot();
    const nextPages = currentPages.map((page) => ({
      ...page,
      selected: false,
      deleted: false,
    }));
    const nextStructure = {
      sources: committedStructureRef.current.sources,
      pages: nextPages,
    };
    setPages(nextPages);
    setCommittedStructure(nextStructure);
    committedStructureRef.current = nextStructure;
    setStatus("Page order and rotations applied.");
    setError(null);
  }, [mergeDirty, orderDirty, pushUndoSnapshot]);

  const undoLastAppliedChange = useCallback(() => {
    const snapshot = undoStack[undoStack.length - 1];
    if (!snapshot) return;
    setUndoStack((previous) => previous.slice(0, -1));
    const activePageIds = new Set(
      committedStructureRef.current.pages.map((page) => page.id)
    );
    const restoredAnnotations = [
      ...annotations.filter((entry) => activePageIds.has(entry.pageId)),
      ...snapshot.annotations.filter((entry) => !activePageIds.has(entry.pageId)),
    ];
    setSources(snapshot.sources);
    setPages(snapshot.pages);
    setCommittedStructure(snapshot);
    committedStructureRef.current = snapshot;
    setAnnotations(restoredAnnotations);
    setRemoveRange("");
    setRemoveError(null);
    setStatus("Undid the last applied page change.");
    setError(null);
  }, [annotations, undoStack]);

  const stagePageById = useMemo(
    () => new Map(keptPages.map((page, index) => [page.id, index + 1])),
    [keptPages]
  );
  const viewerAnnotations = useMemo(
    () =>
      annotations.flatMap(({ pageId, annotation }) => {
        const page = stagePageById.get(pageId);
        return page ? [{ ...annotation, page }] : [];
      }),
    [annotations, stagePageById]
  );
  const selectedAnnotation = annotations.find(
    ({ annotation }) => annotation.id === selectedAnnotationId
  )?.annotation;
  const selectedText =
    selectedAnnotation?.type === "text" ? selectedAnnotation : null;
  const selectedImage =
    selectedAnnotation?.type === "image" ? selectedAnnotation : null;
  const effectiveTextStyle = selectedText ?? textStyleDefaults;

  const addViewerAnnotation = useCallback(
    (annotation: Annotation) => {
      const page = keptPages[annotation.page - 1];
      if (!page) return;
      setAnnotations((previous) => [...previous, { pageId: page.id, annotation }]);
      setSelectedAnnotationId(annotation.id);
    },
    [keptPages]
  );

  const deleteAnnotation = useCallback((id: string) => {
    setAnnotations((previous) =>
      previous.filter(({ annotation }) => annotation.id !== id)
    );
    setSelectedAnnotationId((previous) => (previous === id ? null : previous));
  }, []);

  const updateTextAnnotation = useCallback(
    (id: string, changes: TextAnnotationChanges) => {
      setAnnotations((previous) =>
        previous.map((entry) =>
          entry.annotation.id === id && entry.annotation.type === "text"
            ? {
                ...entry,
                annotation: { ...entry.annotation, ...changes },
              }
            : entry
        )
      );
    },
    []
  );

  const updateImageAnnotation = useCallback(
    (id: string, changes: ImageAnnotationChanges) => {
      setAnnotations((previous) =>
        previous.map((entry) =>
          entry.annotation.id === id && entry.annotation.type === "image"
            ? {
                ...entry,
                annotation: { ...entry.annotation, ...changes },
              }
            : entry
        )
      );
    },
    []
  );

  const duplicateImageAnnotation = useCallback(
    (annotation: ImageAnnotation) => {
      const page = keptPages[annotation.page - 1];
      if (!page) return;
      const duplicate: ImageAnnotation = {
        ...annotation,
        id: crypto.randomUUID(),
        x: Math.min(annotation.x + 0.02, 1 - annotation.width),
        y: Math.min(annotation.y + 0.02, 1 - annotation.height),
      };
      setAnnotations((previous) => [
        ...previous,
        { pageId: page.id, annotation: duplicate },
      ]);
      setSelectedAnnotationId(duplicate.id);
    },
    [keptPages]
  );

  const changeImageOrder = useCallback((id: string, toFront: boolean) => {
    setAnnotations((previous) => {
      const index = previous.findIndex(({ annotation }) => annotation.id === id);
      if (index < 0) return previous;
      const next = [...previous];
      const [image] = next.splice(index, 1);
      if (toFront) next.push(image);
      else next.unshift(image);
      return next;
    });
  }, []);

  const updateTextStyle = (changes: Partial<TextAnnotationStyle>) => {
    onTextStyleChange(changes);
    if (selectedText) {
      updateTextAnnotation(selectedText.id, changes);
    }
  };

  const addImageFile = async (file: File | undefined) => {
    if (!file || !stageDoc) return;
    setError(null);
    try {
      const image = await getImageData(file);
      const page = await stageDoc.getPage(currentStagePage);
      const viewport = page.getViewport({ scale: 1 });
      let width = 0.25;
      let height = (width * viewport.width) / viewport.height / image.aspectRatio;
      if (height > 0.8) {
        const fit = 0.8 / height;
        width *= fit;
        height *= fit;
      }
      addViewerAnnotation({
        id: crypto.randomUUID(),
        type: "image",
        page: currentStagePage,
        x: (1 - width) / 2,
        y: (1 - height) / 2,
        width,
        height,
        dataUrl: image.dataUrl,
        mimeType: image.mimeType,
        opacity: imageOpacity,
      });
    } catch (cause) {
      setError(messageFromError(cause, "Could not add this image."));
    }
  };

  const pageWatermarkOverlay = useMemo<PdfWatermarkOverlay | null>(() => {
    if (!watermark.enabled || !watermark.text.trim() || !keptPages.length) {
      return null;
    }
    return {
      text: watermark.text,
      opacity: watermark.opacity,
      fontSize: watermark.fontSize,
      angle: watermark.angle,
      color: watermark.color,
      pages: scopeToPageSet(
        watermark.scope,
        watermark.range,
        keptPages.length
      ),
    };
  }, [keptPages.length, watermark]);
  const pageNumberOverlay = useMemo<PdfPageNumberOverlay | null>(() => {
    if (!pageNumbers.enabled || !keptPages.length) return null;
    return {
      position: pageNumbers.position,
      startNum: pageNumbers.startNum,
      fontSize: pageNumbers.fontSize,
      format: pageNumbers.format,
      pages: scopeToPageSet(
        pageNumbers.scope,
        pageNumbers.range,
        keptPages.length
      ),
    };
  }, [keptPages.length, pageNumbers]);

  const pageRefs = useMemo(() => ({ current: viewerPageRefs.current }), []);
  const viewerProps = useMemo<PdfViewerProps | null>(
    () =>
      stageDoc
        ? {
        pdfDoc: stageDoc,
        scale: editorProps?.scale ?? 1,
        rotations: EMPTY_ROTATIONS,
        deletedPages: EMPTY_DELETED_PAGES,
        currentPage: currentStagePage,
        continuous: true,
        dual: false,
        oddPagesLeft: false,
        findQuery: "",
        findCaseSensitive: false,
        activeFindMatch: null,
        selectedAnnotationId,
        textStyleDefaults,
        editMode: activeTool === "text" || activeTool === "image",
        activeTool: editTool,
        editColor: "#f6d32d",
        annotations: viewerAnnotations,
        watermarkOverlay: pageWatermarkOverlay,
        pageNumberOverlay,
        onAddAnnotation: addViewerAnnotation,
        onDeleteAnnotation: deleteAnnotation,
        onSelectTextAnnotation: setSelectedAnnotationId,
        onUpdateTextAnnotation: updateTextAnnotation,
        onUpdateImageAnnotation: updateImageAnnotation,
        onDuplicateImageAnnotation: duplicateImageAnnotation,
        onChangeImageOrder: changeImageOrder,
        onPageChange: setCurrentStagePage,
        pageRefs,
      }
        : null,
    [
      stageDoc,
      editorProps?.scale,
      currentStagePage,
      selectedAnnotationId,
      textStyleDefaults,
      activeTool,
      editTool,
      viewerAnnotations,
      pageWatermarkOverlay,
      pageNumberOverlay,
      addViewerAnnotation,
      deleteAnnotation,
      updateTextAnnotation,
      updateImageAnnotation,
      duplicateImageAnnotation,
      changeImageOrder,
      pageRefs,
    ]
  );

  const saveFinalPdf = async () => {
    if (!committedStructure.sources.length || !keptPages.length) {
      setError("Add a PDF and keep at least one page before saving.");
      return;
    }
    if (removedCount > 0 || mergeDirty || orderDirty) {
      setError("Confirm or undo pending page changes before saving.");
      return;
    }
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      let bytes = await exportStudioPages(
        committedStructure.sources,
        committedStructure.pages
      );
      if (watermark.enabled) {
        bytes = await addWatermark(bytes, {
          text: watermark.text,
          opacity: watermark.opacity,
          fontSize: watermark.fontSize,
          angle: watermark.angle,
          color: watermark.color,
          pages: watermark.scope === "all" ? "all" : watermark.range,
        });
      }
      if (pageNumbers.enabled) {
        bytes = await addPageNumbers(
          bytes,
          pageNumbers.position,
          pageNumbers.startNum,
          pageNumbers.fontSize,
          pageNumbers.format,
          pageNumbers.scope === "all" ? "all" : pageNumbers.range
        );
      }
      if (annotations.length) {
        const exportAnnotations = annotations.flatMap(({ pageId, annotation }) => {
          const page = stagePageById.get(pageId);
          return page ? [{ ...annotation, page }] : [];
        });
        bytes = await exportEditedPdf(bytes, exportAnnotations, {}, new Set());
      }
      const baseName =
        committedStructure.sources[0]?.name.replace(/\.pdf$/i, "") || "document";
      const saved = await onSaveOutput(bytes, `${baseName}-studio.pdf`);
      setStatus(saved ? "Saved the complete PDF Studio document." : "Save cancelled.");
    } catch (cause) {
      setError(messageFromError(cause, "Could not save this PDF."));
    } finally {
      setBusy(false);
    }
  };

  const pageTool = activeTool === "rearrange" || activeTool === "merge" || activeTool === "remove";
  const removedCount = pages.filter((page) => page.deleted).length;

  return (
    <section className="page-studio unified-page-studio" aria-label="PDF Studio">
      {passwordPrompt && (
        <PasswordPrompt
          filename={passwordPrompt.filename}
          incorrect={passwordPrompt.incorrect}
          onSubmit={passwordPrompt.onSubmit}
          onCancel={passwordPrompt.onCancel}
        />
      )}
      <div className="unified-studio-toolbar">
        <div className="unified-studio-tool-group">
          <button
            type="button"
            className={activeTool === "rearrange" ? "active" : ""}
            aria-pressed={activeTool === "rearrange"}
            onClick={() => setActiveTool("rearrange")}
          >
            <Files size={14} />
            Rearrange
          </button>
          <button
            type="button"
            className={activeTool === "merge" ? "active" : ""}
            aria-pressed={activeTool === "merge"}
            onClick={() => setActiveTool("merge")}
          >
            <FilePlus2 size={14} />
            Merge
          </button>
          <button
            type="button"
            className={activeTool === "remove" ? "active" : ""}
            aria-pressed={activeTool === "remove"}
            onClick={() => setActiveTool("remove")}
          >
            <Trash2 size={14} />
            Remove
          </button>
        </div>
        <span className="unified-studio-divider" />
        <div className="unified-studio-tool-group">
          <button
            type="button"
            className={activeTool === "text" ? "active" : ""}
            aria-pressed={activeTool === "text"}
            onClick={() => {
              setActiveTool("text");
              setEditTool("text");
            }}
          >
            <Type size={14} />
            Text
          </button>
          <button
            type="button"
            className={activeTool === "image" ? "active" : ""}
            aria-pressed={activeTool === "image"}
            onClick={() => {
              setActiveTool("image");
              setEditTool("image");
            }}
          >
            <ImagePlus size={14} />
            Image
          </button>
          <button
            type="button"
            className={activeTool === "watermark" ? "active" : ""}
            aria-pressed={activeTool === "watermark"}
            onClick={() => setActiveTool("watermark")}
          >
            <Stamp size={14} />
            Watermark
          </button>
          <button
            type="button"
            className={activeTool === "numbers" ? "active" : ""}
            aria-pressed={activeTool === "numbers"}
            onClick={() => setActiveTool("numbers")}
          >
            <ListOrdered size={14} />
            Page Numbers
          </button>
        </div>
        <button
          type="button"
          className="tools-primary-button unified-studio-save"
          title={busy ? "Saving PDF" : "Save PDF"}
          aria-label={busy ? "Saving PDF" : "Save PDF"}
          aria-busy={busy}
          disabled={
            busy ||
            stageLoading ||
            keptPages.length === 0 ||
            removedCount > 0 ||
            mergeDirty ||
            orderDirty
          }
          onClick={() => void saveFinalPdf()}
        >
          <Save size={15} />
        </button>
      </div>

      <div className="unified-studio-status">
        {stageLoading && <span role="status">Preparing the editing view…</span>}
        {error && <span className="error" role="alert">{error}</span>}
        {status && <span role="status">{status}</span>}
      </div>

      {pages.length === 0 ? (
        <div className="page-studio-empty">
          <FilePlus2 size={28} />
          <strong>Start a PDF Studio document</strong>
          <span>Upload once, then rearrange pages and add edits before saving.</span>
          <label className="tools-primary-button">
            Choose PDF
            <input
              type="file"
              accept="application/pdf,.pdf"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                void handlePdfFile(file);
              }}
            />
          </label>
          {openPdfBytes && (
            <button
              type="button"
              className="tools-secondary-button"
              disabled={busy}
              onClick={addOpenPdf}
            >
              Use Open PDF
            </button>
          )}
        </div>
      ) : (
        <div className="unified-studio-workspace">
          <div className="unified-studio-main">
            <div
              className={`unified-studio-page-stage ${
                pageTool ? "visible" : "hidden"
              }`}
              aria-hidden={!pageTool}
            >
              <div className="page-studio-summary">
                <span>{sources.length} PDF{sources.length === 1 ? "" : "s"}</span>
                <span>{pages.length} pages</span>
                <span>{draftKeptPages.length} kept</span>
                {activeTool === "remove" && <span>{removedCount} removed</span>}
              </div>
              <div className="page-studio-grid">
                {pages.map((page, index) => {
                  const source = sourceById.get(page.sourceId);
                  if (!source) return null;
                  return (
                    <PageCard
                      key={page.id}
                      page={page}
                      pageNumber={index + 1}
                      source={source}
                      removeMode={activeTool === "remove"}
                      onToggleSelected={toggleSelected}
                      onRotate={rotatePage}
                      onToggleDeleted={toggleDeleted}
                      onDragStart={reorderPage}
                      onDrop={dropPage}
                    />
                  );
                })}
              </div>
            </div>
            <div
              className={`unified-studio-pdf-stage ${
                pageTool ? "hidden" : "visible"
              }`}
              aria-hidden={pageTool}
            >
              {stageLoading && (
                <div className="unified-studio-stage-placeholder">
                  Preparing pages…
                </div>
              )}
              {viewerProps && (
                <div className="unified-studio-viewer">
                  <PdfViewer {...viewerProps} />
                </div>
              )}
            </div>
          </div>

          <aside className="unified-studio-panel">
            {activeTool === "rearrange" && (
              <>
                <h2>Rearrange pages</h2>
                <p>Drag page cards into the order you want to save.</p>
                <button
                  type="button"
                  className="tools-secondary-button"
                  disabled={!pages.length}
                  onClick={resetOrder}
                >
                  Reset order
                </button>
                <button
                  type="button"
                  className="tools-primary-button unified-apply-button"
                  disabled={
                    !orderDirty ||
                    mergeDirty ||
                    removedCount > 0 ||
                    busy
                  }
                  onClick={confirmOrder}
                >
                  <Check size={14} />
                  Confirm Order
                </button>
                <div className="unified-panel-divider" />
                <p className="unified-panel-label">Bulk actions</p>
                <div className="unified-panel-actions">
                  <button
                    type="button"
                    disabled={selectedCount === 0}
                    onClick={bulkRotate}
                  >
                    <RotateCw size={14} />
                    Rotate selected
                  </button>
                  <button
                    type="button"
                    onClick={() => choosePages(() => true)}
                  >
                    Select all
                  </button>
                  <button
                    type="button"
                    onClick={() => choosePages(() => false)}
                  >
                    Clear selection
                  </button>
                </div>
              </>
            )}

            {activeTool === "merge" && (
              <>
                <h2>Merge PDFs</h2>
                <p>Add more PDFs, arrange the source order, or drag individual pages in the grid.</p>
                <label className="tools-file-picker unified-add-pdf">
                  <FilePlus2 size={14} />
                  Add PDF
                  <input
                    type="file"
                    accept="application/pdf,.pdf"
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      event.currentTarget.value = "";
                      void handlePdfFile(file);
                    }}
                  />
                </label>
                {openPdfBytes && (
                  <button
                    type="button"
                    className="tools-secondary-button"
                    disabled={busy}
                    onClick={addOpenPdf}
                  >
                    Use Open PDF
                  </button>
                )}
                <button
                  type="button"
                  className="tools-primary-button unified-apply-button"
                  disabled={!mergeDirty || removedCount > 0 || busy}
                  onClick={confirmMerge}
                >
                  <Check size={14} />
                  Confirm Merge
                </button>
                <ol className="unified-source-list">
                  {sources.map((source, index) => (
                    <li key={source.id}>
                      <span title={source.name}>{source.name}</span>
                      <div>
                        <button
                          type="button"
                          title="Move PDF earlier"
                          aria-label={`Move ${source.name} earlier`}
                          disabled={index === 0}
                          onClick={() => reorderSource(index, -1)}
                        >
                          <ArrowUp size={13} />
                        </button>
                        <button
                          type="button"
                          title="Move PDF later"
                          aria-label={`Move ${source.name} later`}
                          disabled={index === sources.length - 1}
                          onClick={() => reorderSource(index, 1)}
                        >
                          <ArrowDown size={13} />
                        </button>
                        <button
                          type="button"
                          className="remove"
                          title="Remove PDF"
                          aria-label={`Remove ${source.name}`}
                          disabled={sources.length === 1}
                          onClick={() => removeSource(source.id)}
                        >
                          <X size={13} />
                        </button>
                      </div>
                    </li>
                  ))}
                </ol>
              </>
            )}

            {activeTool === "remove" && (
              <>
                <h2>Remove pages</h2>
                <p>Click thumbnails or enter page numbers and ranges to mark them for removal.</p>
                <label className="tools-field">
                  <span>Pages to remove</span>
                  <input
                    value={removeRange}
                    placeholder="2, 4-6"
                    onChange={(event) =>
                      handleRemoveRangeChange(event.currentTarget.value)
                    }
                  />
                </label>
                {removeError && (
                  <p className="tools-feedback error" role="alert">{removeError}</p>
                )}
                <div className="unified-panel-actions">
                  <button
                    type="button"
                    onClick={() =>
                      setRemovedPagePositions(
                        new Set(
                          pages.flatMap((_page, index) =>
                            (index + 1) % 2 === 1 ? [index] : []
                          )
                        )
                      )
                    }
                  >
                    Select Odd
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setRemovedPagePositions(
                        new Set(
                          pages.flatMap((_page, index) =>
                            (index + 1) % 2 === 0 ? [index] : []
                          )
                        )
                      )
                    }
                  >
                    Select Even
                  </button>
                  <button
                    type="button"
                    onClick={() => setRemovedPagePositions(new Set())}
                  >
                    Clear
                  </button>
                </div>
                <div className="unified-page-summary">
                  <span>Total pages <strong>{pages.length}</strong></span>
                  <span className="removed">Removing <strong>{removedCount}</strong></span>
                  <span>Keeping <strong>{draftKeptPages.length}</strong></span>
                </div>
                {draftKeptPages.length === 0 && (
                  <p className="tools-feedback error" role="alert">
                    At least one page must remain.
                  </p>
                )}
                {(mergeDirty || orderDirty) && (
                  <p className="unified-panel-hint">
                    Confirm the pending merge or order before applying removals.
                  </p>
                )}
                <button
                  type="button"
                  className="tools-primary-button unified-apply-button"
                  disabled={
                    removedCount === 0 ||
                    draftKeptPages.length === 0 ||
                    removeError !== null ||
                    mergeDirty ||
                    orderDirty ||
                    busy
                  }
                  onClick={confirmRemove}
                >
                  <Check size={14} />
                  Confirm &amp; Remove ({removedCount} pages)
                </button>
              </>
            )}

            {activeTool === "text" && (
              <>
                <h2>Text</h2>
                <p>Select a text box to edit it, or click the page to add one.</p>
                <div className="unified-panel-actions">
                  <button
                    type="button"
                    className={editTool === "select" ? "active" : ""}
                    onClick={() => setEditTool("select")}
                  >
                    Select
                  </button>
                  <button
                    type="button"
                    className={editTool === "text" ? "active" : ""}
                    onClick={() => setEditTool("text")}
                  >
                    <Type size={14} />
                    Add Text
                  </button>
                </div>
                <label className="tools-field">
                  <span>Font family</span>
                  <select
                    value={effectiveTextStyle.fontFamily}
                    onChange={(event) =>
                      updateTextStyle({
                        fontFamily: event.currentTarget.value as TextAnnotationStyle["fontFamily"],
                      })
                    }
                  >
                    <option value="sans">Sans</option>
                    <option value="serif">Serif</option>
                    <option value="mono">Mono</option>
                  </select>
                </label>
                <label className="tools-field">
                  <span>Font size</span>
                  <input
                    type="number"
                    min="8"
                    max="72"
                    value={effectiveTextStyle.fontSize}
                    onChange={(event) => {
                      const size = Number(event.currentTarget.value);
                      if (Number.isFinite(size) && size >= 8 && size <= 72) {
                        updateTextStyle({ fontSize: size });
                      }
                    }}
                  />
                </label>
                <div className="unified-panel-actions">
                  {(["bold", "italic", "underline"] as const).map((style) => (
                    <button
                      key={style}
                      type="button"
                      className={effectiveTextStyle[style] ? "active" : ""}
                      aria-pressed={!!effectiveTextStyle[style]}
                      onClick={() =>
                        updateTextStyle({
                          [style]: !effectiveTextStyle[style],
                        })
                      }
                    >
                      {style === "bold" ? "B" : style === "italic" ? "I" : "U"}
                    </button>
                  ))}
                </div>
                <label className="tools-field tools-color-field">
                  <span>Text color</span>
                  <input
                    type="color"
                    value={effectiveTextStyle.color}
                    onChange={(event) =>
                      updateTextStyle({ color: event.currentTarget.value })
                    }
                  />
                </label>
                <button
                  type="button"
                  className="tools-secondary-button"
                  disabled={!selectedAnnotationId}
                  onClick={() =>
                    selectedAnnotationId && deleteAnnotation(selectedAnnotationId)
                  }
                >
                  <Trash2 size={14} />
                  Delete selected
                </button>
                {!selectedText && (
                  <p className="unified-panel-hint">Formatting applies to the next text box.</p>
                )}
              </>
            )}

            {activeTool === "image" && (
              <>
                <h2>Image</h2>
                <p>Choose an image to place it on the current page. Drag to resize or reposition it.</p>
                <label className="tools-file-picker unified-add-pdf">
                  <ImagePlus size={14} />
                  Add Image
                  <input
                    ref={imageInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      event.currentTarget.value = "";
                      void addImageFile(file);
                    }}
                  />
                </label>
                <label className="tools-field">
                  <span>Opacity</span>
                  <select
                    value={imageOpacity}
                    onChange={(event) =>
                      setImageOpacity(Number(event.currentTarget.value))
                    }
                  >
                    <option value={1}>100%</option>
                    <option value={0.75}>75%</option>
                    <option value={0.5}>50%</option>
                    <option value={0.25}>25%</option>
                  </select>
                </label>
                {selectedImage && (
                  <button
                    type="button"
                    className="tools-secondary-button"
                    onClick={() =>
                      updateImageAnnotation(selectedImage.id, {
                        opacity: imageOpacity,
                      })
                    }
                  >
                    Apply opacity to selected
                  </button>
                )}
                <button
                  type="button"
                  className="tools-secondary-button"
                  disabled={!selectedAnnotationId}
                  onClick={() =>
                    selectedAnnotationId && deleteAnnotation(selectedAnnotationId)
                  }
                >
                  <Trash2 size={14} />
                  Delete selected
                </button>
              </>
            )}

            {activeTool === "watermark" && (
              <>
                <h2>Watermark</h2>
                <label className="unified-toggle">
                  <input
                    type="checkbox"
                    checked={watermark.enabled}
                    onChange={(event) => {
                      const enabled = event.currentTarget.checked;
                      setWatermark((previous) => ({ ...previous, enabled }));
                    }}
                  />
                  Include watermark in preview and export
                </label>
                <label className="tools-field">
                  <span>Text</span>
                  <input
                    value={watermark.text}
                    onChange={(event) => {
                      const text = event.currentTarget.value;
                      setWatermark((previous) => ({ ...previous, text }));
                    }}
                  />
                </label>
                <label className="tools-field">
                  <span>Opacity: {watermark.opacity.toFixed(2)}</span>
                  <input
                    type="range"
                    min="0.1"
                    max="0.6"
                    step="0.05"
                    value={watermark.opacity}
                    onChange={(event) => {
                      const opacity = Number(event.currentTarget.value);
                      setWatermark((previous) => ({ ...previous, opacity }));
                    }}
                  />
                </label>
                <div className="tools-field-row">
                  <label className="tools-field">
                    <span>Font size</span>
                    <input
                      type="number"
                      min="24"
                      max="96"
                      value={watermark.fontSize}
                      onChange={(event) => {
                        const fontSize = Number(event.currentTarget.value);
                        setWatermark((previous) => ({ ...previous, fontSize }));
                      }}
                    />
                  </label>
                  <label className="tools-field">
                    <span>Angle</span>
                    <select
                      value={watermark.angle}
                      onChange={(event) => {
                        const angle = Number(event.currentTarget.value);
                        setWatermark((previous) => ({ ...previous, angle }));
                      }}
                    >
                      <option value={-45}>-45°</option>
                      <option value={0}>0°</option>
                      <option value={45}>45°</option>
                    </select>
                  </label>
                </div>
                <label className="tools-field tools-color-field">
                  <span>Color</span>
                  <input
                    type="color"
                    value={watermark.color}
                    onChange={(event) => {
                      const color = event.currentTarget.value;
                      setWatermark((previous) => ({ ...previous, color }));
                    }}
                  />
                </label>
                <label className="tools-field">
                  <span>Pages</span>
                  <select
                    value={watermark.scope}
                    onChange={(event) => {
                      const scope = event.currentTarget.value as "all" | "range";
                      setWatermark((previous) => ({ ...previous, scope }));
                    }}
                  >
                    <option value="all">All pages</option>
                    <option value="range">Page range</option>
                  </select>
                </label>
                {watermark.scope === "range" && (
                  <label className="tools-field">
                    <span>Page range</span>
                    <input
                      value={watermark.range}
                      placeholder="1-3, 5"
                      onChange={(event) => {
                        const range = event.currentTarget.value;
                        setWatermark((previous) => ({ ...previous, range }));
                      }}
                    />
                  </label>
                )}
              </>
            )}

            {activeTool === "numbers" && (
              <>
                <h2>Page Numbers</h2>
                <label className="unified-toggle">
                  <input
                    type="checkbox"
                    checked={pageNumbers.enabled}
                    onChange={(event) => {
                      const enabled = event.currentTarget.checked;
                      setPageNumbers((previous) => ({ ...previous, enabled }));
                    }}
                  />
                  Include page numbers in preview and export
                </label>
                <label className="tools-field">
                  <span>Position</span>
                  <select
                    value={pageNumbers.position}
                    onChange={(event) => {
                      const position = event.currentTarget.value as PageNumberPosition;
                      setPageNumbers((previous) => ({ ...previous, position }));
                    }}
                  >
                    <option value="top-left">Top left</option>
                    <option value="top-center">Top center</option>
                    <option value="top-right">Top right</option>
                    <option value="bottom-left">Bottom left</option>
                    <option value="bottom-center">Bottom center</option>
                    <option value="bottom-right">Bottom right</option>
                  </select>
                </label>
                <div className="tools-field-row">
                  <label className="tools-field">
                    <span>Start number</span>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={pageNumbers.startNum}
                      onChange={(event) => {
                        const startNum = Number(event.currentTarget.value);
                        setPageNumbers((previous) => ({ ...previous, startNum }));
                      }}
                    />
                  </label>
                  <label className="tools-field">
                    <span>Font size</span>
                    <input
                      type="number"
                      min="6"
                      max="48"
                      value={pageNumbers.fontSize}
                      onChange={(event) => {
                        const fontSize = Number(event.currentTarget.value);
                        setPageNumbers((previous) => ({ ...previous, fontSize }));
                      }}
                    />
                  </label>
                </div>
                <label className="tools-field">
                  <span>Format</span>
                  <select
                    value={pageNumbers.format}
                    onChange={(event) => {
                      const format = event.currentTarget.value as PageNumberConfig["format"];
                      setPageNumbers((previous) => ({ ...previous, format }));
                    }}
                  >
                    <option value="number">1</option>
                    <option value="page">Page 1</option>
                    <option value="fraction">1 / total</option>
                  </select>
                </label>
                <label className="tools-field">
                  <span>Pages</span>
                  <select
                    value={pageNumbers.scope}
                    onChange={(event) => {
                      const scope = event.currentTarget.value as "all" | "range";
                      setPageNumbers((previous) => ({ ...previous, scope }));
                    }}
                  >
                    <option value="all">All pages</option>
                    <option value="range">Page range</option>
                  </select>
                </label>
                {pageNumbers.scope === "range" && (
                  <label className="tools-field">
                    <span>Page range</span>
                    <input
                      value={pageNumbers.range}
                      placeholder="1-3, 5"
                      onChange={(event) => {
                        const range = event.currentTarget.value;
                        setPageNumbers((previous) => ({ ...previous, range }));
                      }}
                    />
                  </label>
                )}
              </>
            )}

            {activeTool === "text" && selectedText && (
              <p className="unified-panel-hint">
                Selected text annotation on page {stagePageById.get(
                  annotations.find((entry) => entry.annotation.id === selectedText.id)?.pageId ?? ""
                ) ?? "?"}.
              </p>
            )}
            {undoStack.length > 0 && (
              <button
                type="button"
                className="tools-secondary-button unified-undo-button"
                disabled={busy}
                onClick={undoLastAppliedChange}
              >
                <Undo2 size={14} />
                Undo last applied change
              </button>
            )}
          </aside>
        </div>
      )}
      {busy && <p className="page-studio-loading" role="status">Saving or loading…</p>}
    </section>
  );
}
