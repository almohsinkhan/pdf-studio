import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import * as pdfjsLib from "pdfjs-dist";
import type { PDFDocumentProxy } from "pdfjs-dist";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  FilePenLine,
  FilePlus2,
  FileType2,
  Files,
  Eye,
  EyeOff,
  ImagePlus,
  Images,
  ListOrdered,
  LoaderCircle,
  LockKeyhole,
  Minimize2,
  RotateCw,
  Save,
  Scissors,
  Type,
  Trash2,
  X,
} from "lucide-react";
import type { EditTool } from "./EditToolbar";
import { PdfViewer, type PdfViewerProps } from "./PdfViewer";
import PageStudio from "./PageStudio";
import { PasswordPrompt } from "./PasswordPrompt";
import type { TextAnnotationStyle } from "../types/annotations";
import {
  addWatermark,
  addPageNumbers,
  compressPdf,
  convertOfficeToPdf,
  imagesToPdf,
  mergePdfs,
  pdfToImages,
  protectOrUnlockPdf,
  readPdfMetadata,
  removePages,
  formatPageRanges,
  rotatePdf,
  rearrangePdfPages,
  splitIntoRanges,
  splitEveryPage,
  splitEqualParts,
  parsePageSelection,
  updatePdfMetadata,
} from "../utils/pdfTools";
import type { PdfMetadata } from "../utils/pdfTools";
import {
  getFilePdfCacheKey,
  getPdfCacheKey,
  PdfThumbnail,
  usePdfDocument,
} from "./PdfThumbnail";

interface PdfInput {
  name: string;
  bytes: Uint8Array;
  cacheKey: string;
  password?: string;
}

interface MergeItem {
  id: string;
  file: File;
}

interface ImageItem {
  id: string;
  name: string;
  bytes: Uint8Array;
  mimeType: "image/png" | "image/jpeg";
}

interface ToolsHubProps {
  openPdfBytes: Uint8Array | null;
  pdfPassword: string | null;
  pdfBytesDecrypted: boolean;
  openPdfName: string | null;
  openPdfPageCount: number;
  onSaveOutput: (bytes: Uint8Array, fileName: string) => Promise<boolean>;
  editorProps: Omit<PdfViewerProps, "editMode" | "activeTool"> | null;
  textStyleDefaults: TextAnnotationStyle;
  onTextStyleChange: (changes: Partial<TextAnnotationStyle>) => void;
  activeTool: EditTool;
  onEditToolChange: (tool: EditTool) => void;
  onPickImage: () => void;
  onSaveEditedPdf: () => Promise<boolean>;
  isDirty: boolean;
}

type ToolId =
  | "page-studio"
  | "merge"
  | "split"
  | "images"
  | "pdf-images"
  | "watermark"
  | "page-numbers"
  | "rotate"
  | "remove"
  | "edit-pdf"
  | "organize-pages"
  | "compress"
  | "protect"
  | "metadata"
  | "office";

type ToolCategory =
  | "Organize"
  | "Convert"
  | "Edit"
  | "Optimize & Security";

type PdfSourceToolId =
  | "split"
  | "watermark"
  | "pdf-images"
  | "page-numbers"
  | "rotate"
  | "remove"
  | "compress"
  | "protect"
  | "metadata";

const EMPTY_PDF_METADATA: PdfMetadata = {
  title: "",
  author: "",
  subject: "",
  keywords: [],
  creator: "",
  producer: "",
};

const TOOL_CATEGORIES = [
  "All",
  "Organize",
  "Convert",
  "Edit",
  "Optimize & Security",
] as const;

const TOOLS: {
  id: ToolId;
  title: string;
  description: string;
  category: ToolCategory;
  Icon: typeof FilePlus2;
  ready: boolean;
}[] = [
  {
    id: "page-studio",
    title: "Page Studio",
    description:
      "Reorder, delete, rotate, split, extract, and merge pages in one place",
    category: "Organize",
    Icon: Scissors,
    ready: true,
  },
  {
    id: "images",
    title: "Images → PDF",
    description: "Convert PNG, JPG, or WebP to PDF",
    category: "Convert",
    Icon: ImagePlus,
    ready: true,
  },
  {
    id: "pdf-images",
    title: "PDF → Images",
    description: "Export pages as PNG or JPG images",
    category: "Convert",
    Icon: Images,
    ready: true,
  },
  {
    id: "compress",
    title: "Compress PDF",
    description: "Reduce file size with Ghostscript",
    category: "Optimize & Security",
    Icon: Minimize2,
    ready: true,
  },
  {
    id: "protect",
    title: "Protect / Unlock",
    description: "Add or remove a PDF password",
    category: "Optimize & Security",
    Icon: LockKeyhole,
    ready: true,
  },
  {
    id: "metadata",
    title: "Edit Metadata",
    description: "Update title, author, and subject",
    category: "Edit",
    Icon: FilePenLine,
    ready: true,
  },
  {
    id: "office",
    title: "Office → PDF",
    description: "Convert DOCX, PPTX, and XLSX",
    category: "Convert",
    Icon: FileType2,
    ready: true,
  },
];

interface Feedback {
  kind: "success" | "error";
  message: string;
}

async function fileToPdfInput(file: File): Promise<PdfInput> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return {
    name: file.name,
    bytes,
    cacheKey: await getFilePdfCacheKey(bytes),
  };
}

async function fileToImageInput(file: File): Promise<ImageItem> {
  const extension = file.name.split(".").pop()?.toLowerCase();
  const mimeType =
    file.type ||
    (extension === "jpg" || extension === "jpeg"
      ? "image/jpeg"
      : extension === "png"
        ? "image/png"
        : extension === "webp"
          ? "image/webp"
          : "");
  const id = crypto.randomUUID();
  if (mimeType === "image/png" || mimeType === "image/jpeg") {
    return {
      id,
      name: file.name,
      bytes: new Uint8Array(await file.arrayBuffer()),
      mimeType,
    };
  }
  if (mimeType !== "image/webp") {
    throw new Error(`Unsupported image format: ${file.name}`);
  }

  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error(`Could not convert ${file.name} to PNG.`);
    context.drawImage(bitmap, 0, 0);
    const response = await fetch(canvas.toDataURL("image/png"));
    return {
      id,
      name: file.name.replace(/\.webp$/i, ".png"),
      bytes: new Uint8Array(await response.arrayBuffer()),
      mimeType: "image/png",
    };
  } finally {
    bitmap.close();
  }
}

function moveItem<T>(items: T[], index: number, offset: number): T[] {
  const destination = index + offset;
  if (destination < 0 || destination >= items.length) return items;
  const next = [...items];
  [next[index], next[destination]] = [next[destination], next[index]];
  return next;
}

function sourceName(source: PdfInput | null, openPdfName: string | null) {
  return source?.name ?? openPdfName ?? "No PDF selected";
}

function ToolFeedback({ feedback }: { feedback?: Feedback }) {
  if (!feedback) return null;
  return (
    <p
      className={`tools-feedback ${feedback.kind}`}
      role={feedback.kind === "error" ? "alert" : "status"}
    >
      {feedback.message}
    </p>
  );
}

type SplitMode = "custom" | "every" | "equal" | "pick";

const SplitPageCard = memo(function SplitPageCard({
  pdfDoc,
  pdfCacheKey,
  pageNumber,
  mode,
  groupIndex,
  picked,
  onTogglePickedPage,
}: {
  pdfDoc: PDFDocumentProxy;
  pdfCacheKey: string;
  pageNumber: number;
  mode: SplitMode;
  groupIndex: number | undefined;
  picked: boolean;
  onTogglePickedPage: (pageNumber: number) => void;
}) {
  const grouped = mode !== "pick" && groupIndex !== undefined;
  return (
    <button
      type="button"
      className={`split-page-card ${
        mode === "pick" && picked ? "picked" : ""
      } ${grouped ? "grouped" : ""}`}
      style={
        grouped
          ? {
              "--split-group-color":
                SPLIT_GROUP_COLORS[groupIndex % SPLIT_GROUP_COLORS.length],
            } as CSSProperties
          : undefined
      }
      aria-label={`Page ${pageNumber}${picked ? ", selected" : ""}`}
      aria-pressed={mode === "pick" ? picked : undefined}
      onClick={() => {
        if (mode === "pick") onTogglePickedPage(pageNumber);
      }}
    >
      <PdfThumbnail
        pdfDoc={pdfDoc}
        pdfCacheKey={pdfCacheKey}
        pageNumber={pageNumber}
        className="split-thumbnail-content"
        showPlaceholderPageNumber={false}
      />
      <span className="split-page-number">{pageNumber}</span>
      {mode === "pick" && (
        <span className="split-page-check" aria-hidden="true">
          {picked ? "✓" : ""}
        </span>
      )}
    </button>
  );
});

const RemovePageCard = memo(function RemovePageCard({
  pdfDoc,
  pdfCacheKey,
  pageNumber,
  marked,
  onTogglePage,
}: {
  pdfDoc: PDFDocumentProxy;
  pdfCacheKey: string;
  pageNumber: number;
  marked: boolean;
  onTogglePage: (pageNumber: number) => void;
}) {
  return (
    <button
      type="button"
      className={`split-page-card remove-page-card ${
        marked ? "marked" : ""
      }`}
      aria-label={`Page ${pageNumber}${
        marked ? ", marked for removal" : ""
      }`}
      aria-pressed={marked}
      onClick={() => onTogglePage(pageNumber)}
    >
      <PdfThumbnail
        pdfDoc={pdfDoc}
        pdfCacheKey={pdfCacheKey}
        pageNumber={pageNumber}
        className="split-thumbnail-content"
        showPlaceholderPageNumber={false}
      />
      <span className="split-page-number">{pageNumber}</span>
      {marked && (
        <span className="remove-page-badge" aria-hidden="true">
          × Remove
        </span>
      )}
    </button>
  );
});

const RearrangePageCard = memo(function RearrangePageCard({
  pdfDoc,
  pdfCacheKey,
  pageNumber,
  outputPosition,
  rotation,
  canMoveDown,
  onMove,
  onRotate,
  onRemove,
}: {
  pdfDoc: PDFDocumentProxy;
  pdfCacheKey: string;
  pageNumber: number;
  outputPosition: number;
  rotation: number;
  canMoveDown: boolean;
  onMove: (outputPosition: number, direction: -1 | 1) => void;
  onRotate: (pageNumber: number) => void;
  onRemove: (pageNumber: number) => void;
}) {
  return (
    <article className="rearrange-page-card">
      <div className="rearrange-page-preview">
        <PdfThumbnail
          pdfDoc={pdfDoc}
          pdfCacheKey={pdfCacheKey}
          pageNumber={pageNumber}
          className="rearrange-thumbnail-content"
          showPlaceholderPageNumber={false}
          imageRotation={rotation}
        />
        <span className="split-page-number">{outputPosition + 1}</span>
      </div>
      <div className="rearrange-page-caption">
        Output page {outputPosition + 1} · Original {pageNumber}
      </div>
      <div className="rearrange-page-actions">
        <button
          type="button"
          aria-label={`Move original page ${pageNumber} up`}
          title="Move up"
          disabled={outputPosition === 0}
          onClick={() => onMove(outputPosition, -1)}
        >
          <ArrowUp size={14} />
        </button>
        <button
          type="button"
          aria-label={`Move original page ${pageNumber} down`}
          title="Move down"
          disabled={!canMoveDown}
          onClick={() => onMove(outputPosition, 1)}
        >
          <ArrowDown size={14} />
        </button>
        <button
          type="button"
          aria-label={`Rotate original page ${pageNumber}`}
          title="Rotate 90°"
          onClick={() => onRotate(pageNumber)}
        >
          <RotateCw size={14} />
        </button>
        <button
          type="button"
          className="rearrange-delete-page"
          aria-label={`Remove original page ${pageNumber}`}
          title="Remove page"
          onClick={() => onRemove(pageNumber)}
        >
          <Trash2 size={14} />
        </button>
      </div>
    </article>
  );
});

