import type { EditTool } from "./components/EditToolbar";
import { save } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import type {
  Annotation,
  ImageAnnotation,
  TextAnnotationStyle,
} from "./types/annotations";
import { exportEditedPdf } from "./utils/pdfSave";
import {
  lazy,
  Suspense,
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useRef,
} from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { readFile } from "@tauri-apps/plugin-fs";
import * as pdfjsLib from "pdfjs-dist";
import {
  Search,
  Sparkles,
  FolderOpen,
  Minus,
  Plus,
  BookOpen,
  Wrench,
  Minimize2,
  Maximize2,
  X,
} from "lucide-react";
import { PdfPageOnePreview, PdfViewer } from "./components/PdfViewer";
import { PasswordPrompt } from "./components/PasswordPrompt";
import { FindBar } from "./components/FindBar";
import type { TextAnnotationChanges } from "./components/TextAnnotationLayer";
import type { ImageAnnotationChanges } from "./components/ImageAnnotationLayer";
import { ToolbarMenu } from "./components/ToolbarMenu";
import { protectOrUnlockPdf } from "./utils/pdfTools";
import type { ChatMessage, RagConfig } from "./components/AskPdfSidebar";
import {
  askPdfWithLlm,
  buildPdfContext,
  extractCitations,
  extractPdfPages,
  ocrScannedPages,
  PDF_NOT_FOUND_RESPONSE,
  type PdfExtractionResult,
} from "./utils/pdfRag";
import "./App.css";

const ToolsHub = lazy(() =>
  import("./components/ToolsHub").then(({ ToolsHub }) => ({ default: ToolsHub }))
);
const AskPdfSidebar = lazy(() =>
  import("./components/AskPdfSidebar").then(({ AskPdfSidebar }) => ({
    default: AskPdfSidebar,
  }))
);

interface FindMatch {
  page: number;
  matchIndexOnPage: number;
}

const ASK_PDF_SIDEBAR_MIN_WIDTH = 280;
const ASK_PDF_SIDEBAR_DEFAULT_WIDTH = 360;

function getAskPdfSidebarMaxWidth(): number {
  return Math.max(
    ASK_PDF_SIDEBAR_MIN_WIDTH,
    Math.min(680, window.innerWidth * 0.55)
  );
}