const SPLIT_MODES: {
  id: SplitMode;
  title: string;
  description: string;
  Icon: typeof Scissors;
}[] = [
  {
    id: "custom",
    title: "Custom",
    description: "Choose split points or page ranges",
    Icon: Scissors,
  },
  {
    id: "every",
    title: "Every page",
    description: "Make one PDF per page",
    Icon: Files,
  },
  {
    id: "equal",
    title: "Equal parts",
    description: "Split into equal page groups",
    Icon: ListOrdered,
  },
  {
    id: "pick",
    title: "Pick pages",
    description: "Extract selected pages together",
    Icon: FilePlus2,
  },
];

const SPLIT_GROUP_COLORS = [
  "#4c8ee8",
  "#a779e8",
  "#36a889",
  "#d39145",
  "#d36578",
];

function compactPageList(pages: number[]): string {
  const ranges: string[] = [];
  for (let index = 0; index < pages.length; ) {
    const start = pages[index];
    let end = start;
    while (pages[index + 1] === end + 1) {
      index += 1;
      end = pages[index];
    }
    ranges.push(start === end ? String(start) : `${start}-${end}`);
    index += 1;
  }
  return ranges.join(", ");
}

function parseCustomSplitGroups(
  value: string,
  totalPages: number
): { groups: number[][]; error: string | null } {
  if (!totalPages) return { groups: [], error: null };
  if (!value.trim()) {
    return {
      groups: [Array.from({ length: totalPages }, (_, index) => index + 1)],
      error: null,
    };
  }
  const groups: number[][] = [];
  const seen = new Set<number>();
  const entries = value.split(",");
  for (const entry of entries) {
    const match = entry.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!match) {
      return { groups: [], error: `Invalid page range: "${entry.trim()}".` };
    }
    const start = Number(match[1]);
    const end = match[2] ? Number(match[2]) : start;
    if (start > end) {
      return { groups: [], error: "Page ranges must be in ascending order." };
    }
    if (start < 1 || end > totalPages) {
      return {
        groups: [],
        error: `Page numbers must be between 1 and ${totalPages}.`,
      };
    }
    const group: number[] = [];
    for (let page = start; page <= end; page += 1) {
      if (seen.has(page)) {
        return { groups: [], error: `Page ${page} is included more than once.` };
      }
      seen.add(page);
      group.push(page);
    }
    groups.push(group);
  }
  return { groups, error: null };
}

function splitGroupsFromCuts(totalPages: number, cuts: Set<number>): number[][] {
  const groups: number[][] = [];
  let current: number[] = [];
  for (let page = 1; page <= totalPages; page += 1) {
    current.push(page);
    if (cuts.has(page) || page === totalPages) {
      groups.push(current);
      current = [];
    }
  }
  return groups;
}

function groupsToCuts(groups: number[][]): Set<number> {
  return new Set(
    groups.slice(0, -1).flatMap((group, index) => {
      const next = groups[index + 1];
      const last = group[group.length - 1];
      return last !== undefined && next[0] === last + 1 ? [last] : [];
    })
  );
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

type PageNumberPosition =
  | "top-left"
  | "top-center"
  | "top-right"
  | "bottom-left"
  | "bottom-center"
  | "bottom-right";

type PreviewOverlay =
  | {
      kind: "watermark";
      text: string;
      opacity: number;
      fontSize: number;
      angle: number;
      color: string;
      pages: "all" | string;
    }
  | {
      kind: "page-number";
      position: PageNumberPosition;
      startNum: number;
      fontSize: number;
      format: "number" | "page" | "fraction";
      pages: "all" | string;
    };

function isPageInRange(
  pageNumber: number,
  pageRange: "all" | string,
  totalPages: number
): boolean {
  if (pageRange === "all") return true;
  try {
    return parsePageSelection(pageRange, totalPages).includes(pageNumber);
  } catch {
    return false;
  }
}

function LivePdfPreview({
  source,
  overlay,
}: {
  source: PdfInput | null;
  overlay: PreviewOverlay;
}) {
  const { pdfDoc, loading, error } = usePdfDocument(
    source?.bytes ?? null,
    source?.password
  );
  const [startPage, setStartPage] = useState(1);
  const [previewWidth, setPreviewWidth] = useState(0);
  const [pageWidths, setPageWidths] = useState<Record<number, number>>({});
  const firstPreviewRef = useRef<HTMLDivElement>(null);
  const totalPages = pdfDoc?.numPages ?? 0;
  const pageCount = totalPages > 4 ? 3 : totalPages;
  const maxStartPage = Math.max(1, totalPages - pageCount + 1);
  const previewPages = useMemo(
    () =>
      Array.from(
        { length: pageCount },
        (_unused, index) => startPage + index
      ).filter((pageNumber) => pageNumber <= totalPages),
    [pageCount, startPage, totalPages]
  );
  const fallbackPageWidth =
    pageWidths[previewPages[0]] ?? Object.values(pageWidths)[0] ?? 612;
  const previewWidthPx = previewWidth || 160;

  useEffect(() => {
    setStartPage(1);
    setPageWidths({});
  }, [source?.bytes]);

  useEffect(() => {
    if (!pdfDoc || !previewPages.length) return;
    let active = true;
    void Promise.all(
      previewPages.map(async (pageNumber) => {
        const page = await pdfDoc.getPage(pageNumber);
        return [pageNumber, page.getViewport({ scale: 1 }).width] as const;
      })
    )
      .then((entries) => {
        if (active) {
          setPageWidths((previous) => ({
            ...previous,
            ...Object.fromEntries(entries),
          }));
        }
      })
      .catch((cause: unknown) => {
        if (active) {
          console.error("Could not measure PDF preview pages:", cause);
        }
      });
    return () => {
      active = false;
    };
  }, [pdfDoc, previewPages]);

  useEffect(() => {
    const element = firstPreviewRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      setPreviewWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [previewPages.length, pdfDoc]);

  const goToStartPage = (pageNumber: number) => {
    if (!Number.isFinite(pageNumber)) return;
    setStartPage(Math.max(1, Math.min(maxStartPage, Math.floor(pageNumber))));
  };

  return (
    <section className="pdf-operation-preview-column" aria-label="Live preview">
      <header className="pdf-operation-preview-heading">
        <div>
          <strong>Live preview</strong>
          <span>{source?.name ?? "Choose a PDF to preview"}</span>
        </div>
        {totalPages > 4 && (
          <div className="pdf-preview-navigation">
            <button
              type="button"
              disabled={startPage <= 1}
              onClick={() => goToStartPage(startPage - 3)}
            >
              Prev
            </button>
            <label>
              <span className="sr-only">Jump to preview page</span>
              <input
                type="number"
                min={1}
                max={maxStartPage}
                value={startPage}
                onChange={(event) =>
                  goToStartPage(Number(event.currentTarget.value))
                }
                aria-label="Jump to preview page"
              />
              <span>of {totalPages}</span>
            </label>
            <button
              type="button"
              disabled={startPage >= maxStartPage}
              onClick={() => goToStartPage(startPage + 3)}
            >
              Next
            </button>
          </div>
        )}
      </header>
      {loading && <p className="pdf-preview-message">Loading preview…</p>}
      {error && <p className="pdf-preview-message error">{error}</p>}
      {!source && <p className="pdf-preview-message">Choose a PDF to see the live preview.</p>}
      {pdfDoc && !error && (
        <div className="pdf-operation-preview-grid">
          {previewPages.map((pageNumber, index) => {
            const pageWidthPt =
              pageWidths[pageNumber] ?? fallbackPageWidth;
            const fontSizePx =
              (overlay.fontSize / pageWidthPt) * previewWidthPx;
            const paddingPx = (18 / pageWidthPt) * previewWidthPx;
            const showOverlay = isPageInRange(
              pageNumber,
              overlay.pages,
              totalPages
            );
            let pageNumberText = "";
            if (overlay.kind === "page-number") {
              const number = overlay.startNum + pageNumber - 1;
              pageNumberText =
                overlay.format === "page"
                  ? `Page ${number}`
                  : overlay.format === "fraction"
                    ? `${number} / ${totalPages}`
                    : String(number);
            }
            return (
              <div
                className="pdf-operation-preview-item"
                key={pageNumber}
                ref={index === 0 ? firstPreviewRef : undefined}
              >
                <div className="pdf-operation-preview-page">
                  <PdfThumbnail
                    pdfDoc={pdfDoc}
                    pdfCacheKey={source?.cacheKey ?? ""}
                    pageNumber={pageNumber}
                    className="pdf-operation-preview-thumbnail"
                    showPlaceholderPageNumber={false}
                  />
                  {showOverlay && overlay.kind === "watermark" && overlay.text && (
                    <span
                      className="pdf-watermark-preview-overlay"
                      style={{
                        opacity: overlay.opacity,
                        color: overlay.color,
                        fontSize: `${fontSizePx}px`,
                        transform: `rotate(${overlay.angle}deg)`,
                      }}
                    >
                      {overlay.text}
                    </span>
                  )}
                  {showOverlay && overlay.kind === "page-number" && (
                    <span
                      className={`pdf-page-number-preview-overlay ${overlay.position}`}
                      style={{
                        fontSize: `${fontSizePx}px`,
                        padding: `${paddingPx}px`,
                      }}
                    >
                      {pageNumberText}
                    </span>
                  )}
                  {!showOverlay && (
                    <span className="pdf-preview-skipped">Skipped</span>
                  )}
                </div>
                <span className="pdf-operation-preview-label">
                  Page {pageNumber}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function SplitWorkspace({
  source,
  openPdfBytes,
  onUseOpenPdf,
  onChooseFile,
  onSaveOutput,
}: {
  source: PdfInput | null;
  openPdfBytes: Uint8Array | null;
  onUseOpenPdf: () => void;
  onChooseFile: (file: File | undefined) => void;
  onSaveOutput: (bytes: Uint8Array, fileName: string) => Promise<boolean>;
}) {
  const [mode, setMode] = useState<SplitMode>("custom");
  const [customRange, setCustomRange] = useState("");
  const [equalPages, setEqualPages] = useState(4);
  const [pickRange, setPickRange] = useState("");
  const [pickedPages, setPickedPages] = useState<number[]>([]);
  const pickRangeRef = useRef("");
  const pickedPagesRef = useRef<number[]>([]);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<Feedback | null>(null);
  const { pdfDoc, loading: loadingPdf, error: pdfError } = usePdfDocument(
    source?.bytes ?? null,
    source?.password
  );

  useEffect(() => {
    setCustomRange("");
    pickRangeRef.current = "";
    pickedPagesRef.current = [];
    setPickRange("");
    setPickedPages([]);
    setStatus(null);
  }, [source?.bytes]);

  const totalPages = pdfDoc?.numPages ?? 0;
  useEffect(() => {
    if (pdfDoc) setCustomRange(`1-${pdfDoc.numPages}`);
  }, [pdfDoc]);
  const parsedCustom = parseCustomSplitGroups(customRange, totalPages);
  const parsedPicked = (() => {
    if (!pickRange.trim()) return pickedPages;
    try {
      return parsePageSelection(pickRange, totalPages);
    } catch {
      return [];
    }
  })();
  const equalGroups =
    totalPages && Number.isInteger(equalPages) && equalPages > 0
      ? Array.from({ length: Math.ceil(totalPages / equalPages) }, (_, index) =>
          Array.from(
            {
              length: Math.min(
                equalPages,
                totalPages - index * equalPages
              ),
            },
            (_unused, pageIndex) => index * equalPages + pageIndex + 1
          )
        )
      : [];
  const groups =
    mode === "every"
      ? Array.from({ length: totalPages }, (_unused, index) => [index + 1])
      : mode === "equal"
        ? equalGroups
        : mode === "pick"
          ? (parsedPicked.length ? [parsedPicked] : [])
          : parsedCustom.groups;
  const customCuts = groupsToCuts(parsedCustom.groups);
  const selectedPages = new Set(parsedPicked);
  const pageGroup = new Map<number, number>();
  groups.forEach((group, groupIndex) =>
    group.forEach((page) => pageGroup.set(page, groupIndex))
  );
  const baseName = source?.name.replace(/\.pdf$/i, "") || "document";
  const canSplit =
    !!source &&
    !!pdfDoc &&
    !pdfError &&
    groups.length > 0 &&
    (mode !== "custom" || !parsedCustom.error) &&
    (mode !== "pick" || parsedPicked.length > 0) &&
    (mode !== "equal" || (Number.isInteger(equalPages) && equalPages > 0));

  const toggleCustomCut = (boundary: number) => {
    let cuts = customCuts;
    const coversWholeDocument =
      parsedCustom.groups.flat().length === totalPages &&
      parsedCustom.groups.flat().every((page, index) => page === index + 1);
    if (!coversWholeDocument) cuts = new Set();
    const next = new Set(cuts);
    if (next.has(boundary)) next.delete(boundary);
    else next.add(boundary);
    setCustomRange(
      splitGroupsFromCuts(totalPages, next)
        .map((group) => compactPageList(group))
        .join(", ")
    );
    setMode("custom");
  };

  const togglePickedPage = useCallback((page: number) => {
    let currentPages = pickedPagesRef.current;
    if (pickRangeRef.current.trim()) {
      try {
        currentPages = parsePageSelection(pickRangeRef.current, totalPages);
      } catch {
        currentPages = [];
      }
    }
    const next = currentPages.includes(page)
      ? currentPages.filter((item) => item !== page)
      : [...currentPages, page].sort((left, right) => left - right);
    pickedPagesRef.current = next;
    pickRangeRef.current = compactPageList(next);
    setPickedPages(next);
    setPickRange(pickRangeRef.current);
  }, [totalPages]);

  const handleSplit = async () => {
    if (!source || !canSplit) return;
    setSaving(true);
    setStatus(null);
    try {
      let outputBytes: Uint8Array[];
      if (mode === "every") {
        outputBytes = await splitEveryPage(source.bytes);
      } else if (mode === "equal") {
        outputBytes = await splitEqualParts(source.bytes, equalPages);
      } else {
        outputBytes = await splitIntoRanges(source.bytes, groups);
      }

      let savedCount = 0;
      for (let index = 0; index < outputBytes.length; index += 1) {
        const outputName =
          mode === "pick" && outputBytes.length === 1
            ? `${baseName}-extracted.pdf`
            : `${baseName}-part${index + 1}.pdf`;
        const saved = await onSaveOutput(outputBytes[index], outputName);
        if (!saved) break;
        savedCount += 1;
      }
      setStatus({
        kind: savedCount === outputBytes.length ? "success" : "error",
        message:
          savedCount === outputBytes.length
            ? `Saved ${savedCount} PDF${savedCount === 1 ? "" : "s"}.`
            : savedCount
              ? `Saved ${savedCount} of ${outputBytes.length} PDFs; the remaining saves were cancelled.`
              : "Save cancelled.",
      });
    } catch (error) {
      setStatus({
        kind: "error",
        message:
          error instanceof Error ? error.message : "Could not split this PDF.",
      });
    } finally {
      setSaving(false);
    }
  };

  const modeTiles = (
    <div className="split-mode-grid">
      {SPLIT_MODES.map(({ id, title, description, Icon }) => (
        <button
          key={id}
          type="button"
          className={`split-mode-tile ${mode === id ? "active" : ""}`}
          aria-pressed={mode === id}
          onClick={() => setMode(id)}
        >
          <Icon size={16} />
          <span>
            <strong>{title}</strong>
            <small>{description}</small>
          </span>
        </button>
      ))}
    </div>
  );

  return (
    <section className="split-workspace" aria-label="Split PDF">
      {!source ? (
        <div className="split-empty-state">
          <label className="split-dropzone">
            <FilePlus2 size={26} />
            <strong>Select PDF File</strong>
            <span>Choose a PDF to preview and split its pages.</span>
            <input
              type="file"
              accept="application/pdf,.pdf"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                onChooseFile(file);
              }}
            />
          </label>
          {modeTiles}
        </div>
      ) : (
        <div className="split-columns">
          <div className="split-preview-column">
            <div className="split-file-info">
              <div className="split-file-details">
                <strong title={source.name}>{source.name}</strong>
                <span>
                  {loadingPdf
                    ? "Loading pages..."
                    : `${totalPages} pages · ${formatFileSize(source.bytes.byteLength)}`}
                </span>
              </div>
              <label className="tools-secondary-button split-change-button">
                Change PDF
                <input
                  type="file"
                  accept="application/pdf,.pdf"
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    onChooseFile(file);
                  }}
                />
              </label>
              {openPdfBytes && source.bytes !== openPdfBytes && (
                <button
                  type="button"
                  className="tools-secondary-button split-change-button"
                  onClick={onUseOpenPdf}
                >
                  Use open PDF
                </button>
              )}
            </div>
            {pdfError && (
              <p className="tools-feedback error" role="alert">
                {pdfError}
              </p>
            )}
            {loadingPdf && (
              <div className="split-loading">Loading page previews...</div>
            )}
            {pdfDoc && !pdfError && (
              <div className="split-page-grid">
                {Array.from({ length: totalPages }, (_unused, index) => {
                  const page = index + 1;
                  const groupIndex = pageGroup.get(page);
                  const isPicked = selectedPages.has(page);
                  const isCutAfter = customCuts.has(page);
                  const canShowCut =
                    page < totalPages && (mode === "custom" || mode === "every");
                  return (
                    <div className="split-page-slot" key={page}>
                      <SplitPageCard
                        pdfDoc={pdfDoc}
                        pdfCacheKey={source.cacheKey}
                        pageNumber={page}
                        mode={mode}
                        groupIndex={groupIndex}
                        picked={isPicked}
                        onTogglePickedPage={togglePickedPage}
                      />
                      {canShowCut && (
                        <button
                          type="button"
                          className={`split-cut-button ${
                            mode === "every" || isCutAfter ? "active" : ""
                          }`}
                          aria-label={`${
                            mode === "every" || isCutAfter ? "Remove" : "Add"
                          } split after page ${page}`}
                          title={`Split after page ${page}`}
                          onClick={() => {
                            if (mode === "every") {
                              const cuts = new Set(
                                Array.from(
                                  { length: Math.max(0, totalPages - 1) },
                                  (_unused, cutIndex) => cutIndex + 1
                                )
                              );
                              cuts.delete(page);
                              setCustomRange(
                                splitGroupsFromCuts(totalPages, cuts)
                                  .map((group) => compactPageList(group))
                                  .join(", ")
                              );
                              setMode("custom");
                            } else {
                              toggleCustomCut(page);
                            }
                          }}
                        >
                          <Scissors size={13} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          <aside className="split-controls">
            <h2>Split options</h2>
            {modeTiles}
            {mode === "custom" && (
              <label className="tools-field">
                <span>Page groups (comma-separated)</span>
                <input
                  value={customRange}
                  placeholder="1-3, 4-8, 9-12"
                  onChange={(event) => setCustomRange(event.target.value)}
                />
                <small className="split-field-hint">
                  Click a scissor between pages to add or remove a split.
                </small>
              </label>
            )}
            {mode === "equal" && (
              <label className="tools-field">
                <span>Pages per file</span>
                <input
                  type="number"
                  min="1"
                  max={Math.max(totalPages, 1)}
                  value={equalPages}
                  onChange={(event) => setEqualPages(Number(event.target.value))}
                />
              </label>
            )}
            {mode === "pick" && (
              <label className="tools-field">
                <span>Pages to extract</span>
                <input
                  value={pickRange}
                  placeholder="1, 3, 5-7"
                  onChange={(event) => {
                    pickRangeRef.current = event.currentTarget.value;
                    setPickRange(pickRangeRef.current);
                    try {
                      const next = parsePageSelection(
                        pickRangeRef.current,
                        totalPages
                      );
                      pickedPagesRef.current = next;
                      setPickedPages(next);
                    } catch {
                      pickedPagesRef.current = [];
                      setPickedPages([]);
                    }
                  }}
                />
              </label>
            )}
            <div className="split-output-preview">
              <h3>Output preview <span>{groups.length}</span></h3>
              {groups.length ? (
                <ul>
                  {groups.map((group, index) => {
                    const fileName =
                      mode === "pick" && groups.length === 1
                        ? `${baseName}-extracted.pdf`
                        : `${baseName}-part${index + 1}.pdf`;
                    return (
                      <li key={`${fileName}-${index}`}>
                        <strong title={fileName}>{fileName}</strong>
                        <span>
                          Pages {compactPageList(group).replace(/-/g, "–")} ·{" "}
                          {group.length} {group.length === 1 ? "page" : "pages"}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="split-no-output">
                  {mode === "custom" && parsedCustom.error
                    ? parsedCustom.error
                    : "Choose pages to see the output files."}
                </p>
              )}
            </div>
            <button
              type="button"
              className="tools-primary-button"
              disabled={!canSplit || loadingPdf || saving}
              onClick={() => void handleSplit()}
            >
              {saving
                ? "Splitting..."
                : mode === "pick"
                  ? `Extract ${parsedPicked.length} page${parsedPicked.length === 1 ? "" : "s"}`
                  : `Split into ${groups.length} file${groups.length === 1 ? "" : "s"}`}
            </button>
            {status && (
              <p
                className={`tools-feedback ${status.kind}`}
                role={status.kind === "error" ? "alert" : "status"}
              >
                {status.message}
              </p>
            )}
          </aside>
        </div>
      )}
    </section>
  );
}

function RemovePagesWorkspace({
  source,
  openPdfBytes,
  onChooseFile,
  onUseOpenPdf,
  onRemove,
  busy,
  feedback,
}: {
  source: PdfInput | null;
  openPdfBytes: Uint8Array | null;
  onChooseFile: (file: File | undefined) => void;
  onUseOpenPdf: () => void;
  onRemove: (pageRange: string) => void;
  busy: boolean;
  feedback?: Feedback;
}) {
  const [pageRange, setPageRange] = useState("");
  const pageRangeRef = useRef("");
  const { pdfDoc, loading: loadingPdf, error: pdfError } = usePdfDocument(
    source?.bytes ?? null,
    source?.password
  );
  useEffect(() => {
    pageRangeRef.current = "";
    setPageRange("");
  }, [source?.bytes]);

  const totalPages = pdfDoc?.numPages ?? 0;
  let selectedPages = new Set<number>();
  let rangeError: string | null = null;
  if (pageRange.trim()) {
    try {
      selectedPages = new Set(parsePageSelection(pageRange, totalPages));
    } catch (error) {
      rangeError =
        error instanceof Error ? error.message : "Enter a valid page range.";
    }
  }
  const selectedCount = selectedPages.size;
  const leavesNoPages = totalPages > 0 && selectedCount >= totalPages;
  const canRemove =
    !!source &&
    !loadingPdf &&
    !pdfError &&
    !rangeError &&
    selectedCount > 0 &&
    !leavesNoPages;

  const updatePageRange = (value: string) => {
    pageRangeRef.current = value;
    setPageRange(value);
  };
  const togglePage = useCallback(
    (page: number) => {
      let currentPages: number[] = [];
      if (pageRangeRef.current.trim()) {
        try {
          currentPages = parsePageSelection(pageRangeRef.current, totalPages);
        } catch {
          currentPages = [];
        }
      }
      const nextPages = currentPages.includes(page)
        ? currentPages.filter((currentPage) => currentPage !== page)
        : [...currentPages, page].sort((left, right) => left - right);
      pageRangeRef.current = formatPageRanges(nextPages);
      setPageRange(pageRangeRef.current);
    },
    [totalPages]
  );
  const setQuickSelection = (pages: number[]) =>
    updatePageRange(formatPageRanges(pages));

  return (
    <section className="remove-workspace" aria-label="Remove PDF pages">
      {!source ? (
        <div className="split-empty-state">
          <label className="split-dropzone">
            <Trash2 size={26} />
            <strong>Select PDF File</strong>
            <span>Choose a PDF to mark pages for removal.</span>
            <input
              type="file"
              accept="application/pdf,.pdf"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                onChooseFile(file);
              }}
            />
          </label>
        </div>
      ) : (
        <div className="split-columns remove-columns">
          <div className="split-preview-column">
            <div className="split-file-info">
              <div className="split-file-details">
                <strong title={source.name}>{source.name}</strong>
                <span>
                  {loadingPdf
                    ? "Loading pages..."
                    : `${totalPages} pages · ${formatFileSize(source.bytes.byteLength)}`}
                </span>
              </div>
              <div className="split-file-actions">
                <label className="tools-secondary-button split-change-button">
                  Change PDF
                  <input
                    type="file"
                    accept="application/pdf,.pdf"
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      event.currentTarget.value = "";
                      onChooseFile(file);
                    }}
                  />
                </label>
                {openPdfBytes && source.bytes !== openPdfBytes && (
                  <button
                    type="button"
                    className="tools-secondary-button split-change-button"
                    onClick={onUseOpenPdf}
                  >
                    Use open PDF
                  </button>
                )}
              </div>
            </div>
            {pdfError && (
              <p className="tools-feedback error" role="alert">
                {pdfError}
              </p>
            )}
            {loadingPdf && (
              <div className="split-loading">Loading page previews...</div>
            )}
            {pdfDoc && !pdfError && (
              <div className="split-page-grid remove-page-grid">
                {Array.from({ length: totalPages }, (_unused, index) => {
                  const page = index + 1;
                  const marked = selectedPages.has(page);
                  return (
                    <RemovePageCard
                      key={page}
                      pdfDoc={pdfDoc}
                      pdfCacheKey={source.cacheKey}
                      pageNumber={page}
                      marked={marked}
                      onTogglePage={togglePage}
                    />
                  );
                })}
              </div>
            )}
          </div>
          <aside className="split-controls remove-controls">
            <h2>Remove pages</h2>
            <label className="tools-field">
              <span>Pages to remove</span>
              <input
                value={pageRange}
                placeholder="2, 4-6, 10"
                aria-invalid={!!rangeError}
                onChange={(event) => updatePageRange(event.target.value)}
              />
            </label>
            {rangeError && (
              <p className="tools-feedback error" role="alert">
                {rangeError}
              </p>
            )}
            <div className="remove-quick-actions" aria-label="Quick page selection">
              <button
                type="button"
                onClick={() =>
                  setQuickSelection(
                    Array.from({ length: totalPages }, (_, index) => index + 1)
                      .filter((page) => page % 2 === 1)
                  )
                }
                disabled={!totalPages}
              >
                Select Odd
              </button>
              <button
                type="button"
                onClick={() =>
                  setQuickSelection(
                    Array.from({ length: totalPages }, (_, index) => index + 1)
                      .filter((page) => page % 2 === 0)
                  )
                }
                disabled={!totalPages}
              >
                Select Even
              </button>
              <button
                type="button"
                onClick={() => setPageRange("")}
                disabled={!pageRange}
              >
                Clear
              </button>
            </div>
            <div className="remove-summary">
              <p>
                <span>Total pages</span>
                <strong>{totalPages}</strong>
              </p>
              <p className="removing">
                <span>Removing</span>
                <strong>{selectedCount} {selectedCount === 1 ? "page" : "pages"}</strong>
              </p>
              <p className="keeping">
                <span>Keeping</span>
                <strong>{Math.max(0, totalPages - selectedCount)} {totalPages - selectedCount === 1 ? "page" : "pages"}</strong>
              </p>
            </div>
            {leavesNoPages && (
              <p className="remove-warning" role="alert">
                At least one page must remain.
              </p>
            )}
            <button
              type="button"
              className="tools-primary-button remove-primary-button"
              disabled={!canRemove || busy}
              onClick={() => onRemove(pageRange)}
            >
              {busy
                ? "Removing..."
                : `Remove ${selectedCount} Page${selectedCount === 1 ? "" : "s"} & Save`}
            </button>
            <ToolFeedback feedback={feedback} />
          </aside>
        </div>
      )}
    </section>
  );
}

function RearrangeWorkspace({
  openPdfBytes,
  openPdfName,
  openPdfPageCount,
  onSaveOutput,
}: {
  openPdfBytes: Uint8Array | null;
  openPdfName: string | null;
  openPdfPageCount: number;
  onSaveOutput: (bytes: Uint8Array, fileName: string) => Promise<boolean>;
}) {
  const [source, setSource] = useState<PdfInput | null>(null);
  const [order, setOrder] = useState<number[]>([]);
  const [rotations, setRotations] = useState<Record<number, number>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<Feedback | null>(null);
  const {
    pdfDoc,
    loading,
    error: pdfError,
  } = usePdfDocument(source?.bytes ?? null, source?.password);

  useEffect(() => {
    setOrder([]);
    setRotations({});
    setError(null);
    setStatus(null);
  }, [source?.bytes]);

  useEffect(() => {
    if (pdfDoc) {
      setOrder(Array.from({ length: pdfDoc.numPages }, (_unused, i) => i + 1));
    }
  }, [pdfDoc]);

  const pageCount = pdfDoc?.numPages ?? 0;
  const displayedError = error ?? pdfError;

  const setSourceFromFile = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setStatus(null);
    try {
      if (
        file.type !== "application/pdf" &&
        !file.name.toLowerCase().endsWith(".pdf")
      ) {
        throw new Error("Choose a PDF file.");
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      setSource({
        name: file.name,
        bytes,
        cacheKey: await getFilePdfCacheKey(bytes),
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not read the PDF.");
    }
  };

  const useOpenPdf = () => {
    if (!openPdfBytes) return;
    setSource({
      name: openPdfName || "Document.pdf",
      bytes: openPdfBytes,
      cacheKey: getPdfCacheKey(openPdfBytes),
    });
  };

  const movePage = useCallback((index: number, direction: -1 | 1) => {
    setOrder((previous) => {
      const target = index + direction;
      if (target < 0 || target >= previous.length) return previous;
      const next = [...previous];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }, []);

  const rotatePage = useCallback((pageNumber: number) => {
    setRotations((previous) => ({
      ...previous,
      [pageNumber]: ((previous[pageNumber] ?? 0) + 90) % 360,
    }));
  }, []);

  const removePage = useCallback((pageNumber: number) => {
    setOrder((previous) => previous.filter((page) => page !== pageNumber));
  }, []);

  const exportRearrangedPdf = async () => {
    if (!source || order.length === 0) return;
    const baseName = source.name.replace(/\.pdf$/i, "");
    const outputName = `${baseName}-rearranged.pdf`;
    setSaving(true);
    setStatus(null);
    setError(null);
    try {
      const bytes = await rearrangePdfPages(source.bytes, order, rotations);
      const saved = await onSaveOutput(bytes, outputName);
      setStatus({
        kind: saved ? "success" : "error",
        message: saved ? `Saved ${outputName}.` : "Save cancelled.",
      });
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not rearrange this PDF."
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="tools-rearrange-workspace" aria-label="Rearrange PDF pages">
      {!source ? (
        <div className="split-empty-state">
          <label className="split-dropzone">
            <Files size={26} />
            <strong>Choose PDF</strong>
            <span>Upload a PDF to reorder, rotate, or remove pages.</span>
            <input
              type="file"
              accept="application/pdf,.pdf"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                void setSourceFromFile(file);
              }}
            />
          </label>
          {openPdfBytes && (
            <button
              type="button"
              className="tools-secondary-button"
              onClick={useOpenPdf}
            >
              Use Open PDF ({openPdfPageCount} pages)
            </button>
          )}
          {error && <p className="tools-feedback error" role="alert">{error}</p>}
        </div>
      ) : (
        <>
          <div className="split-file-info rearrange-file-info">
            <div className="split-file-details">
              <strong title={source.name}>{source.name}</strong>
              <span>
                {loading
                  ? "Loading pages..."
                  : `${pageCount} pages · ${formatFileSize(source.bytes.byteLength)}`}
              </span>
            </div>
            <div className="split-file-actions">
              <label className="tools-secondary-button split-change-button">
                Change PDF
                <input
                  type="file"
                  accept="application/pdf,.pdf"
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    void setSourceFromFile(file);
                  }}
                />
              </label>
              {openPdfBytes && (
                <button
                  type="button"
                  className="tools-secondary-button split-change-button"
                  onClick={useOpenPdf}
                >
                  Use Open PDF
                </button>
              )}
              <button
                type="button"
                className="tools-primary-button rearrange-export-button"
                disabled={loading || saving || order.length === 0}
                onClick={() => void exportRearrangedPdf()}
              >
                <Save size={14} />
                {saving ? "Exporting..." : "Export PDF"}
              </button>
            </div>
          </div>
          {displayedError && (
            <p className="tools-feedback error" role="alert">
              {displayedError}
            </p>
          )}
          {loading && (
            <div className="split-loading">Loading page previews...</div>
          )}
          {pdfDoc && !pdfError && (
            <>
              {order.length === 0 && (
                <p className="rearrange-empty-warning" role="alert">
                  Keep at least one page to export.
                </p>
              )}
              <div className="rearrange-page-grid">
                {order.map((pageNumber, index) => (
                  <RearrangePageCard
                    key={pageNumber}
                    pdfDoc={pdfDoc}
                    pdfCacheKey={source.cacheKey}
                    pageNumber={pageNumber}
                    outputPosition={index}
                    rotation={rotations[pageNumber] ?? 0}
                    canMoveDown={index < order.length - 1}
                    onMove={movePage}
                    onRotate={rotatePage}
                    onRemove={removePage}
                  />
                ))}
              </div>
            </>
          )}
          <ToolFeedback feedback={status ?? undefined} />
        </>
      )}
    </section>
  );
}

export function ToolsHub({
  openPdfBytes,
  pdfPassword,
  pdfBytesDecrypted,
  openPdfName,
  openPdfPageCount,
  onSaveOutput,
  editorProps,
  textStyleDefaults,
  onTextStyleChange,
  activeTool,
  onEditToolChange,
  onPickImage,
  onSaveEditedPdf,
  isDirty,
}: ToolsHubProps) {
  const selectedEditorAnnotation = editorProps?.annotations.find(
    (annotation) => annotation.id === editorProps.selectedAnnotationId
  );
  const selectedEditorText =
    selectedEditorAnnotation?.type === "text"
      ? selectedEditorAnnotation
      : null;
  const selectedEditableAnnotation =
    selectedEditorAnnotation?.type === "text" ||
    selectedEditorAnnotation?.type === "image"
      ? selectedEditorAnnotation
      : null;
  const toolbarTextStyle = selectedEditorText ?? textStyleDefaults;
  const [mergeFiles, setMergeFiles] = useState<MergeItem[]>([]);
  const [pdfSources, setPdfSources] = useState<
    Partial<Record<PdfSourceToolId, PdfInput>>
  >({});
  const [selectedTool, setSelectedTool] = useState<ToolId | null>(null);
  const [editPdfPanel, setEditPdfPanel] = useState<
    "canvas" | "watermark" | "page-numbers"
  >("canvas");
  const [activeCategory, setActiveCategory] =
    useState<(typeof TOOL_CATEGORIES)[number]>("All");
  const [watermarkText, setWatermarkText] = useState("CONFIDENTIAL");
  const [watermarkOpacity, setWatermarkOpacity] = useState(0.25);
  const [watermarkFontSize, setWatermarkFontSize] = useState(48);
  const [watermarkAngle, setWatermarkAngle] = useState(-45);
  const [watermarkColor, setWatermarkColor] = useState("#808080");
  const [watermarkScope, setWatermarkScope] = useState<"all" | "range">("all");
  const [watermarkRange, setWatermarkRange] = useState("");
  const [imageFiles, setImageFiles] = useState<ImageItem[]>([]);
  const [pageNumberPosition, setPageNumberPosition] =
    useState<PageNumberPosition>("bottom-center");
  const [pageNumberStart, setPageNumberStart] = useState(1);
  const [pageNumberFontSize, setPageNumberFontSize] = useState(12);
  const [pageNumberFormat, setPageNumberFormat] = useState<
    "number" | "page" | "fraction"
  >("number");
  const [pageNumberScope, setPageNumberScope] = useState<"all" | "range">(
    "all"
  );
  const [pageNumberRange, setPageNumberRange] = useState("");
  const [rotateDegrees, setRotateDegrees] = useState<90 | 180 | 270>(90);
  const [rotateRange, setRotateRange] = useState("all");
  const [imageExportFormat, setImageExportFormat] = useState<"png" | "jpeg">(
    "png"
  );
  const [imageExportScale, setImageExportScale] = useState(1.5);
  const [pdfImageExports, setPdfImageExports] = useState<
    { page: number; dataUrl: string }[]
  >([]);
  const [metadataValues, setMetadataValues] =
    useState<PdfMetadata | null>(EMPTY_PDF_METADATA);
  const [metadataKeywordsText, setMetadataKeywordsText] = useState("");
  const [metadataPassword, setMetadataPassword] = useState<string | null>(null);
  const [compressionLevel, setCompressionLevel] = useState(50);
  const [compressionResult, setCompressionResult] = useState<{
    originalBytes: number;
    compressedBytes: number;
  } | null>(null);
  const [protectionMode, setProtectionMode] =
    useState<"protect" | "unlock">("protect");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [officeFile, setOfficeFile] = useState<{
    name: string;
    bytes: Uint8Array;
    size: number;
  } | null>(null);
  const [passwordPrompt, setPasswordPrompt] = useState<{
    filename: string;
    incorrect: boolean;
    onSubmit: (password: string) => void;
    onCancel: () => void;
  } | null>(null);
  const [busyTool, setBusyTool] = useState<ToolId | null>(null);
  const [feedback, setFeedback] = useState<Partial<Record<ToolId, Feedback>>>(
    {}
  );

  const updateMetadataField = (
    field: Exclude<keyof PdfMetadata, "keywords">,
    value: string
  ) => {
    setMetadataValues((previous) => ({
      ...(previous ?? EMPTY_PDF_METADATA),
      [field]: value,
    }));
  };

  const reportError = (tool: ToolId, error: unknown) => {
    setFeedback((previous) => ({
      ...previous,
      [tool]: {
        kind: "error",
        message:
          error instanceof Error ? error.message : "The operation failed.",
      },
    }));
  };

  const runTool = async (
    tool: ToolId,
    outputName: string,
    operation: () => Promise<Uint8Array>
  ) => {
    setBusyTool(tool);
    setFeedback((previous) => {
      const next = { ...previous };
      delete next[tool];
      return next;
    });
    try {
      const bytes = await operation();
      const saved = await onSaveOutput(bytes, outputName);
      setFeedback((previous) => ({
        ...previous,
        [tool]: {
          kind: "success",
          message: saved ? `Saved ${outputName}.` : "Save cancelled.",
        },
      }));
    } catch (error) {
      reportError(tool, error);
    } finally {
      setBusyTool(null);
    }
  };

  const runEditedPdfSave = async () => {
    setBusyTool("edit-pdf");
    setFeedback((previous) => {
      const next = { ...previous };
      delete next["edit-pdf"];
      return next;
    });
    try {
      const saved = await onSaveEditedPdf();
      setFeedback((previous) => ({
        ...previous,
        "edit-pdf": {
          kind: saved ? "success" : "error",
          message: saved ? "Saved the edited PDF." : "Save cancelled.",
        },
      }));
    } catch (error) {
      reportError("edit-pdf", error);
    } finally {
      setBusyTool(null);
    }
  };

  const runPdfImageExport = async () => {
    const source = currentSource("pdf-images");
    if (!source) return;
    setBusyTool("pdf-images");
    setPdfImageExports([]);
    setFeedback((previous) => {
      const next = { ...previous };
      delete next["pdf-images"];
      return next;
    });
    try {
      const images = await pdfToImages(
        source.bytes,
        imageExportFormat,
        imageExportScale,
        source.password
      );
      setPdfImageExports(images);
      setFeedback((previous) => ({
        ...previous,
        "pdf-images": {
          kind: "success",
          message: `Rendered ${images.length} page image${images.length === 1 ? "" : "s"}.`,
        },
      }));
    } catch (error) {
      reportError("pdf-images", error);
    } finally {
      setBusyTool(null);
    }
  };

  const readPdfPicker = async (
    file: File | undefined,
    tool: PdfSourceToolId
  ) => {
    if (!file) return;
    let task: pdfjsLib.PDFDocumentLoadingTask | null = null;
    let taskDestroyed = false;
    let cancelled = false;
    let acceptedPassword: string | null = null;
    setBusyTool(tool);
    try {
      const source = await fileToPdfInput(file);
      task = pdfjsLib.getDocument({ data: source.bytes.slice() });
      task.onPassword = (
        updatePassword: (password: string) => void,
        reason: number
      ) => {
        setPasswordPrompt({
          filename: source.name,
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
      await task.promise;
      if (cancelled) return;

      let sourceBytes = source.bytes;
      let sourcePassword: string | undefined;
      let unlockError: unknown;
      if (acceptedPassword !== null) {
        try {
          sourceBytes = await protectOrUnlockPdf(
            source.bytes,
            "unlock",
            acceptedPassword
          );
        } catch (cause) {
          sourcePassword = acceptedPassword;
          unlockError = cause;
        }
      }
      if (cancelled) return;

      setPdfSources((previous) => ({
        ...previous,
        [tool]: { ...source, bytes: sourceBytes, password: sourcePassword },
      }));
      if (unlockError) {
        const detail =
          unlockError instanceof Error
            ? unlockError.message
            : "Unknown decryption error.";
        setFeedback((previous) => ({
          ...previous,
          [tool]: {
            kind: "error",
            message: `Opened for viewing, but could not decrypt this PDF for editing: ${detail}`,
          },
        }));
      } else {
        setFeedback((previous) => {
          const next = { ...previous };
          delete next[tool];
          return next;
        });
      }
    } catch (error) {
      if (!cancelled) reportError(tool, error);
    } finally {
      if (task && !taskDestroyed) {
        taskDestroyed = true;
        await task.destroy().catch(() => undefined);
      }
      setBusyTool(null);
    }
  };

    const addImages = async (files: File[]) => {
      if (!files.length) return;
    try {
        const added = await Promise.all(files.map(fileToImageInput));
      setImageFiles((previous) => [...previous, ...added]);
      setFeedback((previous) => {
        const next = { ...previous };
        delete next.images;
        return next;
      });
    } catch (error) {
      reportError("images", error);
    }
  };

  const currentSource = (tool: PdfSourceToolId): PdfInput | null => {
    const pairedSource =
      tool === "watermark"
        ? pdfSources["page-numbers"]
        : tool === "page-numbers"
          ? pdfSources.watermark
          : undefined;
    return pdfSources[tool] ??
    pairedSource ??
    (openPdfBytes && openPdfName
      ? {
          name: openPdfName,
          bytes: openPdfBytes,
          cacheKey: getPdfCacheKey(openPdfBytes),
          password: pdfBytesDecrypted ? undefined : pdfPassword ?? undefined,
        }
      : null);
  };

  useEffect(() => {
    if (selectedTool !== "metadata") return;
    const source = currentSource("metadata");
    if (!source) {
      setMetadataValues(EMPTY_PDF_METADATA);
      setMetadataKeywordsText("");
      setMetadataPassword(null);
      return;
    }

    let active = true;
    setMetadataPassword(
      source.password ??
        (source.name === openPdfName || source.bytes === openPdfBytes
          ? pdfPassword
          : null)
    );
    setMetadataValues(EMPTY_PDF_METADATA);
    setMetadataKeywordsText("");
    setFeedback((previous) => {
      const next = { ...previous };
      delete next.metadata;
      return next;
    });
    void readPdfMetadata(source.bytes)
      .then((metadata) => {
        if (active) {
          setMetadataValues(metadata);
          const keywords = Array.isArray(metadata.keywords)
            ? metadata.keywords.filter(
                (keyword): keyword is string => typeof keyword === "string"
              )
            : [];
          setMetadataKeywordsText(keywords.join(", "));
        }
      })
      .catch((error: unknown) => {
        if (active) reportError("metadata", error);
      });
    return () => {
      active = false;
    };
  }, [
    selectedTool,
    openPdfBytes,
    openPdfName,
    pdfPassword,
    pdfSources.metadata,
  ]);

  useEffect(() => {
    if (selectedTool === "compress") setCompressionResult(null);
  }, [selectedTool, openPdfBytes, openPdfName, pdfSources.compress]);

  const runCompression = async () => {
    const source = currentSource("compress");
    if (!source) return;
    setBusyTool("compress");
    setCompressionResult(null);
    setFeedback((previous) => {
      const next = { ...previous };
      delete next.compress;
      return next;
    });
    try {
      const bytes = await compressPdf(source.bytes, compressionLevel);
      const saved = await onSaveOutput(
        bytes,
        `${source.name.replace(/\.pdf$/i, "")}-compressed.pdf`
      );
      setCompressionResult({
        originalBytes: source.bytes.byteLength,
        compressedBytes: bytes.byteLength,
      });
      setFeedback((previous) => ({
        ...previous,
        compress: {
          kind: saved ? "success" : "error",
          message: saved ? `Saved compressed PDF.` : "Save cancelled.",
        },
      }));
    } catch (error) {
      reportError("compress", error);
    } finally {
      setBusyTool(null);
    }
  };

  const renderPdfSourcePicker = (tool: PdfSourceToolId) => (
    <div
      className={`tools-source-picker ${
        tool === "compress" || tool === "protect" || tool === "metadata"
          ? "centered-tools-source-picker"
          : ""
      }`}
    >
      <div className="tools-source-row">
        <label className="tools-file-picker">
          {currentSource(tool) ? "Change PDF" : "Choose PDF"}
          <input
            type="file"
            accept="application/pdf,.pdf"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              void readPdfPicker(file, tool);
            }}
          />
        </label>
        {openPdfBytes &&
          currentSource(tool) &&
          currentSource(tool)?.bytes !== openPdfBytes && (
          <button
            type="button"
            className="tools-secondary-button"
            onClick={() => {
              setPdfSources((previous) => {
                const next = { ...previous };
                delete next[tool];
                if (tool === "watermark" || tool === "page-numbers") {
                  delete next.watermark;
                  delete next["page-numbers"];
                }
                return next;
              });
            }}
          >
            Use open PDF
          </button>
          )}
      </div>
      <p className="tools-source-name">
        Source:{" "}
        {sourceName(currentSource(tool), openPdfBytes ? openPdfName : null)}
      </p>
    </div>
  );

  const selectedToolInfo = TOOLS.find((tool) => tool.id === selectedTool);
  const compressionSource = currentSource("compress");

  return (
    <main className="tools-hub">
      {selectedTool === null ? (
        <>
          <header className="tools-hub-header">
            <div>
              <p className="tools-eyebrow">PDF STUDIO</p>
              <h1>Tools</h1>
              <p>Simple utilities to work with your documents.</p>
            </div>
          </header>
          <nav className="tools-category-row" aria-label="Tool categories">
            {TOOL_CATEGORIES.map((category) => (
              <button
                key={category}
                type="button"
                className={
                  activeCategory === category ? "active" : ""
                }
                aria-pressed={activeCategory === category}
                onClick={() => setActiveCategory(category)}
              >
                {category}
              </button>
            ))}
          </nav>
          <div className="tools-launch-grid">
            {TOOLS.filter(
              (tool) =>
                activeCategory === "All" || tool.category === activeCategory
            ).map(({ id, title, description, category, Icon, ready }) => (
              <button
                key={id}
                type="button"
                className="tools-launch-card"
                onClick={() => {
                  if (id === "edit-pdf") {
                    onEditToolChange("text");
                    setEditPdfPanel("canvas");
                  }
                  setSelectedTool(id);
                }}
              >
                <span
                  className={`tools-icon-badge ${category
                    .toLowerCase()
                    .replace(/ /g, "-")
                    .replace(/&/g, "and")}`}
                >
                  <Icon size={18} />
                </span>
                <span className="tools-launch-title-row">
                  <strong>{title}</strong>
                  {!ready && <span className="tools-soon-badge">Soon</span>}
                </span>
                <span className="tools-launch-description">{description}</span>
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <header className="tools-workspace-header">
            <button
              type="button"
              className="tools-back-button"
              onClick={() => setSelectedTool(null)}
            >
              <ArrowLeft size={16} />
              Back to Tools
            </button>
            <div>
              <p className="tools-eyebrow">{selectedToolInfo?.category}</p>
              <h1>{selectedToolInfo?.title}</h1>
            </div>
          </header>
          {selectedTool === "page-studio" ? null : selectedToolInfo?.ready ? (
            <div
              className={`tools-workspace-content ${
                selectedTool === "split" || selectedTool === "remove"
                  ? "split-workspace-content"
                  : selectedTool === "edit-pdf" ||
                      selectedTool === "organize-pages"
                    ? "wide-tools-workspace-content"
                    : ""
              }`}
            >
              <div className="tools-workspace-card">
      {selectedTool === "edit-pdf" && (
        <nav className="edit-pdf-panel-tabs" aria-label="Edit PDF tools">
          <button
            type="button"
            className={editPdfPanel === "canvas" ? "active" : ""}
            aria-pressed={editPdfPanel === "canvas"}
            onClick={() => setEditPdfPanel("canvas")}
          >
            Text & Image
          </button>
          <button
            type="button"
            className={editPdfPanel === "watermark" ? "active" : ""}
            aria-pressed={editPdfPanel === "watermark"}
            onClick={() => setEditPdfPanel("watermark")}
          >
            Watermark
          </button>
          <button
            type="button"
            className={editPdfPanel === "page-numbers" ? "active" : ""}
            aria-pressed={editPdfPanel === "page-numbers"}
            onClick={() => setEditPdfPanel("page-numbers")}
          >
            Page Numbers
          </button>
        </nav>
      )}
      {selectedTool === "edit-pdf" && editPdfPanel === "canvas" && (
        <section className="tools-pdf-editor">
          {!editorProps ? (
            <div className="tools-editor-empty">
              <p>Open a PDF from the menu to add text or images.</p>
            </div>
          ) : (
            <>
              <div className="tools-pdf-editor-toolbar">
                <button
                  type="button"
                  className={activeTool === "text" ? "active" : ""}
                  aria-pressed={activeTool === "text"}
                  onClick={() => onEditToolChange("text")}
                >
                  <Type size={15} />
                  Add Text
                </button>
                <button
                  type="button"
                  className={activeTool === "image" ? "active" : ""}
                  aria-pressed={activeTool === "image"}
                  onClick={() => {
                    onEditToolChange("image");
                    onPickImage();
                  }}
                >
                  <ImagePlus size={15} />
                  Add Image
                </button>
                <span className="tools-pdf-editor-divider" aria-hidden="true" />
                <div
                  className={`tools-text-formatting ${
                    selectedEditorText ? "has-selection" : "for-next-box"
                  }`}
                  aria-label={
                    selectedEditorText
                      ? "Format selected text"
                      : "Default text formatting"
                  }
                >
                  <select
                    aria-label="Font family"
                    value={toolbarTextStyle.fontFamily}
                    onChange={(event) =>
                      onTextStyleChange({
                        fontFamily: event.currentTarget
                          .value as TextAnnotationStyle["fontFamily"],
                      })
                    }
                  >
                    <option value="sans">Sans</option>
                    <option value="serif">Serif</option>
                    <option value="mono">Mono</option>
                  </select>
                  <div className="tools-font-size-stepper">
                    <button
                      type="button"
                      aria-label="Decrease font size"
                      onClick={() =>
                        onTextStyleChange({
                          fontSize: Math.max(8, toolbarTextStyle.fontSize - 1),
                        })
                      }
                    >
                      −
                    </button>
                    <input
                      type="number"
                      min={8}
                      max={72}
                      aria-label="Font size"
                      value={Math.max(
                        8,
                        Math.min(72, toolbarTextStyle.fontSize)
                      )}
                      onChange={(event) => {
                        const next = Number(event.currentTarget.value);
                        if (Number.isFinite(next) && next > 0) {
                          onTextStyleChange({
                            fontSize: Math.max(8, Math.min(72, next)),
                          });
                        }
                      }}
                    />
                    <button
                      type="button"
                      aria-label="Increase font size"
                      onClick={() =>
                        onTextStyleChange({
                          fontSize: Math.min(72, toolbarTextStyle.fontSize + 1),
                        })
                      }
                    >
                      +
                    </button>
                  </div>
                  <button
                    type="button"
                    className={`format-bold ${
                      toolbarTextStyle.bold ? "active" : ""
                    }`}
                    aria-label="Bold"
                    aria-pressed={toolbarTextStyle.bold}
                    onClick={() =>
                      onTextStyleChange({ bold: !toolbarTextStyle.bold })
                    }
                  >
                    B
                  </button>
                  <button
                    type="button"
                    className={`format-italic ${
                      toolbarTextStyle.italic ? "active" : ""
                    }`}
                    aria-label="Italic"
                    aria-pressed={toolbarTextStyle.italic}
                    onClick={() =>
                      onTextStyleChange({ italic: !toolbarTextStyle.italic })
                    }
                  >
                    I
                  </button>
                  <button
                    type="button"
                    className={`format-underline ${
                      toolbarTextStyle.underline ? "active" : ""
                    }`}
                    aria-label="Underline"
                    aria-pressed={!!toolbarTextStyle.underline}
                    onClick={() =>
                      onTextStyleChange({
                        underline: !toolbarTextStyle.underline,
                      })
                    }
                  >
                    U
                  </button>
                  <label className="tools-text-color" title="Text color">
                    <input
                      type="color"
                      aria-label="Text color"
                      value={toolbarTextStyle.color}
                      onChange={(event) =>
                        onTextStyleChange({ color: event.currentTarget.value })
                      }
                    />
                  </label>
                </div>
                <button
                  type="button"
                  className="tools-pdf-editor-delete"
                  title="Delete selected text or image"
                  aria-label="Delete selected annotation"
                  disabled={!selectedEditableAnnotation}
                  onClick={() => {
                    if (selectedEditableAnnotation) {
                      editorProps?.onDeleteAnnotation(
                        selectedEditableAnnotation.id
                      );
                    }
                  }}
                >
                  <Trash2 size={15} />
                </button>
                <span className="tools-pdf-editor-filename" title={openPdfName ?? ""}>
                  {openPdfName}
                </span>
                <button
                  type="button"
                  className="tools-pdf-editor-save"
                  disabled={busyTool !== null}
                  onClick={() => void runEditedPdfSave()}
                >
                  <Save size={15} />
                  {busyTool === "edit-pdf"
                    ? "Exporting..."
                    : `Save / Export${isDirty ? " *" : ""}`}
                </button>
              </div>
              <div className="tools-pdf-editor-viewport">
                <PdfViewer
                  {...editorProps}
                  editMode
                  activeTool={activeTool}
                />
              </div>
              <ToolFeedback feedback={feedback["edit-pdf"]} />
            </>
          )}
        </section>
      )}

      {selectedTool === "organize-pages" && (
        <RearrangeWorkspace
          openPdfBytes={openPdfBytes}
          openPdfName={openPdfName}
          openPdfPageCount={openPdfPageCount}
          onSaveOutput={onSaveOutput}
        />
      )}

      {selectedTool === "merge" && (
        <section className="tools-card">
          <div className="tools-card-title">
            <FilePlus2 size={18} />
            <div>
              <h2>Merge PDFs</h2>
              <p>Combine multiple documents in your chosen order.</p>
            </div>
          </div>
          <label className="tools-file-picker">
            Add PDF files
            <input
              type="file"
              accept="application/pdf,.pdf"
              multiple
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = "";
                setMergeFiles((previous) => [
                  ...previous,
                  ...files.map((file) => ({
                    id: crypto.randomUUID(),
                    file,
                  })),
                ]);
                setFeedback((previous) => {
                  const next = { ...previous };
                  delete next.merge;
                  return next;
                });
              }}
            />
          </label>
          {!mergeFiles.length && (
            <p className="tools-empty-hint">Choose PDFs to combine in order.</p>
          )}
          {mergeFiles.length > 0 && (
            <ol className="tools-file-list">
              {mergeFiles.map((item, index) => (
                <li key={item.id}>
                  <span>{item.file.name}</span>
                  <div className="tools-list-actions">
                    <button
                      type="button"
                      title="Move up"
                      aria-label={`Move ${item.file.name} up`}
                      disabled={index === 0}
                      onClick={() =>
                        setMergeFiles((previous) =>
                          moveItem(previous, index, -1)
                        )
                      }
                    >
                      <ArrowUp size={14} />
                    </button>
                    <button
                      type="button"
                      title="Move down"
                      aria-label={`Move ${item.file.name} down`}
                      disabled={index === mergeFiles.length - 1}
                      onClick={() =>
                        setMergeFiles((previous) =>
                          moveItem(previous, index, 1)
                        )
                      }
                    >
                      <ArrowDown size={14} />
                    </button>
                    <button
                      type="button"
                      title="Remove"
                      aria-label={`Remove ${item.file.name}`}
                      onClick={() =>
                        setMergeFiles((previous) =>
                          previous.filter((file) => file.id !== item.id)
                        )
                      }
                    >
                      <X size={14} />
                    </button>
                  </div>
                </li>
              ))}
            </ol>
          )}
          <button
            type="button"
            className="tools-primary-button"
            disabled={!mergeFiles.length || busyTool !== null}
            onClick={() =>
              void runTool("merge", "merged.pdf", async () =>
                mergePdfs(
                  await Promise.all(
                    mergeFiles.map(async ({ file }) =>
                      new Uint8Array(await file.arrayBuffer())
                    )
                  )
                )
              )
            }
          >
            {busyTool === "merge" ? "Merging..." : "Merge & Save"}
          </button>
          <ToolFeedback feedback={feedback.merge} />
        </section>
      )}

      {selectedTool === "split" && (
        <SplitWorkspace
          source={currentSource("split")}
          openPdfBytes={openPdfBytes}
          onChooseFile={(file) => void readPdfPicker(file, "split")}
          onUseOpenPdf={() =>
            setPdfSources((previous) => {
              const next = { ...previous };
              delete next.split;
              return next;
            })
          }
          onSaveOutput={onSaveOutput}
        />
      )}

      {(selectedTool === "watermark" ||
        (selectedTool === "edit-pdf" && editPdfPanel === "watermark")) && (
        <section className="tools-card pdf-operation-card">
          <div className="pdf-operation-layout">
            <LivePdfPreview
              source={currentSource("watermark")}
              overlay={{
                kind: "watermark",
                text: watermarkText,
                opacity: watermarkOpacity,
                fontSize: watermarkFontSize,
                angle: watermarkAngle,
                color: watermarkColor,
                pages: watermarkScope === "all" ? "all" : watermarkRange,
              }}
            />
            <div className="pdf-operation-controls">
              <div className="tools-card-title">
                <FilePlus2 size={18} />
                <div>
                  <h2>Add Watermark</h2>
                  <p>Place text on selected pages and preview the result.</p>
                </div>
              </div>
              {renderPdfSourcePicker("watermark")}
              <label className="tools-field">
                <span>Watermark text</span>
                <input
                  value={watermarkText}
                  onChange={(event) => setWatermarkText(event.target.value)}
                />
              </label>
              <div className="tools-field-row">
                <label className="tools-field">
                  <span>Opacity: {watermarkOpacity.toFixed(2)}</span>
                  <input
                    type="range"
                    min="0.1"
                    max="0.6"
                    step="0.05"
                    value={watermarkOpacity}
                    onChange={(event) =>
                      setWatermarkOpacity(Number(event.target.value))
                    }
                  />
                </label>
                <label className="tools-field">
                  <span>Font size</span>
                  <input
                    type="number"
                    min="24"
                    max="96"
                    value={watermarkFontSize}
                    onChange={(event) =>
                      setWatermarkFontSize(Number(event.target.value))
                    }
                  />
                </label>
              </div>
              <div className="tools-field-row">
                <label className="tools-field">
                  <span>Angle</span>
                  <select
                    value={watermarkAngle}
                    onChange={(event) =>
                      setWatermarkAngle(Number(event.target.value))
                    }
                  >
                    <option value={-45}>-45°</option>
                    <option value={0}>0°</option>
                    <option value={45}>45°</option>
                  </select>
                </label>
                <label className="tools-field tools-color-field">
                  <span>Color</span>
                  <input
                    type="color"
                    value={watermarkColor}
                    onChange={(event) =>
                      setWatermarkColor(event.target.value)
                    }
                  />
                </label>
              </div>
              <div className="tools-field-row">
                <label className="tools-field">
                  <span>Pages</span>
                  <select
                    value={watermarkScope}
                    onChange={(event) =>
                      setWatermarkScope(event.target.value as "all" | "range")
                    }
                  >
                    <option value="all">All pages</option>
                    <option value="range">Page range</option>
                  </select>
                </label>
                {watermarkScope === "range" && (
                  <label className="tools-field">
                    <span>Page range</span>
                    <input
                      value={watermarkRange}
                      placeholder="1-3, 5"
                      onChange={(event) =>
                        setWatermarkRange(event.target.value)
                      }
                    />
                  </label>
                )}
              </div>
              <button
                type="button"
                className="tools-primary-button"
                disabled={!currentSource("watermark") || busyTool !== null}
                onClick={() => {
                  const source = currentSource("watermark");
                  if (!source) return;
                  void runTool(
                    "watermark",
                    `${source.name.replace(/\.pdf$/i, "")}-watermarked.pdf`,
                    () =>
                      addWatermark(source.bytes, {
                        text: watermarkText,
                        opacity: watermarkOpacity,
                        fontSize: watermarkFontSize,
                        color: watermarkColor,
                        angle: watermarkAngle,
                        pages:
                          watermarkScope === "all" ? "all" : watermarkRange,
                      })
                  );
                }}
              >
                {busyTool === "watermark" ? "Applying..." : "Apply & Save"}
              </button>
              <ToolFeedback feedback={feedback.watermark} />
            </div>
          </div>
        </section>
      )}

      {selectedTool === "images" && (
        <section className="tools-card">
          <div className="tools-card-title">
            <ImagePlus size={18} />
            <div>
              <h2>Images → PDF</h2>
              <p>Create an A4 PDF from PNG, JPEG, or WebP images.</p>
            </div>
          </div>
          <label className="tools-file-picker">
            Add images
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
              multiple
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = "";
                void addImages(files);
              }}
            />
          </label>
          {imageFiles.length > 0 && (
            <ol className="tools-file-list">
              {imageFiles.map((item, index) => (
                <li key={item.id}>
                  <span>{item.name}</span>
                  <div className="tools-list-actions">
                    <button
                      type="button"
                      title="Move up"
                      aria-label={`Move ${item.name} up`}
                      disabled={index === 0}
                      onClick={() =>
                        setImageFiles((previous) =>
                          moveItem(previous, index, -1)
                        )
                      }
                    >
                      <ArrowUp size={14} />
                    </button>
                    <button
                      type="button"
                      title="Move down"
                      aria-label={`Move ${item.name} down`}
                      disabled={index === imageFiles.length - 1}
                      onClick={() =>
                        setImageFiles((previous) =>
                          moveItem(previous, index, 1)
                        )
                      }
                    >
                      <ArrowDown size={14} />
                    </button>
                    <button
                      type="button"
                      title="Remove"
                      aria-label={`Remove ${item.name}`}
                      onClick={() =>
                        setImageFiles((previous) =>
                          previous.filter((image) => image.id !== item.id)
                        )
                      }
                    >
                      <X size={14} />
                    </button>
                  </div>
                </li>
              ))}
            </ol>
          )}
          {!imageFiles.length && (
            <p className="tools-empty-hint">Choose at least one image.</p>
          )}
          <button
            type="button"
            className="tools-primary-button"
            disabled={!imageFiles.length || busyTool !== null}
            onClick={() =>
              void runTool("images", "images.pdf", () =>
                imagesToPdf(
                  imageFiles.map(({ bytes, mimeType }) => ({ bytes, mimeType }))
                )
              )
            }
          >
            {busyTool === "images" ? "Creating..." : "Create PDF"}
          </button>
          <ToolFeedback feedback={feedback.images} />
        </section>
      )}

      {selectedTool === "pdf-images" && (
        <section className="tools-card">
          <div className="tools-card-title">
            <Images size={18} />
            <div>
              <h2>Export PDF pages as images</h2>
              <p>Render each page and download it as a separate image.</p>
            </div>
          </div>
          {renderPdfSourcePicker("pdf-images")}
          <div className="tools-field-row">
            <label className="tools-field">
              <span>Image format</span>
              <select
                value={imageExportFormat}
                onChange={(event) =>
                  setImageExportFormat(event.target.value as "png" | "jpeg")
                }
              >
                <option value="png">PNG</option>
                <option value="jpeg">JPG</option>
              </select>
            </label>
            <label className="tools-field">
              <span>Scale</span>
              <select
                value={imageExportScale}
                onChange={(event) =>
                  setImageExportScale(Number(event.target.value))
                }
              >
                <option value={1}>1×</option>
                <option value={1.5}>1.5×</option>
                <option value={2}>2×</option>
                <option value={3}>3×</option>
              </select>
            </label>
          </div>
          <button
            type="button"
            className="tools-primary-button"
            disabled={!currentSource("pdf-images") || busyTool !== null}
            onClick={() => void runPdfImageExport()}
          >
            {busyTool === "pdf-images" ? "Rendering..." : "Render Pages"}
          </button>
          {pdfImageExports.length > 0 && (
            <ol className="tools-image-download-list">
              {pdfImageExports.map(({ page, dataUrl }) => (
                <li key={page}>
                  <span>Page {page}</span>
                  <a
                    href={dataUrl}
                    download={`${currentSource("pdf-images")?.name.replace(/\.pdf$/i, "") ?? "document"}-page-${page}.${imageExportFormat === "jpeg" ? "jpg" : "png"}`}
                  >
                    Download
                  </a>
                </li>
              ))}
            </ol>
          )}
          <ToolFeedback feedback={feedback["pdf-images"]} />
        </section>
      )}

      {(selectedTool === "page-numbers" ||
        (selectedTool === "edit-pdf" && editPdfPanel === "page-numbers")) && (
        <section className="tools-card pdf-operation-card">
          <div className="pdf-operation-layout">
            <LivePdfPreview
              source={currentSource("page-numbers")}
              overlay={{
                kind: "page-number",
                position: pageNumberPosition,
                startNum: pageNumberStart,
                fontSize: pageNumberFontSize,
                format: pageNumberFormat,
                pages:
                  pageNumberScope === "all" ? "all" : pageNumberRange,
              }}
            />
            <div className="pdf-operation-controls">
              <div className="tools-card-title">
                <ListOrdered size={18} />
                <div>
                  <h2>Add page numbers</h2>
                  <p>Preview number format and position before export.</p>
                </div>
              </div>
              {renderPdfSourcePicker("page-numbers")}
              <div className="tools-field-row">
                <label className="tools-field">
                  <span>Position</span>
                  <select
                    value={pageNumberPosition}
                    onChange={(event) =>
                      setPageNumberPosition(
                        event.target.value as PageNumberPosition
                      )
                    }
                  >
                    <option value="top-left">Top left</option>
                    <option value="top-center">Top center</option>
                    <option value="top-right">Top right</option>
                    <option value="bottom-left">Bottom left</option>
                    <option value="bottom-center">Bottom center</option>
                    <option value="bottom-right">Bottom right</option>
                  </select>
                </label>
                <label className="tools-field">
                  <span>Start number</span>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={pageNumberStart}
                    onChange={(event) =>
                      setPageNumberStart(Number(event.target.value))
                    }
                  />
                </label>
              </div>
              <div className="tools-field-row">
                <label className="tools-field">
                  <span>Font size</span>
                  <input
                    type="number"
                    min="6"
                    max="48"
                    value={pageNumberFontSize}
                    onChange={(event) =>
                      setPageNumberFontSize(Number(event.target.value))
                    }
                  />
                </label>
                <label className="tools-field">
                  <span>Format</span>
                  <select
                    value={pageNumberFormat}
                    onChange={(event) =>
                      setPageNumberFormat(
                        event.target.value as "number" | "page" | "fraction"
                      )
                    }
                  >
                    <option value="number">1</option>
                    <option value="page">Page 1</option>
                    <option value="fraction">1 / total</option>
                  </select>
                </label>
              </div>
              <div className="tools-field-row">
                <label className="tools-field">
                  <span>Pages</span>
                  <select
                    value={pageNumberScope}
                    onChange={(event) =>
                      setPageNumberScope(event.target.value as "all" | "range")
                    }
                  >
                    <option value="all">All pages</option>
                    <option value="range">Page range</option>
                  </select>
                </label>
                {pageNumberScope === "range" && (
                  <label className="tools-field">
                    <span>Page range</span>
                    <input
                      value={pageNumberRange}
                      placeholder="1-3, 5"
                      onChange={(event) =>
                        setPageNumberRange(event.target.value)
                      }
                    />
                  </label>
                )}
              </div>
              <button
                type="button"
                className="tools-primary-button"
                disabled={!currentSource("page-numbers") || busyTool !== null}
                onClick={() => {
                  const source = currentSource("page-numbers");
                  if (!source) return;
                  void runTool(
                    "page-numbers",
                    `${source.name.replace(/\.pdf$/i, "")}-numbered.pdf`,
                    () =>
                      addPageNumbers(
                        source.bytes,
                        pageNumberPosition,
                        pageNumberStart,
                        pageNumberFontSize,
                        pageNumberFormat,
                        pageNumberScope === "all" ? "all" : pageNumberRange
                      )
                  );
                }}
              >
                {busyTool === "page-numbers"
                  ? "Applying..."
                  : "Apply & Save"}
              </button>
              <ToolFeedback feedback={feedback["page-numbers"]} />
            </div>
          </div>
        </section>
      )}

      {selectedTool === "rotate" && (
        <section className="tools-card">
          <div className="tools-card-title">
            <RotateCw size={18} />
            <div>
              <h2>Rotate PDF pages</h2>
              <p>Rotate the whole document or a selected page range.</p>
            </div>
          </div>
          {renderPdfSourcePicker("rotate")}
          <div className="tools-field-row">
            <label className="tools-field">
              <span>Rotation</span>
              <select
                value={rotateDegrees}
                onChange={(event) =>
                  setRotateDegrees(Number(event.target.value) as 90 | 180 | 270)
                }
              >
                <option value={90}>90° clockwise</option>
                <option value={180}>180°</option>
                <option value={270}>270° clockwise</option>
              </select>
            </label>
            <label className="tools-field">
              <span>Pages</span>
              <input
                value={rotateRange}
                placeholder="all or 1-3, 5"
                onChange={(event) => setRotateRange(event.target.value)}
              />
            </label>
          </div>
          <button
            type="button"
            className="tools-primary-button"
            disabled={!currentSource("rotate") || busyTool !== null}
            onClick={() => {
              const source = currentSource("rotate");
              if (!source) return;
              void runTool(
                "rotate",
                `${source.name.replace(/\.pdf$/i, "")}-rotated.pdf`,
                () => rotatePdf(source.bytes, rotateDegrees, rotateRange)
              );
            }}
          >
            {busyTool === "rotate" ? "Rotating..." : "Rotate & Save"}
          </button>
          <ToolFeedback feedback={feedback.rotate} />
        </section>
      )}

      {selectedTool === "remove" && (
        <RemovePagesWorkspace
          source={currentSource("remove")}
          openPdfBytes={openPdfBytes}
          onChooseFile={(file) => void readPdfPicker(file, "remove")}
          onUseOpenPdf={() =>
            setPdfSources((previous) => {
              const next = { ...previous };
              delete next.remove;
              return next;
            })
          }
          onRemove={(pageRange) => {
            const source = currentSource("remove");
            if (!source) return;
            void runTool(
              "remove",
              `${source.name.replace(/\.pdf$/i, "")}-pages-removed.pdf`,
              () => removePages(source.bytes, pageRange)
            );
          }}
          busy={busyTool !== null}
          feedback={feedback.remove}
        />
      )}

      {selectedTool === "metadata" && (
        <section className="tools-card">
          <div className="tools-card-title">
            <FilePenLine size={18} />
            <div>
              <h2>Edit PDF metadata</h2>
              <p>Update the document properties stored inside this PDF.</p>
            </div>
          </div>
          {renderPdfSourcePicker("metadata")}
          <div className="tools-metadata-grid">
            <label className="tools-field">
              <span>Title</span>
              <input
                value={
                  typeof metadataValues?.title === "string"
                    ? metadataValues.title
                    : ""
                }
                onChange={(event) =>
                  updateMetadataField("title", event.currentTarget.value)
                }
              />
            </label>
            <label className="tools-field">
              <span>Author</span>
              <input
                value={
                  typeof metadataValues?.author === "string"
                    ? metadataValues.author
                    : ""
                }
                onChange={(event) =>
                  updateMetadataField("author", event.currentTarget.value)
                }
              />
            </label>
            <label className="tools-field">
              <span>Subject</span>
              <input
                value={
                  typeof metadataValues?.subject === "string"
                    ? metadataValues.subject
                    : ""
                }
                onChange={(event) =>
                  updateMetadataField("subject", event.currentTarget.value)
                }
              />
            </label>
            <label className="tools-field">
              <span>Keywords (comma-separated)</span>
              <input
                value={
                  typeof metadataKeywordsText === "string"
                    ? metadataKeywordsText
                    : ""
                }
                onChange={(event) =>
                  setMetadataKeywordsText(event.currentTarget.value)
                }
              />
            </label>
            <label className="tools-field">
              <span>Creator</span>
              <input
                value={
                  typeof metadataValues?.creator === "string"
                    ? metadataValues.creator
                    : ""
                }
                onChange={(event) =>
                  updateMetadataField("creator", event.currentTarget.value)
                }
              />
            </label>
            <label className="tools-field">
              <span>Producer</span>
              <input
                value={
                  typeof metadataValues?.producer === "string"
                    ? metadataValues.producer
                    : ""
                }
                onChange={(event) =>
                  updateMetadataField("producer", event.currentTarget.value)
                }
              />
            </label>
          </div>
          <button
            type="button"
            className="tools-primary-button"
            disabled={!currentSource("metadata") || busyTool !== null}
            onClick={() => {
              const source = currentSource("metadata");
              if (!source) return;
              void runTool(
                "metadata",
                `${source.name.replace(/\.pdf$/i, "")}-metadata.pdf`,
                async () => {
                  const updatedBytes = await updatePdfMetadata(source.bytes, {
                    ...(metadataValues ?? EMPTY_PDF_METADATA),
                    keywords: metadataKeywordsText
                      .split(",")
                      .map((keyword) => keyword.trim())
                      .filter(Boolean),
                  });
                  return metadataPassword !== null
                    ? protectOrUnlockPdf(
                        updatedBytes,
                        "protect",
                        metadataPassword
                      )
                    : updatedBytes;
                }
              );
            }}
          >
            {busyTool === "metadata"
              ? "Saving..."
              : "Save Metadata & Download"}
          </button>
          <ToolFeedback feedback={feedback.metadata} />
        </section>
      )}

      {selectedTool === "compress" && (
        <section className="tools-card">
          <div className="tools-card-title">
            <Minimize2 size={18} />
            <div>
              <h2>Compress PDF</h2>
              <p>Choose a quality preset to balance size and image detail.</p>
            </div>
          </div>
          {renderPdfSourcePicker("compress")}
          <label className="tools-field tools-compression-slider">
            <span>Compression level: {compressionLevel}%</span>
            <input
              type="range"
              min="0"
              max="100"
              step="5"
              value={compressionLevel}
              onChange={(event) => {
                setCompressionLevel(Number(event.currentTarget.value));
                setCompressionResult(null);
              }}
            />
            <span className="tools-compression-labels">
              <span>Higher Quality (0%)</span>
              <span>Balanced (50%)</span>
              <span>Smaller Size (100%)</span>
            </span>
          </label>
          {compressionSource && (
            <div className="tools-compression-estimate" aria-live="polite">
              <span>
                Original size:{" "}
                {formatFileSize(compressionSource.bytes.byteLength)}
              </span>
              <strong>
                Estimated ~
                {formatFileSize(
                  Math.round(
                    compressionSource.bytes.byteLength *
                      (1 - (compressionLevel / 100) * 0.65)
                  )
                )}
              </strong>
              <small>Estimate only; actual size varies with text and images.</small>
            </div>
          )}
          <button
            type="button"
            className="tools-primary-button"
            disabled={!currentSource("compress") || busyTool !== null}
            onClick={() => void runCompression()}
          >
            {busyTool === "compress" ? "Compressing..." : "Compress & Save"}
          </button>
          {compressionResult && (
            <p className="tools-compression-result" role="status">
              {formatFileSize(compressionResult.originalBytes)} →{" "}
              {formatFileSize(compressionResult.compressedBytes)}
              {" ("}
              {compressionResult.originalBytes > 0
                ? `${Math.abs(
                    ((compressionResult.originalBytes -
                      compressionResult.compressedBytes) /
                      compressionResult.originalBytes) *
                      100
                  ).toFixed(1)}% ${
                    compressionResult.compressedBytes <=
                    compressionResult.originalBytes
                      ? "smaller"
                      : "larger"
                  }`
                : "0.0% smaller"}
              {")"}
            </p>
          )}
          <ToolFeedback feedback={feedback.compress} />
        </section>
      )}

      {selectedTool === "protect" && (
        <section className="tools-card">
          <div className="tools-card-title">
            <LockKeyhole size={18} />
            <div>
              <h2>Protect / Unlock PDF</h2>
              <p>Add password encryption or remove an existing password.</p>
            </div>
          </div>
          <div className="tools-mode-toggle" aria-label="Password mode">
            <button
              type="button"
              className={`tools-secondary-button ${
                protectionMode === "protect" ? "active" : ""
              }`}
              aria-pressed={protectionMode === "protect"}
              onClick={() => setProtectionMode("protect")}
            >
              Protect (Add Password)
            </button>
            <button
              type="button"
              className={`tools-secondary-button ${
                protectionMode === "unlock" ? "active" : ""
              }`}
              aria-pressed={protectionMode === "unlock"}
              onClick={() => setProtectionMode("unlock")}
            >
              Unlock (Remove Password)
            </button>
          </div>
          {renderPdfSourcePicker("protect")}
          <div className="tools-password-row">
            <label className="tools-field">
              <span>
                {protectionMode === "protect" ? "New password" : "PDF password"}
              </span>
              <input
                type={showPassword ? "text" : "password"}
                autoComplete={
                  protectionMode === "protect" ? "new-password" : "current-password"
                }
                value={password}
                onChange={(event) => setPassword(event.currentTarget.value)}
              />
            </label>
            <button
              type="button"
              className="tools-password-visibility"
              aria-label={showPassword ? "Hide password" : "Show password"}
              aria-pressed={showPassword}
              onClick={() => setShowPassword((visible) => !visible)}
            >
              {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
          <button
            type="button"
            className="tools-primary-button"
            disabled={!currentSource("protect") || !password || busyTool !== null}
            onClick={() => {
              const source = currentSource("protect");
              if (!source) return;
              const action = protectionMode === "protect" ? "protected" : "unlocked";
              void runTool(
                "protect",
                `${source.name.replace(/\.pdf$/i, "")}-${action}.pdf`,
                () =>
                  protectOrUnlockPdf(
                    source.bytes,
                    protectionMode,
                    password
                  )
              );
            }}
          >
            {busyTool === "protect"
              ? protectionMode === "protect"
                ? "Protecting..."
                : "Unlocking..."
              : protectionMode === "protect"
                ? "Protect & Save"
                : "Unlock & Save"}
          </button>
          <ToolFeedback feedback={feedback.protect} />
        </section>
      )}

      {selectedTool === "office" && (
        <section className="tools-card">
          <div className="tools-card-title">
            <FileType2 size={18} />
            <div>
              <h2>Office → PDF</h2>
              <p>Convert a Word, PowerPoint, or Excel document locally.</p>
            </div>
          </div>
          <label className="tools-file-picker">
            {officeFile ? "Choose another document" : "Choose Office document"}
            <input
              type="file"
              accept=".doc,.docx,.ppt,.pptx,.xls,.xlsx,.odt,.ods,.odp,.rtf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.oasis.opendocument.text,application/vnd.oasis.opendocument.spreadsheet,application/vnd.oasis.opendocument.presentation,application/rtf,text/rtf"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (!file) return;
                void file
                  .arrayBuffer()
                  .then((buffer) => {
                    setOfficeFile({
                      name: file.name,
                      bytes: new Uint8Array(buffer),
                      size: file.size,
                    });
                    setFeedback((previous) => {
                      const next = { ...previous };
                      delete next.office;
                      return next;
                    });
                  })
                  .catch((error: unknown) => reportError("office", error));
              }}
            />
          </label>
          {officeFile && (
            <p className="tools-source-name">
              {officeFile.name} · {formatFileSize(officeFile.size)}
            </p>
          )}
          <button
            type="button"
            className="tools-primary-button"
            disabled={!officeFile || busyTool !== null}
            onClick={() => {
              if (!officeFile) return;
              void runTool(
                "office",
                `${officeFile.name.replace(/\.[^.]+$/, "")}.pdf`,
                () => convertOfficeToPdf(officeFile.bytes, officeFile.name)
              );
            }}
          >
            {busyTool === "office" ? (
              <>
                <LoaderCircle className="tools-loading-spinner" size={16} />
                Converting...
              </>
            ) : (
              "Convert & Save PDF"
            )}
          </button>
          <ToolFeedback feedback={feedback.office} />
        </section>
      )}

              </div>
            </div>
          ) : (
            <section className="tools-soon-workspace">
              <span className="tools-soon-badge">Coming soon</span>
              <p>
                This tool is not available yet. The PDF Studio tools are being
                built to run locally without adding a heavy service dependency.
              </p>
            </section>
          )}
        </>
      )}
      <div
        className="page-studio-host"
        style={{ display: selectedTool === "page-studio" ? "block" : "none" }}
        aria-hidden={selectedTool !== "page-studio"}
      >
        <PageStudio
          openPdfBytes={openPdfBytes}
          openPdfName={openPdfName}
          pdfPassword={
            pdfBytesDecrypted ? null : pdfPassword
          }
          onSaveOutput={onSaveOutput}
          editorProps={editorProps}
          textStyleDefaults={textStyleDefaults}
          onTextStyleChange={onTextStyleChange}
        />
      </div>
      {passwordPrompt && (
        <PasswordPrompt
          filename={passwordPrompt.filename}
          incorrect={passwordPrompt.incorrect}
          onSubmit={passwordPrompt.onSubmit}
          onCancel={passwordPrompt.onCancel}
        />
      )}
    </main>
  );
}