function getInitialAskPdfSidebarWidth(): number {
  const saved = Number(localStorage.getItem("askPdfSidebarWidth"));
  if (!Number.isFinite(saved) || saved < ASK_PDF_SIDEBAR_MIN_WIDTH) {
    return ASK_PDF_SIDEBAR_DEFAULT_WIDTH;
  }
  return Math.min(saved, getAskPdfSidebarMaxWidth());
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findTextMatches(
  extraction: PdfExtractionResult,
  query: string,
  caseSensitive: boolean
): FindMatch[] {
  const trimmedQuery = query.trim();
  if (!trimmedQuery) return [];

  const pattern = new RegExp(
    trimmedQuery.split(/\s+/).map(escapeRegExp).join("\\s+"),
    caseSensitive ? "g" : "gi"
  );
  const matches: FindMatch[] = [];

  for (const page of extraction.pages) {
    const pageMatches = page.text.match(pattern) ?? [];
    for (let matchIndexOnPage = 0; matchIndexOnPage < pageMatches.length; matchIndexOnPage += 1) {
      matches.push({ page: page.page, matchIndexOnPage });
    }
  }

  return matches;
}

export default function App() {
  const [rawBytes, setRawBytes] = useState<Uint8Array | null>(null);
  const [pdfPassword, setPdfPassword] = useState<string | null>(null);
  const [pdfBytesDecrypted, setPdfBytesDecrypted] = useState(false);
  const [passwordPrompt, setPasswordPrompt] = useState<{
    requestId: number;
    filename: string;
    incorrect: boolean;
    onSubmit: (password: string) => void;
    onCancel: () => void;
  } | null>(null);
  const [loadingDocument, setLoadingDocument] = useState(false);
  const [showLoadingIndicator, setShowLoadingIndicator] = useState(false);
  const [pdfOpenError, setPdfOpenError] = useState<string | null>(null);
  const [pdfUnlockWarning, setPdfUnlockWarning] = useState<string | null>(null);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [rotations, setRotations] = useState<Record<number, number>>({});
  const [deletedPages, setDeletedPages] = useState<Set<number>>(new Set());
  
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [startupPagePreview, setStartupPagePreview] =
    useState<ArrayBuffer | null>(null);
  const [firstPageRenderedDoc, setFirstPageRenderedDoc] =
    useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [fileName, setFileName] = useState<string>("PDF Studio");
  const [pdfPath, setPdfPath] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [numPages, setNumPages] = useState<number>(0);
  const [pageInput, setPageInput] = useState<string>("1");
  const [scale, setScale] = useState<number>(1.0);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findCaseSensitive, setFindCaseSensitive] = useState(false);
  const [findMatches, setFindMatches] = useState<FindMatch[]>([]);
  const [activeFindMatchIndex, setActiveFindMatchIndex] = useState(-1);
  const [findError, setFindError] = useState<string | null>(null);
  const [continuous, setContinuous] = useState(
    () => localStorage.getItem("pdf_studio_continuous") !== "false"
  );
  const [dual, setDual] = useState(
    () => localStorage.getItem("pdf_studio_dual") === "true"
  );
  const [oddPagesLeft, setOddPagesLeft] = useState(
    () => localStorage.getItem("pdf_studio_odd_pages_left") === "true"
  );
  const [nightMode, setNightMode] = useState(
    () => localStorage.getItem("pdf_studio_night_mode") === "true"
  );
  const [theme, setTheme] = useState<"light" | "dark">(
    () => (localStorage.getItem("pdf_studio_theme") === "light" ? "light" : "dark")
  );
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [mode, setMode] = useState<"read" | "tools">("read");
  const [toolsHubRequested, setToolsHubRequested] = useState(false);
  const [showMinMaxButtons, setShowMinMaxButtons] = useState(() => {
    const stored = localStorage.getItem("pdf_studio_show_min_max_buttons");
    return stored === null
      ? !navigator.userAgent.includes("Linux")
      : stored === "true";
  });
  const [askPdfSidebarWidth, setAskPdfSidebarWidth] = useState(
    getInitialAskPdfSidebarWidth
  );
  const [isResizingAskPdfSidebar, setIsResizingAskPdfSidebar] = useState(false);

  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const toolsEditorPageRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const askPdfResizeRef = useRef<{
    pointerId: number;
    startClientX: number;
    startWidth: number;
    currentWidth: number;
  } | null>(null);
  const mainWindowShownRef = useRef(false);
  const startupPdfLaunchRef = useRef(false);
  const startupPreviewPendingRef = useRef(false);
  const startupFileRequestedRef = useRef(false);
  const ragRequestIdRef = useRef(0);
  const pdfLoadIdRef = useRef(0);
  const pdfOpenRequestIdRef = useRef(0);
  const pendingPdfTaskRef =
    useRef<pdfjsLib.PDFDocumentLoadingTask | null>(null);
  const pdfDocumentCacheRef = useRef(
    new Map<
      string,
      {
        pdfDoc: pdfjsLib.PDFDocumentProxy;
        loadingTask: pdfjsLib.PDFDocumentLoadingTask;
        bytes: Uint8Array;
        password: string | null;
        bytesDecrypted: boolean;
        fileName: string;
      }
    >()
  );
  const firstPageRenderedRef = useRef(false);
  const firstPageRenderedDocRef =
    useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const firstPageRenderWaitersRef = useRef(new Set<() => void>());
  const ragExtractionRef = useRef<{
    pdfDoc: pdfjsLib.PDFDocumentProxy;
    promise: Promise<PdfExtractionResult>;
    result: PdfExtractionResult | null;
  } | null>(null);
  const viewerScrollRef = useRef<HTMLDivElement | null>(null);
  const showMainWindow = useCallback(async () => {
    if (mainWindowShownRef.current || !isTauri()) return;
    mainWindowShownRef.current = true;
    try {
      await getCurrentWindow().show();
    } catch (error) {
      mainWindowShownRef.current = false;
      console.error("Failed to show main window:", error);
    }
  }, []);
  const scaleRef = useRef(scale);
  const zoomAnchorRef = useRef<{
    pageNumber: number;
    xRatio: number;
    yRatio: number;
    clientX: number;
    clientY: number;
  } | null>(null);

  const handleAskPdfResizeStart = (
    event: React.PointerEvent<HTMLDivElement>
  ) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    askPdfResizeRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startWidth: askPdfSidebarWidth,
      currentWidth: askPdfSidebarWidth,
    };

    setIsResizingAskPdfSidebar(true);
  };

  const handleAskPdfResizeMove = (
    event: React.PointerEvent<HTMLDivElement>
  ) => {
    const drag = askPdfResizeRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const width = Math.max(
      ASK_PDF_SIDEBAR_MIN_WIDTH,
      Math.min(
        getAskPdfSidebarMaxWidth(),
        drag.startWidth + drag.startClientX - event.clientX
      )
    );
    drag.currentWidth = width;
    setAskPdfSidebarWidth(width);
  };

  const handleAskPdfResizeEnd = (
    event: React.PointerEvent<HTMLDivElement>
  ) => {
    const drag = askPdfResizeRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    askPdfResizeRef.current = null;
    setIsResizingAskPdfSidebar(false);
    localStorage.setItem("askPdfSidebarWidth", String(drag.currentWidth));
  };

  useEffect(() => {
    localStorage.setItem(
      "pdf_studio_show_min_max_buttons",
      String(showMinMaxButtons)
    );
  }, [showMinMaxButtons]);

  const [activeTool, setActiveTool] = useState<EditTool>("select");
  const imageInputRef = useRef<HTMLInputElement>(null);
  const editColor = "#f6d32d";
  const [textStyleDefaults, setTextStyleDefaults] =
    useState<TextAnnotationStyle>({
      fontFamily: "sans",
      fontSize: 14,
      bold: false,
      italic: false,
      underline: false,
      color: "#1c1c1c",
    });
  const [selectedAnnotationId, setSelectedAnnotationId] = useState<
    string | null
  >(null);
  const [isDirty, setIsDirty] = useState(false);
  const [showRag, setShowRag] = useState(false);
  const [ragMessages, setRagMessages] = useState<ChatMessage[]>([]);
  const [ragLoading, setRagLoading] = useState(false);
  const [scannedPages, setScannedPages] = useState<number[]>([]);
  const [ocrProgress, setOcrProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [ocrError, setOcrError] = useState<string | null>(null);

  const scrollToPage = useCallback((page: number) => {
    const el = pageRefs.current.get(page);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    setCurrentPage(page);
    setPageInput(String(page));
  }, []);

  const handlePageVisible = useCallback((page: number) => {
    setCurrentPage(page);
    setPageInput(String(page));
  }, []);

  const closeFind = useCallback(() => {
    setFindOpen(false);
    setFindQuery("");
    setFindCaseSensitive(false);
    setFindMatches([]);
    setActiveFindMatchIndex(-1);
    setFindError(null);
  }, []);

  const toggleFind = useCallback(() => {
    if (findOpen) {
      closeFind();
    } else {
      setFindOpen(true);
      setFindError(null);
    }
  }, [closeFind, findOpen]);

  const handleFindSearch = useCallback(
    (query: string, caseSensitive: boolean) => {
      setFindQuery(query);
      setFindCaseSensitive(caseSensitive);
      setFindError(null);
    },
    []
  );

  const moveFindMatch = useCallback(
    (direction: -1 | 1) => {
      if (findMatches.length === 0) return;
      const nextIndex =
        activeFindMatchIndex < 0
          ? direction > 0
            ? 0
            : findMatches.length - 1
          : (activeFindMatchIndex + direction + findMatches.length) %
            findMatches.length;
      setActiveFindMatchIndex(nextIndex);
      scrollToPage(findMatches[nextIndex].page);
    },
    [activeFindMatchIndex, findMatches, scrollToPage]
  );

  const loadPdfFromPath = useCallback(async (
    selected: string,
    startupBytes?: Uint8Array
  ) => {
    const requestId = ++pdfOpenRequestIdRef.current;
    const name = selected.split(/[\\/]/).pop() || "Document.pdf";
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    let cancelled = false;
    let acceptedPassword: string | null = null;
    setLoadingDocument(true);
    setShowLoadingIndicator(false);
    setPdfOpenError(null);
    setPdfUnlockWarning(null);
    setPasswordPrompt(null);

    const previousTask = pendingPdfTaskRef.current;
    if (previousTask) void previousTask.destroy().catch(() => undefined);
    pendingPdfTaskRef.current = null;

    const showDocument = (
      doc: pdfjsLib.PDFDocumentProxy,
      workingBytes: Uint8Array,
      acceptedPassword: string | null,
      bytesDecrypted: boolean,
      documentName: string
    ) => {
      ragRequestIdRef.current += 1;
      pdfLoadIdRef.current += 1;
      ragExtractionRef.current = null;
      pageRefs.current.clear();
      firstPageRenderedRef.current =
        firstPageRenderedDocRef.current === doc;
      setFirstPageRenderedDoc(firstPageRenderedRef.current ? doc : null);
      firstPageRenderWaitersRef.current.forEach((resolve) => resolve());
      firstPageRenderWaitersRef.current.clear();
      setRawBytes(workingBytes);
      setPdfPassword(acceptedPassword);
      setPdfBytesDecrypted(bytesDecrypted);
      setAnnotations([]);
      setRotations({});
      setDeletedPages(new Set());
      setSelectedAnnotationId(null);
      setIsDirty(false);
      setRagMessages([]);
      setRagLoading(false);
      setScannedPages([]);
      setOcrProgress(null);
      setOcrError(null);
      setPdfDoc(doc);
      setFileName(documentName);
      setPdfPath(selected);
      setNumPages(doc.numPages);
      setCurrentPage(1);
      setPageInput("1");
    };

    try {
      const cached = pdfDocumentCacheRef.current.get(selected);
      if (cached) {
        pdfDocumentCacheRef.current.delete(selected);
        pdfDocumentCacheRef.current.set(selected, cached);
        showDocument(
          cached.pdfDoc,
          cached.bytes,
          cached.password,
          cached.bytesDecrypted,
          cached.fileName
        );
        return;
      }

      const bytes = startupBytes ?? await readFile(selected);
      if (requestId !== pdfOpenRequestIdRef.current) return;
      const storedBytes = bytes.slice();
      loadingTask = pdfjsLib.getDocument({ data: bytes.slice() });
      pendingPdfTaskRef.current = loadingTask;
      loadingTask.onPassword = (
        updatePassword: (password: string) => void,
        reason: number
      ) => {
        if (requestId !== pdfOpenRequestIdRef.current) return;
        setPasswordPrompt({
          requestId,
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
            if (pendingPdfTaskRef.current === loadingTask) {
              pendingPdfTaskRef.current = null;
              void loadingTask?.destroy().catch(() => undefined);
            }
            if (requestId === pdfOpenRequestIdRef.current) {
              setLoadingDocument(false);
            }
          },
        });
      };

      const doc = await loadingTask.promise;
      if (cancelled || requestId !== pdfOpenRequestIdRef.current) return;

      let workingBytes: Uint8Array = storedBytes;
      let bytesDecrypted = acceptedPassword === null;
      if (acceptedPassword !== null) {
        try {
          workingBytes = await protectOrUnlockPdf(
            storedBytes,
            "unlock",
            acceptedPassword
          );
          bytesDecrypted = true;
        } catch (cause) {
          bytesDecrypted = false;
          const detail =
            cause instanceof Error ? cause.message : "Unknown decryption error.";
          setPdfUnlockWarning(
            `Opened for reading, but could not decrypt this PDF for editing: ${detail}`
          );
          console.warn("Could not decrypt the opened PDF with qpdf:", cause);
        }
      }
      if (cancelled || requestId !== pdfOpenRequestIdRef.current) return;

      showDocument(doc, workingBytes, acceptedPassword, bytesDecrypted, name);
      pdfDocumentCacheRef.current.set(selected, {
        pdfDoc: doc,
        loadingTask,
        bytes: workingBytes,
        password: acceptedPassword,
        bytesDecrypted,
        fileName: name,
      });
      while (pdfDocumentCacheRef.current.size > 3) {
        const oldestEntry = pdfDocumentCacheRef.current.entries().next().value;
        if (!oldestEntry) break;
        const [oldestPath, oldest] = oldestEntry;
        pdfDocumentCacheRef.current.delete(oldestPath);
        void oldest.loadingTask.destroy().catch(() => undefined);
      }
    } catch (cause) {
      if (!cancelled && requestId === pdfOpenRequestIdRef.current) {
        setPdfOpenError(
          cause instanceof Error ? cause.message : "Could not open this PDF."
        );
      }
    } finally {
      if (requestId === pdfOpenRequestIdRef.current) {
        if (pendingPdfTaskRef.current === loadingTask) {
          pendingPdfTaskRef.current = null;
        }
        setLoadingDocument(false);
        setPasswordPrompt((current) =>
          current?.requestId === requestId ? null : current
        );
      }
    }
  }, []);

  const handleFirstPageRendered = useCallback((renderedDoc: pdfjsLib.PDFDocumentProxy) => {
    firstPageRenderedRef.current = true;
    firstPageRenderedDocRef.current = renderedDoc;
    setFirstPageRenderedDoc(renderedDoc);
    firstPageRenderWaitersRef.current.forEach((resolve) => resolve());
    firstPageRenderWaitersRef.current.clear();
    if (startupPdfLaunchRef.current) {
      startupPreviewPendingRef.current = false;
      void showMainWindow();
    }
  }, [showMainWindow]);

  const handleRunOcr = async () => {
    if (!pdfDoc || scannedPages.length === 0 || ocrProgress !== null) return;

    const doc = pdfDoc;
    const loadId = pdfLoadIdRef.current;
    setOcrError(null);
    setOcrProgress({ done: 0, total: scannedPages.length });

    try {
      let cache = ragExtractionRef.current;
      let extraction =
        cache?.pdfDoc === doc
          ? cache.result ?? (await cache.promise)
          : await extractPdfPages(doc);
      if (loadId !== pdfLoadIdRef.current) return;

      if (!cache || cache.pdfDoc !== doc) {
        cache = {
          pdfDoc: doc,
          promise: Promise.resolve(extraction),
          result: extraction,
        };
        ragExtractionRef.current = cache;
      } else {
        cache.result = extraction;
      }

      const pagesToOcr = extraction.scannedPages;
      if (pagesToOcr.length === 0) {
        setScannedPages([]);
        setOcrProgress(null);
        return;
      }
      setOcrProgress({ done: 0, total: pagesToOcr.length });

      const ocrPages = await ocrScannedPages(
        doc,
        pagesToOcr,
        (done, total) => setOcrProgress({ done, total })
      );
      if (loadId !== pdfLoadIdRef.current) return;

      const ocrByPage = new Map(ocrPages.map(({ page, text }) => [page, text]));
      extraction = {
        pages: extraction.pages.map((page) =>
          ocrByPage.has(page.page)
            ? { ...page, text: ocrByPage.get(page.page) ?? "" }
            : page
        ),
        scannedPages: extraction.scannedPages.filter(
          (page) => !ocrByPage.has(page)
        ),
      };
      cache.result = extraction;
      setScannedPages(extraction.scannedPages);
    } catch (error) {
      if (loadId === pdfLoadIdRef.current) {
        setOcrError(
          error instanceof Error ? error.message : "An unexpected OCR error occurred."
        );
      }
    } finally {
      if (loadId === pdfLoadIdRef.current) setOcrProgress(null);
    }
  };

  const handleAskPdf = async (question: string, config: RagConfig) => {
    const requestId = ++ragRequestIdRef.current;
    const history = ragMessages;
    setRagMessages((previous) => [
      ...previous,
      { id: crypto.randomUUID(), role: "user", content: question },
    ]);
    setRagLoading(true);

    try {
      if (!pdfDoc) throw new Error("Open a PDF before asking a question.");
      if (!firstPageRenderedRef.current) {
        await new Promise<void>((resolve) => {
          firstPageRenderWaitersRef.current.add(resolve);
        });
      }
      if (requestId !== ragRequestIdRef.current) return;

      let extractionCache = ragExtractionRef.current;
      if (!extractionCache || extractionCache.pdfDoc !== pdfDoc) {
        extractionCache = {
          pdfDoc,
          promise: extractPdfPages(pdfDoc),
          result: null,
        };
        ragExtractionRef.current = extractionCache;
      }

      let extraction = extractionCache.result;
      if (!extraction) {
        try {
          extraction = await extractionCache.promise;
          if (ragExtractionRef.current === extractionCache) {
            extractionCache.result = extraction;
            setScannedPages(extraction.scannedPages);
          }
        } catch (error) {
          if (ragExtractionRef.current === extractionCache) {
            ragExtractionRef.current = null;
          }
          throw error;
        }
      }

      if (requestId !== ragRequestIdRef.current) return;
      const pdfContext = buildPdfContext(question, extraction, history);
      if (!pdfContext.isRelevant) {
        setRagMessages((previous) => [
          ...previous,
          {
            id: crypto.randomUUID(),
            role: "assistant",
            content: PDF_NOT_FOUND_RESPONSE,
          },
        ]);
        return;
      }

      const answer = await askPdfWithLlm(
        question,
        pdfContext.contextText,
        config,
        history
      );
      if (requestId !== ragRequestIdRef.current) return;

      setRagMessages((previous) => [
        ...previous,
        {
          id: crypto.randomUUID(),
          role: "assistant",
          content: answer,
          citations: extractCitations(
            answer,
            pdfDoc.numPages,
            pdfContext.pageNumbers
          ),
        },
      ]);
    } catch (error) {
      if (requestId === ragRequestIdRef.current) {
        setRagMessages((previous) => [
          ...previous,
          {
            id: crypto.randomUUID(),
            role: "assistant",
            content:
              error instanceof Error
                ? error.message
                : "An unexpected error occurred while answering your question.",
          },
        ]);
      }
    } finally {
      if (requestId === ragRequestIdRef.current) {
        setRagLoading(false);
      }
    }
  };

  const handleOpenPdf = useCallback(async () => {
    const selected = await open({
      multiple: false,
      filters: [{ name: "PDF Documents", extensions: ["pdf"] }],
    });
    if (!selected || typeof selected !== "string") return;
    startupPreviewPendingRef.current = false;
    setStartupPagePreview(null);
    await loadPdfFromPath(selected);
  }, [loadPdfFromPath]);

  useEffect(() => {
    const fallbackTimer = window.setTimeout(() => {
      void showMainWindow();
    }, 450);
    return () => window.clearTimeout(fallbackTimer);
  }, [showMainWindow]);

  useEffect(() => {
    if (startupFileRequestedRef.current) return;
    startupFileRequestedRef.current = true;

    void invoke<string | null>("get_startup_file")
      .then(async (filePath) => {
        if (!filePath) {
          void showMainWindow();
          return;
        }
        startupPdfLaunchRef.current = true;
        startupPreviewPendingRef.current = true;
        void invoke<ArrayBuffer>("render_startup_pdf_page_one_preview")
          .then((preview) => {
            if (!startupPreviewPendingRef.current) return;
            if (preview.byteLength === 0) {
              startupPreviewPendingRef.current = false;
              return;
            }
            setStartupPagePreview(preview);
          })
          .catch((error: unknown) => {
            startupPreviewPendingRef.current = false;
            console.warn(
              "Native PDF preview unavailable; using PDF.js rendering:",
              error
            );
          });
        const bytes = await invoke<ArrayBuffer>("read_startup_pdf_bytes");
        await loadPdfFromPath(filePath, new Uint8Array(bytes));
      })
      .catch((error) => console.error("Failed to open startup PDF:", error));
  }, [loadPdfFromPath, showMainWindow]);

  const handleAddAnnotation = (annot: Annotation) => {
    setAnnotations((prev) => [...prev, annot]);
    setIsDirty(true);
  };

  const handleDeleteAnnotation = (id: string) => {
    if (selectedAnnotationId === id) setSelectedAnnotationId(null);
    setAnnotations((prev) => prev.filter((annotation) => annotation.id !== id));
    setIsDirty(true);
  };

  const handleUpdateTextAnnotation = (
    id: string,
    changes: TextAnnotationChanges
  ) => {
    setAnnotations((previous) =>
      previous.map((annotation) =>
        annotation.type === "text" && annotation.id === id
          ? { ...annotation, ...changes }
          : annotation
      )
    );
    setIsDirty(true);
  };

  const handleTextStyleChange = (
    changes: Partial<TextAnnotationStyle>
  ) => {
    setTextStyleDefaults((previous) => ({ ...previous, ...changes }));
    const selectedText = annotations.find(
      (annotation) =>
        annotation.type === "text" && annotation.id === selectedAnnotationId
    );
    if (selectedText) {
      handleUpdateTextAnnotation(selectedText.id, changes);
    }
  };

  const handleUpdateImageAnnotation = (
    id: string,
    changes: ImageAnnotationChanges
  ) => {
    setAnnotations((previous) =>
      previous.map((annotation) =>
        annotation.type === "image" && annotation.id === id
          ? { ...annotation, ...changes }
          : annotation
      )
    );
    setIsDirty(true);
  };

  const handleDuplicateImageAnnotation = (annotation: ImageAnnotation) => {
    const duplicate: ImageAnnotation = {
      ...annotation,
      id: crypto.randomUUID(),
      x: Math.min(annotation.x + 0.02, 1 - annotation.width),
      y: Math.min(annotation.y + 0.02, 1 - annotation.height),
    };
    handleAddAnnotation(duplicate);
    setSelectedAnnotationId(duplicate.id);
  };

  const handleChangeImageOrder = (id: string, toFront: boolean) => {
    setAnnotations((previous) => {
      const index = previous.findIndex(
        (annotation) => annotation.type === "image" && annotation.id === id
      );
      if (index < 0) return previous;
      const next = [...previous];
      const [image] = next.splice(index, 1);
      if (toFront) next.push(image);
      else next.unshift(image);
      return next;
    });
    setIsDirty(true);
  };

  const handleImageFileChange = async (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file || !pdfDoc) return;

    try {
      const extension = file.name.split(".").pop()?.toLowerCase();
      const sourceType =
        file.type ||
        (extension === "jpg" || extension === "jpeg"
          ? "image/jpeg"
          : extension === "png"
            ? "image/png"
            : extension === "webp"
              ? "image/webp"
              : "");
      if (!["image/png", "image/jpeg", "image/webp"].includes(sourceType)) {
        throw new Error("Choose a PNG, JPEG, or WebP image.");
      }

      const bitmap = await createImageBitmap(file);
      let mimeType: ImageAnnotation["mimeType"] =
        sourceType === "image/jpeg" ? "image/jpeg" : "image/png";
      let dataUrl: string;
      const aspectRatio = bitmap.width / bitmap.height;
      try {
        if (sourceType === "image/webp") {
          const canvas = document.createElement("canvas");
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          const context = canvas.getContext("2d");
          if (!context) throw new Error("Could not prepare the selected image.");
          context.drawImage(bitmap, 0, 0);
          dataUrl = canvas.toDataURL("image/png");
          mimeType = "image/png";
        } else {
          dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () =>
              typeof reader.result === "string"
                ? resolve(reader.result)
                : reject(new Error("Could not read the selected image."));
            reader.onerror = () =>
              reject(
                reader.error ?? new Error("Could not read the selected image.")
              );
            reader.readAsDataURL(file);
          });
        }
      } finally {
        bitmap.close();
      }

      const page = await pdfDoc.getPage(currentPage);
      const viewport = page.getViewport({
        scale: 1,
        rotation: (page.rotate + (rotations[currentPage] || 0)) % 360,
      });
      let width = 0.25;
      let height = (width * viewport.width) / viewport.height / aspectRatio;
      if (height > 0.8) {
        const fit = 0.8 / height;
        width *= fit;
        height *= fit;
      }
      const annotation: ImageAnnotation = {
        id: crypto.randomUUID(),
        type: "image",
        page: currentPage,
        x: (1 - width) / 2,
        y: (1 - height) / 2,
        width,
        height,
        dataUrl,
        mimeType,
        opacity: 1,
      };
      handleAddAnnotation(annotation);
      setSelectedAnnotationId(annotation.id);
    } catch (error) {
      console.error("Failed to add image annotation:", error);
    }
  };

  const handleRotatePage = () => {
    setRotations((prev) => ({
      ...prev,
      [currentPage]: ((prev[currentPage] || 0) + 90) % 360,
    }));
    setIsDirty(true);
  };

  const handleSavePdf = async () => {
    if (!rawBytes) return false;
    const editableBytes =
      pdfPassword !== null && !pdfBytesDecrypted
        ? await protectOrUnlockPdf(rawBytes, "unlock", pdfPassword)
        : rawBytes;
    const editedBytes = await exportEditedPdf(
      editableBytes,
      annotations,
      rotations,
      deletedPages
    );
    const saved = await handleSaveToolOutput(
      editedBytes,
      fileName.replace(/\.pdf$/i, "-edited.pdf")
    );
    if (saved) setIsDirty(false);
    return saved;
  };

  const handleSaveAs = async () => {
    if (!rawBytes) return;
    const suggestedName = fileName.replace(/\.pdf$/i, "") + "-copy.pdf";

    if (isTauri()) {
      const targetPath = await save({
        defaultPath: suggestedName,
        filters: [{ name: "PDF Documents", extensions: ["pdf"] }],
      });
      if (!targetPath) return;
      await writeFile(targetPath, rawBytes);
      return;
    }

    const url = URL.createObjectURL(
      new Blob([Uint8Array.from(rawBytes).buffer], { type: "application/pdf" })
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = suggestedName;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleSaveToolOutput = async (
    bytes: Uint8Array,
    suggestedName: string
  ): Promise<boolean> => {
    if (isTauri()) {
      const targetPath = await save({
        defaultPath: suggestedName,
        filters: [{ name: "PDF Documents", extensions: ["pdf"] }],
      });
      if (!targetPath) return false;
      await writeFile(targetPath, bytes);
      return true;
    }

    const url = URL.createObjectURL(
      new Blob([Uint8Array.from(bytes).buffer], { type: "application/pdf" })
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = suggestedName;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  };

  const handleOpenContainingFolder = async () => {
    if (!pdfPath) return;
    await invoke("open_containing_folder", { path: pdfPath });
  };

  const handleFullscreenToggle = async () => {
    const appWindow = getCurrentWindow();
    const nextFullscreen = !isFullscreen;
    await appWindow.setFullscreen(nextFullscreen);
    setIsFullscreen(nextFullscreen);
  };

  useEffect(() => {
    if (!pdfDoc || !findQuery.trim()) {
      setFindMatches([]);
      setActiveFindMatchIndex(-1);
      return;
    }

    let cancelled = false;
    setFindMatches([]);
    setActiveFindMatchIndex(-1);
    void extractPdfPages(pdfDoc)
      .then((extraction) => {
        if (cancelled) return;
        const matches = findTextMatches(
          extraction,
          findQuery,
          findCaseSensitive
        );
        setFindMatches(matches);
        setActiveFindMatchIndex(matches.length > 0 ? 0 : -1);
        if (matches.length > 0) scrollToPage(matches[0].page);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setFindError(
          error instanceof Error
            ? error.message
            : "Could not search the PDF text."
        );
      });

    return () => {
      cancelled = true;
    };
  }, [pdfDoc, findQuery, findCaseSensitive, scrollToPage]);

  useEffect(() => {
    if (continuous) return;
    pageRefs.current.get(currentPage)?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  }, [currentPage, continuous, dual, oddPagesLeft]);

  useEffect(() => {
    if (!isTauri()) return;
    void getCurrentWindow()
      .isFullscreen()
      .then(setIsFullscreen)
      .catch((error) => console.error("Failed to read fullscreen state:", error));
  }, []);

  useEffect(() => {
    localStorage.setItem("pdf_studio_continuous", String(continuous));
  }, [continuous]);
  useEffect(() => {
    localStorage.setItem("pdf_studio_dual", String(dual));
  }, [dual]);
  useEffect(() => {
    localStorage.setItem("pdf_studio_odd_pages_left", String(oddPagesLeft));
  }, [oddPagesLeft]);
  useEffect(() => {
    localStorage.setItem("pdf_studio_night_mode", String(nightMode));
  }, [nightMode]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const isEditingText =
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") {
        e.preventDefault();
        handleOpenPdf();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        if (mode === "read") toggleFind();
      } else if (e.key === "F11") {
        e.preventDefault();
        void handleFullscreenToggle().catch((error) =>
          console.error("Failed to toggle fullscreen:", error)
        );
      } else if (
        mode === "read" &&
        pdfDoc &&
        !isEditingText &&
        e.key === "ArrowRight"
      ) {
        scrollToPage(Math.min(numPages, currentPage + 1));
      } else if (
        mode === "read" &&
        pdfDoc &&
        !isEditingText &&
        e.key === "ArrowLeft"
      ) {
        scrollToPage(Math.max(1, currentPage - 1));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    handleOpenPdf,
    pdfDoc,
    numPages,
    currentPage,
    scrollToPage,
    isFullscreen,
    toggleFind,
    mode,
  ]);

  useLayoutEffect(() => {
    scaleRef.current = scale;

    const anchor = zoomAnchorRef.current;
    zoomAnchorRef.current = null;
    if (!anchor) return;

    const container = viewerScrollRef.current;
    const page = pageRefs.current.get(anchor.pageNumber);
    if (!container || !page) return;

    const rect = page.getBoundingClientRect();
    container.scrollLeft += rect.left + rect.width * anchor.xRatio - anchor.clientX;
    container.scrollTop += rect.top + rect.height * anchor.yRatio - anchor.clientY;
  }, [scale]);

  // Ctrl + Mouse Wheel (and trackpad pinch) zooms around the pointer.
  useEffect(() => {
    let ctrlHeld = false;
    let metaHeld = false;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Control") ctrlHeld = true;
      if (e.key === "Meta") metaHeld = true;

      if (!e.ctrlKey && !e.metaKey) return;

      if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        zoomAnchorRef.current = null;
        setScale((prev) => Math.min(3.0, +(prev + 0.1).toFixed(2)));
      } else if (e.key === "-") {
        e.preventDefault();
        zoomAnchorRef.current = null;
        setScale((prev) => Math.max(0.5, +(prev - 0.1).toFixed(2)));
      } else if (e.key === "0") {
        e.preventDefault();
        zoomAnchorRef.current = null;
        setScale(1.0);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Control") ctrlHeld = false;
      if (e.key === "Meta") metaHeld = false;
    };

    const onBlur = () => {
      ctrlHeld = false;
      metaHeld = false;
    };

    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey && !ctrlHeld && !metaHeld) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.deltaY === 0) return;

      const target = e.target;
      const pageElement =
        target instanceof Element
          ? target.closest<HTMLDivElement>(".pdf-page-wrapper")
          : null;
      const pageNumber = Number(pageElement?.dataset.page);
      if (pageElement && Number.isInteger(pageNumber)) {
        const rect = pageElement.getBoundingClientRect();
        zoomAnchorRef.current = {
          pageNumber,
          xRatio: rect.width ? (e.clientX - rect.left) / rect.width : 0.5,
          yRatio: rect.height ? (e.clientY - rect.top) / rect.height : 0.5,
          clientX: e.clientX,
          clientY: e.clientY,
        };
      } else {
        zoomAnchorRef.current = null;
      }

      const direction = e.deltaY < 0 ? 1 : -1;
      setScale((prev) =>
        Math.min(3.0, Math.max(0.5, +(prev + direction * 0.1).toFixed(2)))
      );
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    window.addEventListener("wheel", onWheel, { passive: false, capture: true });
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("wheel", onWheel, { capture: true });
    };
  }, []);

  const commitPageInput = () => {
    const parsed = parseInt(pageInput, 10);
    if (!isNaN(parsed) && parsed >= 1 && parsed <= numPages) {
      scrollToPage(parsed);
    } else {
      setPageInput(String(currentPage));
    }
  };

  const activeFindMatch = findMatches[activeFindMatchIndex] ?? null;

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("pdf_studio_theme", theme);
  }, [theme]);

  useEffect(() => {
    if (!loadingDocument) {
      setShowLoadingIndicator(false);
      return;
    }
    const timer = window.setTimeout(() => setShowLoadingIndicator(true), 190);
    return () => window.clearTimeout(timer);
  }, [loadingDocument]);

  useEffect(
    () => () => {
      for (const cached of pdfDocumentCacheRef.current.values()) {
        void cached.loadingTask.destroy().catch(() => undefined);
      }
      pdfDocumentCacheRef.current.clear();
      firstPageRenderWaitersRef.current.forEach((resolve) => resolve());
      firstPageRenderWaitersRef.current.clear();
    },
    []
  );

  return (
    <div
      className={`app-shell ${
        isResizingAskPdfSidebar ? "sidebar-resizing" : ""
      }`}
    >
      <div className="app-main">
        <input
          ref={imageInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          hidden
          onChange={handleImageFileChange}
        />
        <header className="header-bar" data-tauri-drag-region>
          <div className="header-group" data-tauri-drag-region="false">
            <div className="page-indicator" data-tauri-drag-region="false">
              <input
                className="page-input"
                value={pdfDoc ? pageInput : "-"}
                disabled={!pdfDoc}
                onChange={(e) => setPageInput(e.target.value)}
                onBlur={commitPageInput}
                onKeyDown={(e) => e.key === "Enter" && commitPageInput()}
              />
              <span>of {pdfDoc ? numPages : "-"}</span>
            </div>
            <button
              className={`icon-btn ${mode === "tools" ? "active" : ""}`}
              title={mode === "read" ? "Open tools" : "Return to reading"}
              aria-label={mode === "read" ? "Open tools" : "Return to reading"}
              aria-pressed={mode === "tools"}
              onClick={() => {
                const nextMode = mode === "read" ? "tools" : "read";
                setMode(nextMode);
                if (nextMode === "tools") setToolsHubRequested(true);
              }}
            >
              {mode === "tools" ? (
                <BookOpen size={15} />
              ) : (
                <Wrench size={15} />
              )}
            </button>
            <button
              className={`icon-btn ${showRag ? "active" : ""}`}
              title="Ask PDF"
              aria-label="Ask PDF"
              aria-pressed={showRag}
              disabled={!pdfDoc}
              onClick={() => {
                setMode("read");
                setShowRag((visible) => !visible);
              }}
            >
              <Sparkles size={15} />
            </button>
          </div>

          <div className="header-title" title={fileName} data-tauri-drag-region>
            {fileName}
          </div>

          <div className="header-group header-actions" data-tauri-drag-region="false">
            <button
              className="icon-btn"
              title="Zoom out (Ctrl/Cmd + -)"
              aria-label="Zoom out"
              disabled={scale <= 0.5}
              onClick={() => {
                zoomAnchorRef.current = null;
                setScale((prev) => Math.max(0.5, +(prev - 0.1).toFixed(2)));
              }}
            >
              <Minus size={15} />
            </button>
            <select
              className="zoom-select"
              aria-label="Zoom level"
              value={scale}
              onChange={(e) => {
                const nextScale = parseFloat(e.target.value);
                scaleRef.current = nextScale;
                zoomAnchorRef.current = null;
                setScale(nextScale);
              }}
            >
              {![0.7, 0.85, 1.0, 1.25, 1.5, 2.0].includes(scale) && (
                <option value={scale}>{Math.round(scale * 100)}%</option>
              )}
              <option value={0.7}>70%</option>
              <option value={0.85}>85%</option>
              <option value={1.0}>100%</option>
              <option value={1.25}>125%</option>
              <option value={1.5}>150%</option>
              <option value={2.0}>200%</option>
            </select>
            <button
              className="icon-btn"
              title="Zoom in (Ctrl/Cmd + +)"
              aria-label="Zoom in"
              disabled={scale >= 3.0}
              onClick={() => {
                zoomAnchorRef.current = null;
                setScale((prev) => Math.min(3.0, +(prev + 0.1).toFixed(2)));
              }}
            >
              <Plus size={15} />
            </button>
            <button
              className={`icon-btn ${findOpen ? "active" : ""}`}
              title="Find in PDF (Ctrl+F)"
              aria-label="Find in PDF"
              aria-pressed={findOpen}
              onClick={toggleFind}
            >
              <Search size={15} />
            </button>
            <ToolbarMenu
              pdfDoc={pdfDoc}
              fileName={fileName}
              pageCount={numPages}
              hasFilePath={Boolean(pdfPath)}
              isFullscreen={isFullscreen}
              continuous={continuous}
              dual={dual}
              oddPagesLeft={oddPagesLeft}
              nightMode={nightMode}
              theme={theme}
              showMinMaxButtons={showMinMaxButtons}
              onPrint={() => window.print()}
              onOpenPdf={handleOpenPdf}
              onFullscreen={handleFullscreenToggle}
              onSaveAs={handleSaveAs}
              onOpenContainingFolder={handleOpenContainingFolder}
              onContinuousChange={setContinuous}
              onDualChange={setDual}
              onOddPagesLeftChange={setOddPagesLeft}
              onNightModeChange={setNightMode}
              onThemeChange={setTheme}
              onShowMinMaxButtonsChange={setShowMinMaxButtons}
              onRotate={handleRotatePage}
            />
            {isTauri() && (
              <>
                {showMinMaxButtons && (
                  <>
                    <button
                      className="icon-btn window-control"
                      title="Minimize"
                      aria-label="Minimize window"
                      onClick={() =>
                        void getCurrentWindow()
                          .minimize()
                          .catch((error) =>
                            console.error("Failed to minimize window:", error)
                          )
                      }
                    >
                      <Minimize2 size={14} />
                    </button>
                    <button
                      className="icon-btn window-control"
                      title="Toggle maximize"
                      aria-label="Toggle maximize window"
                      onClick={() =>
                        void getCurrentWindow()
                          .toggleMaximize()
                          .catch((error) =>
                            console.error("Failed to toggle window maximize:", error)
                          )
                      }
                    >
                      <Maximize2 size={14} />
                    </button>
                  </>
                )}
                <button
                  className="icon-btn window-control close"
                  title="Close"
                  aria-label="Close window"
                  onClick={() =>
                    void getCurrentWindow()
                      .close()
                      .catch((error) =>
                        console.error("Failed to close window:", error)
                      )
                  }
                >
                  <X size={15} />
                </button>
              </>
            )}
          </div>
        </header>
        <div
          className={`read-mode-content ${mode !== "read" ? "mode-panel-hidden" : ""}`}
          aria-hidden={mode !== "read"}
        >
          {findOpen && (
            <FindBar
              matchCount={findMatches.length}
              activeMatchNumber={
                activeFindMatchIndex < 0 ? 0 : activeFindMatchIndex + 1
              }
              error={findError}
              onSearch={handleFindSearch}
              onPrevious={() => moveFindMatch(-1)}
              onNext={() => moveFindMatch(1)}
              onClose={closeFind}
            />
          )}

          <main className="workspace">
            {showLoadingIndicator && (
              <p className="pdf-loading-indicator" role="status">
                Opening PDF…
              </p>
            )}
            {pdfOpenError && (
              <div className="pdf-open-message error" role="alert">
                {pdfOpenError}
              </div>
            )}
            {pdfUnlockWarning && (
              <div className="pdf-open-message warning" role="status">
                {pdfUnlockWarning}
              </div>
            )}
            {pdfDoc || startupPagePreview ? (
              <>
                <div
                  className={`viewer-scroll ${nightMode ? "night-mode" : ""} ${
                    startupPagePreview ||
                    (pdfDoc !== null && firstPageRenderedDoc === pdfDoc)
                      ? "pdf-ready"
                      : ""
                  }`}
                  style={{ position: "relative" }}
                  ref={viewerScrollRef}
                >
                  {startupPagePreview && (
                    <PdfPageOnePreview
                      pngBytes={startupPagePreview}
                      scale={scale}
                      visible={
                        pdfDoc === null || firstPageRenderedDoc !== pdfDoc
                      }
                      onLoad={() => void showMainWindow()}
                      onFadeOut={() => setStartupPagePreview(null)}
                      onError={() => {
                        startupPreviewPendingRef.current = false;
                        setStartupPagePreview(null);
                      }}
                    />
                  )}
                  {pdfDoc && (
                    <PdfViewer
                      pdfDoc={pdfDoc}
                      onFirstPageRendered={handleFirstPageRendered}
                      scale={scale}
                      rotations={rotations}
                      deletedPages={deletedPages}
                      currentPage={currentPage}
                      continuous={continuous}
                      dual={dual}
                      oddPagesLeft={oddPagesLeft}
                      findQuery={findQuery}
                      findCaseSensitive={findCaseSensitive}
                      activeFindMatch={activeFindMatch}
                      selectedAnnotationId={selectedAnnotationId}
                      textStyleDefaults={textStyleDefaults}
                      editMode={false}
                      activeTool={activeTool}
                      editColor={editColor}
                      annotations={annotations}
                      onAddAnnotation={handleAddAnnotation}
                      onDeleteAnnotation={handleDeleteAnnotation}
                      onSelectTextAnnotation={setSelectedAnnotationId}
                      onUpdateTextAnnotation={handleUpdateTextAnnotation}
                      onUpdateImageAnnotation={handleUpdateImageAnnotation}
                      onDuplicateImageAnnotation={handleDuplicateImageAnnotation}
                      onChangeImageOrder={handleChangeImageOrder}
                      onPageChange={handlePageVisible}
                      pageRefs={pageRefs}
                    />
                  )}
                </div>
                {pdfDoc && showRag && (
                  <div
                    className="rag-sidebar-resizable"
                    style={{
                      width: askPdfSidebarWidth,
                      flexBasis: askPdfSidebarWidth,
                    }}
                  >
                    <div
                      className="rag-sidebar-resize-handle"
                      role="separator"
                      aria-label="Resize Ask PDF sidebar"
                      aria-orientation="vertical"
                      onPointerDown={handleAskPdfResizeStart}
                      onPointerMove={handleAskPdfResizeMove}
                      onPointerUp={handleAskPdfResizeEnd}
                      onPointerCancel={handleAskPdfResizeEnd}
                      onLostPointerCapture={handleAskPdfResizeEnd}
                    />
                    <Suspense fallback={null}>
                      <AskPdfSidebar
                        onClose={() => setShowRag(false)}
                        onJumpToPage={scrollToPage}
                        messages={ragMessages}
                        onSendMessage={handleAskPdf}
                        isLoading={ragLoading}
                        pageCount={numPages}
                        scannedPages={scannedPages}
                        onRunOcr={handleRunOcr}
                        ocrProgress={ocrProgress}
                        ocrError={ocrError}
                      />
                    </Suspense>
                  </div>
                )}
              </>
            ) : (
              <div className="empty-state">
                <p style={{ fontSize: "14px" }}>No document open</p>
                <button className="open-btn" onClick={handleOpenPdf}>
                  <FolderOpen size={16} />
                  Open PDF (Ctrl+O)
                </button>
              </div>
            )}
          </main>
        </div>
        <div
          className={`tools-mode-content ${mode !== "tools" ? "mode-panel-hidden" : ""}`}
          aria-hidden={mode !== "tools"}
        >
          {toolsHubRequested && (
            <Suspense fallback={null}>
              <ToolsHub
                openPdfBytes={rawBytes}
                pdfPassword={pdfPassword}
                pdfBytesDecrypted={pdfBytesDecrypted}
                openPdfName={pdfDoc ? fileName : null}
                openPdfPageCount={numPages}
                onSaveOutput={handleSaveToolOutput}
                editorProps={
                  pdfDoc
                    ? {
                        pdfDoc,
                        scale,
                        rotations,
                        deletedPages,
                        currentPage,
                        continuous,
                        dual,
                        oddPagesLeft,
                        findQuery: "",
                        findCaseSensitive: false,
                        activeFindMatch: null,
                        selectedAnnotationId,
                        textStyleDefaults,
                        editColor,
                        annotations,
                        onAddAnnotation: handleAddAnnotation,
                        onDeleteAnnotation: handleDeleteAnnotation,
                        onSelectTextAnnotation: setSelectedAnnotationId,
                        onUpdateTextAnnotation: handleUpdateTextAnnotation,
                        onUpdateImageAnnotation: handleUpdateImageAnnotation,
                        onDuplicateImageAnnotation: handleDuplicateImageAnnotation,
                        onChangeImageOrder: handleChangeImageOrder,
                        onPageChange: handlePageVisible,
                        pageRefs: toolsEditorPageRefs,
                      }
                    : null
                }
                activeTool={activeTool}
                onEditToolChange={setActiveTool}
                textStyleDefaults={textStyleDefaults}
                onTextStyleChange={handleTextStyleChange}
                onPickImage={() => imageInputRef.current?.click()}
                onSaveEditedPdf={handleSavePdf}
                isDirty={isDirty}
              />
            </Suspense>
          )}
        </div>
      </div>
      {passwordPrompt && (
        <PasswordPrompt
          key={`${passwordPrompt.requestId}-${passwordPrompt.incorrect}`}
          filename={passwordPrompt.filename}
          incorrect={passwordPrompt.incorrect}
          onSubmit={passwordPrompt.onSubmit}
          onCancel={passwordPrompt.onCancel}
        />
      )}
    </div>
  );
}