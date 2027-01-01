import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type {
  Annotation,
  ImageAnnotation,
  TextAnnotation,
  TextAnnotationStyle,
} from "../types/annotations";
import type { EditTool } from "./EditToolbar";
import {
  ImageAnnotationLayer,
  type ImageAnnotationChanges,
} from "./ImageAnnotationLayer";
import {
  TextAnnotationLayer,
  type TextAnnotationChanges,
} from "./TextAnnotationLayer";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;

const EMPTY_ANNOTATIONS: Annotation[] = [];
const PLACEHOLDER_TEXT_STYLE: TextAnnotationStyle = {
  fontFamily: "sans",
  fontSize: 12,
  bold: false,
  italic: false,
  underline: false,
  color: "#000000",
};

export interface FindMatchPosition {
  page: number;
  matchIndexOnPage: number;
}

export interface PdfWatermarkOverlay {
  text: string;
  opacity: number;
  fontSize: number;
  angle: number;
  color: string;
  pages: ReadonlySet<number>;
}

export interface PdfPageNumberOverlay {
  position:
    | "top-left"
    | "top-center"
    | "top-right"
    | "bottom-left"
    | "bottom-center"
    | "bottom-right";
  startNum: number;
  fontSize: number;
  format: "number" | "page" | "fraction";
  pages: ReadonlySet<number>;
}

interface TextNodeSegment {
  node: Text;
  start: number;
  end: number;
}

function escapeFindQuery(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function updateFindHighlights(
  textLayer: HTMLDivElement,
  query: string,
  caseSensitive: boolean,
  activeMatchIndexOnPage: number | null
) {
  for (const mark of textLayer.querySelectorAll("mark.pdf-find-match")) {
    mark.replaceWith(document.createTextNode(mark.textContent ?? ""));
  }
  textLayer.normalize();

  const trimmedQuery = query.trim();
  if (!trimmedQuery) return;

  const spans = Array.from(textLayer.querySelectorAll("span")).filter(
    (span) => span.textContent
  );
  const segments: TextNodeSegment[] = [];
  let pageText = "";

  for (const [spanIndex, span] of spans.entries()) {
    if (spanIndex > 0) pageText += " ";
    const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      if (node.nodeType === Node.TEXT_NODE) {
        const textNode = node as Text;
        const start = pageText.length;
        pageText += textNode.data;
        segments.push({ node: textNode, start, end: pageText.length });
      }
      node = walker.nextNode();
    }
  }

  const pattern = new RegExp(
    trimmedQuery.split(/\s+/).map(escapeFindQuery).join("\\s+"),
    caseSensitive ? "g" : "gi"
  );
  const matches = Array.from(pageText.matchAll(pattern), (match) => ({
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));

  for (let matchIndex = matches.length - 1; matchIndex >= 0; matchIndex -= 1) {
    const match = matches[matchIndex];
    let firstSegment = 0;
    let segmentEnd = segments.length;
    while (firstSegment < segmentEnd) {
      const middle = Math.floor((firstSegment + segmentEnd) / 2);
      if (segments[middle].end <= match.start) firstSegment = middle + 1;
      else segmentEnd = middle;
    }

    let afterLastSegment = firstSegment;
    segmentEnd = segments.length;
    while (afterLastSegment < segmentEnd) {
      const middle = Math.floor((afterLastSegment + segmentEnd) / 2);
      if (segments[middle].start < match.end) afterLastSegment = middle + 1;
      else segmentEnd = middle;
    }

    for (
      let segmentIndex = afterLastSegment - 1;
      segmentIndex >= firstSegment;
      segmentIndex -= 1
    ) {
      const segment = segments[segmentIndex];
      const start = Math.max(match.start, segment.start);
      const end = Math.min(match.end, segment.end);
      if (start >= end) continue;

      const range = document.createRange();
      range.setStart(segment.node, start - segment.start);
      range.setEnd(segment.node, end - segment.start);
      const mark = document.createElement("mark");
      mark.className = `pdf-find-match${
        matchIndex === activeMatchIndexOnPage ? " pdf-find-active" : ""
      }`;
      range.surroundContents(mark);
    }
  }

  if (activeMatchIndexOnPage !== null) {
    textLayer.querySelector("mark.pdf-find-active")?.scrollIntoView({
      behavior: "smooth",
      block: "center",
    });
  }
}

interface PdfPageProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  rotation: number;
  renderCanvas: boolean;
  placeholderSize: { width: number; height: number };
  findQuery: string;
  findCaseSensitive: boolean;
  activeFindMatchIndexOnPage: number | null;
  selectedAnnotationId: string | null;
  textStyleDefaults: TextAnnotationStyle;
  editMode: boolean;
  activeTool: EditTool;
  editColor: string;
  annotations: Annotation[];
  watermarkOverlay?: PdfWatermarkOverlay | null;
  pageNumberOverlay?: PdfPageNumberOverlay | null;
  onAddAnnotation: (annot: Annotation) => void;
  onDeleteAnnotation: (id: string) => void;
  onSelectTextAnnotation: (id: string | null) => void;
  onUpdateTextAnnotation: (id: string, changes: TextAnnotationChanges) => void;
  onUpdateImageAnnotation: (
    id: string,
    changes: ImageAnnotationChanges
  ) => void;
  onDuplicateImageAnnotation: (annotation: ImageAnnotation) => void;
  onChangeImageOrder: (id: string, toFront: boolean) => void;
  onVisible: (pageNumber: number) => void;
  onRendered?: () => void;
  registerRef: (pageNumber: number, el: HTMLDivElement | null) => void;
}

const PdfPage = memo(function PdfPage({
  pdfDoc,
  pageNumber,
  scale,
  rotation,
  renderCanvas,
  placeholderSize,
  findQuery,
  findCaseSensitive,
  activeFindMatchIndexOnPage,
  selectedAnnotationId,
  textStyleDefaults,
  editMode,
  activeTool,
  editColor,
  annotations,
  watermarkOverlay,
  pageNumberOverlay,
  onAddAnnotation,
  onDeleteAnnotation,
  onSelectTextAnnotation,
  onUpdateTextAnnotation,
  onUpdateImageAnnotation,
  onDuplicateImageAnnotation,
  onChangeImageOrder,
  onVisible,
  onRendered,
  registerRef,
}: PdfPageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasCleanupRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const textLayerCleanupRef = useRef<HTMLDivElement | null>(null);
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null);
  const assignCanvasRef = useCallback((canvas: HTMLCanvasElement | null) => {
    canvasRef.current = canvas;
    if (canvas) canvasCleanupRef.current = canvas;
  }, []);
  const assignTextLayerRef = useCallback((layer: HTMLDivElement | null) => {
    textLayerRef.current = layer;
    if (layer) textLayerCleanupRef.current = layer;
  }, []);
  const findStateRef = useRef({
    query: findQuery,
    caseSensitive: findCaseSensitive,
    activeMatchIndexOnPage: activeFindMatchIndexOnPage,
  });
  findStateRef.current = {
    query: findQuery,
    caseSensitive: findCaseSensitive,
    activeMatchIndexOnPage: activeFindMatchIndexOnPage,
  };

  const [baseSize, setBaseSize] = useState<{ width: number; height: number } | null>(null);
  const renderedKeyRef = useRef<string | null>(null);
  const renderedDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);

  // Freehand drawing state
  const [draftPoints, setDraftPoints] = useState<{ x: number; y: number }[]>([]);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const [hoveredAnnotationId, setHoveredAnnotationId] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    hasSelection: boolean;
    hitAnnotationId: string | null;
    hitAnnotationType: "highlight" | "draw" | "note" | null;
    selectedText: string;
  } | null>(null);

  const [hoveredNote, setHoveredNote] = useState<{
    text: string;
    color: string;
    x: number; // % left
    y: number; // % top
  } | null>(null);
  const [noteDraft, setNoteDraft] = useState<{
    rects: { left: number; top: number; right: number; bottom: number }[];
    text: string;
  } | null>(null);
  const noteTooltipRef = useRef<HTMLDivElement | null>(null);
  const [noteTooltipPosition, setNoteTooltipPosition] = useState<{
    left: number;
    top: number;
  } | null>(null);

  const selectionRangeRef = useRef<Range | null>(null);
  
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => {
      selectionRangeRef.current = null;
      setCtxMenu(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("click", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [ctxMenu]);

  useEffect(() => {
    registerRef(pageNumber, containerRef.current);
    return () => registerRef(pageNumber, null);
  }, [pageNumber, registerRef]);

  useEffect(() => {
    if (!textLayerRef.current) return;
    updateFindHighlights(
      textLayerRef.current,
      findQuery,
      findCaseSensitive,
      activeFindMatchIndexOnPage
    );
  }, [findQuery, findCaseSensitive, activeFindMatchIndexOnPage]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const activeObserver = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) onVisible(pageNumber);
      },
      { rootMargin: "-40% 0px -40% 0px", threshold: 0 }
    );

    activeObserver.observe(el);
    return () => {
      activeObserver.disconnect();
    };
  }, [pageNumber, onVisible]);

  useEffect(() => {
    let cancelled = false;
    if (!renderCanvas) {
      return () => {
        cancelled = true;
      };
    }

    void pdfDoc
      .getPage(pageNumber)
      .then((page) => {
        if (cancelled) return;
        const viewport = page.getViewport({
          scale: 1,
          rotation: (page.rotate + rotation) % 360,
        });
        setBaseSize({ width: viewport.width, height: viewport.height });
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          console.error(`Failed to measure page ${pageNumber}:`, error);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [pdfDoc, pageNumber, rotation, renderCanvas]);

  // Render Canvas + TextLayer together
  useEffect(() => {
    const renderKey = `${scale}-${rotation}`;
    if (
      !renderCanvas ||
      (renderedDocRef.current === pdfDoc && renderedKeyRef.current === renderKey)
    ) {
      return;
    }
    let cancelled = false;

    const timer = window.setTimeout(() => {
      let task: pdfjsLib.RenderTask | null = null;
      void (async () => {
        try {
          const page = await pdfDoc.getPage(pageNumber);
          if (cancelled || !canvasRef.current || !textLayerRef.current) return;

          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const viewport = page.getViewport({
            scale,
            rotation: (page.rotate + rotation) % 360,
          });

          const canvas = canvasRef.current;
          const pageWrapper = containerRef.current;
          const stagingCanvas = document.createElement("canvas");
          stagingCanvas.width = Math.floor(viewport.width * dpr);
          stagingCanvas.height = Math.floor(viewport.height * dpr);
          const ctx = stagingCanvas.getContext("2d");
          if (!ctx) return;

          if (pageWrapper) {
            pageWrapper.style.width = `${Math.floor(viewport.width)}px`;
            pageWrapper.style.height = `${Math.floor(viewport.height)}px`;
          }
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

          task = page.render({
            canvas: stagingCanvas,
            canvasContext: ctx,
            viewport,
          });
          renderTaskRef.current = task;
          await task.promise.then(() => {
            if (cancelled) return;
            canvas.width = stagingCanvas.width;
            canvas.height = stagingCanvas.height;
            const displayContext = canvas.getContext("2d");
            if (!displayContext) {
              throw new Error("Could not create a display canvas context.");
            }
            displayContext.drawImage(stagingCanvas, 0, 0);
            canvas.dataset.rendered = "true";
            canvas.style.opacity = "1";
          });
          if (cancelled) return;
          onRendered?.();
          if (!textLayerRef.current) return;

          const textContent = await page.getTextContent();
          if (cancelled || !textLayerRef.current) return;

          const textContainer = textLayerRef.current;
          textContainer.innerHTML = "";
          textContainer.style.setProperty("--scale-factor", String(scale));
          textContainer.style.setProperty("--total-scale-factor", String(scale));

          const textLayer = new pdfjsLib.TextLayer({
            textContentSource: textContent,
            container: textContainer,
            viewport,
          });
          await textLayer.render();
          updateFindHighlights(
            textContainer,
            findStateRef.current.query,
            findStateRef.current.caseSensitive,
            findStateRef.current.activeMatchIndexOnPage
          );

          const endOfContent = document.createElement("div");
          endOfContent.className = "endOfContent";
          textContainer.appendChild(endOfContent);

          renderedDocRef.current = pdfDoc;
          renderedKeyRef.current = renderKey;
        } catch (err: unknown) {
          const name = (err as { name?: string })?.name;
          if (
            !cancelled &&
            name !== "RenderingCancelledException" &&
            name !== "AbortException"
          ) {
            console.error(`Error rendering page ${pageNumber}:`, err);
          }
        } finally {
          if (task && renderTaskRef.current === task) renderTaskRef.current = null;
        }
      })();
    }, pageNumber === 1 ? 0 : 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      renderTaskRef.current?.cancel();
      renderTaskRef.current = null;
      renderedDocRef.current = null;
      renderedKeyRef.current = null;
      if (canvasCleanupRef.current && !canvasCleanupRef.current.isConnected) {
        canvasCleanupRef.current.width = 0;
        canvasCleanupRef.current.height = 0;
      }
      if (textLayerCleanupRef.current) textLayerCleanupRef.current.replaceChildren();
    };
  }, [pdfDoc, pageNumber, scale, rotation, renderCanvas, onRendered]);

  const getSelectionLineRects = (rangeOverride?: Range | null) => {
    if (!containerRef.current) return [];
    const selection = window.getSelection();
    const range =
      rangeOverride ??
      (selection && !selection.isCollapsed && selection.rangeCount > 0
        ? selection.getRangeAt(0)
        : null);
    if (!range) return [];

    const pageRect = containerRef.current.getBoundingClientRect();
    if (!pageRect.width || !pageRect.height) return [];
    const rawRects = Array.from(range.getClientRects())
      .filter((r) => {
        if (r.width < 2 || r.height < 2) return false;
        // Keep only rects inside this page
        return r.bottom > pageRect.top && r.top < pageRect.bottom;
      })
      .map((r) => ({
        left: Math.max(0, (r.left - pageRect.left) / pageRect.width),
        top: Math.max(0, (r.top - pageRect.top) / pageRect.height),
        right: Math.min(1, (r.right - pageRect.left) / pageRect.width),
        bottom: Math.min(1, (r.bottom - pageRect.top) / pageRect.height),
      }))
      .sort((a, b) => a.top - b.top || a.left - b.left);

    // Merge rects on the same line so there are no dark overlap seams
    const merged: { left: number; top: number; right: number; bottom: number }[] = [];
    for (const r of rawRects) {
      const prev = merged[merged.length - 1];
      const sameLine =
        prev && Math.abs((prev.top + prev.bottom) / 2 - (r.top + r.bottom) / 2) < 0.012;

      if (sameLine) {
        prev.left = Math.min(prev.left, r.left);
        prev.right = Math.max(prev.right, r.right);
        prev.top = Math.min(prev.top, r.top);
        prev.bottom = Math.max(prev.bottom, r.bottom);
      } else {
        merged.push({ ...r });
      }
    }

    for (const m of merged) {
      onAddAnnotation({
        id: crypto.randomUUID(),
        type: "highlight",
        page: pageNumber,
        x: m.left,
        y: m.top,
        w: m.right - m.left,
        h: m.bottom - m.top,
        color: editColor,
      });
    }

    selection?.removeAllRanges();
    return merged;
  };

  const highlightCurrentSelection = (rangeOverride?: Range | null) => {
    const rects = getSelectionLineRects(rangeOverride);
    for (const m of rects) {
      onAddAnnotation({
        id: crypto.randomUUID(),
        type: "highlight",
        page: pageNumber,
        x: m.left,
        y: m.top,
        w: m.right - m.left,
        h: m.bottom - m.top,
        color: editColor,
      });
    }
  };

  const addNoteToSelection = (rangeOverride?: Range | null) => {
    const rects = getSelectionLineRects(rangeOverride);
    if (rects.length === 0) return;
    setNoteDraft({ rects, text: "" });
  };

  const commitNoteDraft = () => {
    if (!noteDraft || !noteDraft.text.trim()) {
      setNoteDraft(null);
      return;
    }

    const cleanNote = noteDraft.text.trim();
    for (const m of noteDraft.rects) {
      onAddAnnotation({
        id: crypto.randomUUID(),
        type: "note",
        page: pageNumber,
        x: m.left,
        y: m.top,
        w: m.right - m.left,
        h: m.bottom - m.top,
        color: editColor,
        note: cleanNote,
      });
    }
    setNoteDraft(null);
  };

  const handleTextMouseUp = () => {
    if (!editMode || activeTool !== "highlight") return;
    highlightCurrentSelection();
  };

  const getAnnotationAtPoint = (clientX: number, clientY: number) => {
    if (!containerRef.current) return undefined;
    const rect = containerRef.current.getBoundingClientRect();
    if (!rect.width || !rect.height) return undefined;

    const pointX = clientX - rect.left;
    const pointY = clientY - rect.top;
    const x = pointX / rect.width;
    const y = pointY / rect.height;
    for (let i = annotations.length - 1; i >= 0; i--) {
      const annotation = annotations[i];
      if (
        (annotation.type === "highlight" || annotation.type === "note") &&
        x >= annotation.x &&
        x <= annotation.x + annotation.w &&
        y >= annotation.y &&
        y <= annotation.y + annotation.h
      ) {
        return annotation;
      }
      if (annotation.type === "draw") {
        const points = annotation.points.map((point) => ({
          x: point.x * rect.width,
          y: point.y * rect.height,
        }));
        const isNearStroke = points.some((point, index) => {
          if (index === 0) {
            return points.length === 1 && Math.hypot(pointX - point.x, pointY - point.y) <= 8;
          }
          const previous = points[index - 1];
          const dx = point.x - previous.x;
          const dy = point.y - previous.y;
          const lengthSquared = dx * dx + dy * dy;
          const projection = lengthSquared
            ? Math.max(
                0,
                Math.min(
                  1,
                  ((pointX - previous.x) * dx + (pointY - previous.y) * dy) /
                    lengthSquared
                )
              )
            : 0;
          return (
            Math.hypot(
              pointX - (previous.x + projection * dx),
              pointY - (previous.y + projection * dy)
            ) <= 8
          );
        });
        if (isNearStroke) return annotation;
      }
    }
    return undefined;
  };

  const handleHighlightDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!editMode) return;
    const annotation = getAnnotationAtPoint(e.clientX, e.clientY);
    if (annotation?.type === "highlight") onDeleteAnnotation(annotation.id);
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!containerRef.current) return;

    const selection = window.getSelection();
    const selectedText = selection && !selection.isCollapsed ? selection.toString() : "";
    const hasSelection = Boolean(selectedText.trim());
    const annotation = getAnnotationAtPoint(e.clientX, e.clientY);
    e.preventDefault();
    selectionRangeRef.current =
      hasSelection && selection && selection.rangeCount > 0
        ? selection.getRangeAt(0).cloneRange()
        : null;
    setCtxMenu({
      x: e.clientX,
      y: e.clientY,
      hasSelection,
      hitAnnotationId: annotation?.id ?? null,
      hitAnnotationType:
        annotation?.type === "highlight" ||
        annotation?.type === "draw" ||
        annotation?.type === "note"
          ? annotation.type
          : null,
      selectedText,
    });
  };

  const addNoteAtContextPoint = () => {
    const pageRect = containerRef.current?.getBoundingClientRect();
    if (!pageRect?.width || !pageRect.height || !ctxMenu) return;
    const left = Math.max(0, Math.min(0.96, (ctxMenu.x - pageRect.left) / pageRect.width));
    const top = Math.max(0, Math.min(0.96, (ctxMenu.y - pageRect.top) / pageRect.height));
    setNoteDraft({
      rects: [
        {
          left,
          top,
          right: Math.min(1, left + 0.04),
          bottom: Math.min(1, top + 0.04),
        },
      ],
      text: "",
    });
    selectionRangeRef.current = null;
    setCtxMenu(null);
  };

  const handleCopyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      selectionRangeRef.current = null;
      setCtxMenu(null);
    } catch (error) {
      console.error("Could not copy selected PDF text:", error);
      window.alert("Could not copy selected text. Check clipboard permissions and try again.");
    }
  };

  // Freehand drawing helpers
  const getNormPoint = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    };
  };

  const handleDrawDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!editMode || activeTool !== "draw") return;
    const pt = getNormPoint(e);
    dragStartRef.current = pt;
    setDraftPoints([pt]);
  };

  const handleDrawMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragStartRef.current || activeTool !== "draw") return;
    setDraftPoints((prev) => [...prev, getNormPoint(e)]);
  };

  const handleDrawUp = () => {
    if (!dragStartRef.current) return;
    if (activeTool === "draw" && draftPoints.length > 1) {
      onAddAnnotation({
        id: crypto.randomUUID(),
        type: "draw",
        page: pageNumber,
        points: draftPoints,
        color: editColor,
        lineWidth: 2,
      });
    }
    dragStartRef.current = null;
    setDraftPoints([]);
  };

  const pageSize = baseSize ?? placeholderSize;
  const width = pageSize.width ? Math.floor(pageSize.width * scale) : undefined;
  const height = pageSize.height ? Math.floor(pageSize.height * scale) : undefined;
  const isDrawing = editMode && activeTool === "draw";
  const isErasing = editMode && activeTool === "eraser";

  const toPolyline = (pts: { x: number; y: number }[]) =>
    pts.map((p) => `${p.x * 100},${p.y * 100}`).join(" ");

  useLayoutEffect(() => {
    if (!hoveredNote || !containerRef.current || !noteTooltipRef.current) {
      setNoteTooltipPosition(null);
      return;
    }

    const pageRect = containerRef.current.getBoundingClientRect();
    const tooltipRect = noteTooltipRef.current.getBoundingClientRect();
    const anchorX = (hoveredNote.x / 100) * pageRect.width;
    const anchorY = (hoveredNote.y / 100) * pageRect.height;
    const left = Math.max(
      8,
      Math.min(anchorX, pageRect.width - tooltipRect.width - 8)
    );
    const belowTop = anchorY + 8;
    const top =
      belowTop + tooltipRect.height <= pageRect.height - 8
        ? belowTop
        : Math.max(8, anchorY - tooltipRect.height - 8);

    setNoteTooltipPosition({ left, top });
  }, [hoveredNote, width, height]);

  return (
    <div
      ref={containerRef}
      className="pdf-page-wrapper"
      data-page={pageNumber}
      style={{ width, height, position: "relative" }}
      onMouseUp={handleTextMouseUp}
      onDoubleClick={handleHighlightDoubleClick}
      onContextMenu={handleContextMenu}
    >
      {renderCanvas ? (
        <>
          {/* Layer 1: Rendered PDF pixels */}
          <canvas
            ref={assignCanvasRef}
            style={{
              width: "100%",
              height: "100%",
              display: "block",
              opacity: 0,
            }}
          />

          {/* Layer 2: Real selectable PDF text layer */}
          <div
            ref={assignTextLayerRef}
            className="textLayer"
            style={{ pointerEvents: isDrawing ? "none" : "auto" }}
            onMouseDown={(e) => e.currentTarget.classList.add("selecting")}
            onMouseUp={(e) => e.currentTarget.classList.remove("selecting")}
            onMouseLeave={(e) => e.currentTarget.classList.remove("selecting")}
          />
        </>
      ) : (
        <div className="pdf-page-render-placeholder" aria-hidden="true" />
      )}

      {renderCanvas && (
        <>
      {/* Layer 3: Saved Highlights & Freehand Drawings SVG */}
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          zIndex: isErasing ? 5 : 3,
          pointerEvents: isDrawing ? "auto" : "none",
          cursor: isDrawing ? "crosshair" : "default",
        }}
        onPointerDown={handleDrawDown}
        onPointerMove={handleDrawMove}
        onPointerUp={handleDrawUp}
        onPointerLeave={handleDrawUp}
      >
        {annotations.map((a) => {
          if (a.type === "highlight") {
            const isHovered = isErasing && hoveredAnnotationId === a.id;
            return (
              <rect
                key={a.id}
                x={a.x * 100}
                y={a.y * 100}
                width={a.w * 100}
                height={a.h * 100}
                fill={a.color}
                fillOpacity={0.35}
                stroke={isHovered ? "#e01b24" : "none"}
                strokeWidth={isHovered ? 1.2 : 0}
                opacity={isHovered ? 0.55 : 1}
                style={{
                  mixBlendMode: "multiply",
                  pointerEvents: isErasing ? "auto" : "none",
                  cursor: isErasing ? "crosshair" : "default",
                }}
                onMouseEnter={() => setHoveredAnnotationId(a.id)}
                onMouseLeave={() => setHoveredAnnotationId(null)}
                onClick={(e) => {
                  if (!isErasing) return;
                  e.stopPropagation();
                  onDeleteAnnotation(a.id);
                }}
              />
            );
          }

          if (a.type === "draw") {
            const isHovered = isErasing && hoveredAnnotationId === a.id;
            return (
              <polyline
                key={a.id}
                points={toPolyline(a.points)}
                fill="none"
                stroke={isHovered ? "#e01b24" : a.color}
                strokeWidth={isErasing ? 1.2 : 0.4}
                opacity={isHovered ? 0.55 : 1}
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{
                  pointerEvents: isErasing ? "stroke" : "none",
                  cursor: isErasing ? "crosshair" : "default",
                }}
                onMouseEnter={() => setHoveredAnnotationId(a.id)}
                onMouseLeave={() => setHoveredAnnotationId(null)}
                onClick={(e) => {
                  if (!isErasing) return;
                  e.stopPropagation();
                  onDeleteAnnotation(a.id);
                }}
              />
            );
          }
          return null;
        })}

        {draftPoints.length > 1 && (
          <polyline
            points={toPolyline(draftPoints)}
            fill="none"
            stroke={editColor}
            strokeWidth={0.4}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
      </svg>

      {/* Layer 3b: Notes rendered as highlights with hover tooltips */}
      {annotations
        .filter((a) => a.type === "note")
        .map((a) => {
          if (a.type !== "note") return null;
          return (
            <div
              key={a.id}
              style={{
                position: "absolute",
                left: `${a.x * 100}%`,
                top: `${a.y * 100}%`,
                width: `${a.w * 100}%`,
                height: `${a.h * 100}%`,
                backgroundColor: a.color,
                opacity: 0.35,
                mixBlendMode: "multiply",
                boxSizing: "border-box",
                zIndex: isErasing ? 6 : 4,
                pointerEvents: isDrawing ? "none" : "auto",
                cursor: isErasing ? "pointer" : "help",
              }}
              onMouseEnter={() =>
                setHoveredNote({
                  text: a.note,
                  color: a.color,
                  x: a.x * 100,
                  y: (a.y + a.h) * 100,
                })
              }
              onMouseLeave={() => setHoveredNote(null)}
              onClick={(e) => {
                if (!isErasing) return;
                e.stopPropagation();
                onDeleteAnnotation(a.id);
              }}
            />
          );
        })}

      <TextAnnotationLayer
        pageNumber={pageNumber}
        pageWidth={width ?? 0}
        pageHeight={height ?? 0}
        scale={scale}
        annotations={annotations.filter(
          (annotation): annotation is TextAnnotation => annotation.type === "text"
        )}
        editMode={editMode}
        activeTool={activeTool}
        selectedAnnotationId={selectedAnnotationId}
        defaultStyle={textStyleDefaults}
        onPageActivate={() => onVisible(pageNumber)}
        onSelect={onSelectTextAnnotation}
        onAdd={onAddAnnotation}
        onUpdate={onUpdateTextAnnotation}
        onDelete={onDeleteAnnotation}
      />

      <ImageAnnotationLayer
        pageNumber={pageNumber}
        pageWidth={width ?? 0}
        pageHeight={height ?? 0}
        annotations={annotations.filter(
          (annotation): annotation is ImageAnnotation =>
            annotation.type === "image"
        )}
        editMode={editMode}
        activeTool={activeTool}
        selectedAnnotationId={selectedAnnotationId}
        onSelect={onSelectTextAnnotation}
        onUpdate={onUpdateImageAnnotation}
        onDelete={onDeleteAnnotation}
        onDuplicate={onDuplicateImageAnnotation}
        onChangeOrder={onChangeImageOrder}
      />

      {watermarkOverlay?.pages.has(pageNumber) && (
        <div
          className="pdf-viewer-watermark-overlay"
          style={{
            opacity: watermarkOverlay.opacity,
            color: watermarkOverlay.color,
            fontSize: watermarkOverlay.fontSize * scale,
            transform: `rotate(${watermarkOverlay.angle}deg)`,
          }}
        >
          {watermarkOverlay.text}
        </div>
      )}
      {pageNumberOverlay?.pages.has(pageNumber) && (() => {
        const number = pageNumberOverlay.startNum + pageNumber - 1;
        const text =
          pageNumberOverlay.format === "page"
            ? `Page ${number}`
            : pageNumberOverlay.format === "fraction"
              ? `${number} / ${pdfDoc.numPages}`
              : String(number);
        return (
          <div
            className={`pdf-viewer-page-number-overlay ${pageNumberOverlay.position}`}
            style={{
              fontSize: pageNumberOverlay.fontSize * scale,
              padding: 18 * scale,
            }}
          >
            {text}
          </div>
        );
      })()}

      {hoveredNote && (
        <div
          ref={noteTooltipRef}
          className="note-tooltip"
          style={{
            left: `${noteTooltipPosition?.left ?? 8}px`,
            top: `${noteTooltipPosition?.top ?? 8}px`,
            borderLeft: `3px solid ${hoveredNote.color}`,
          }}
        >
          <div className="note-tooltip-header">
            <span
              className="note-tooltip-dot"
              style={{ backgroundColor: hoveredNote.color }}
            />
            <span>Note</span>
          </div>
          <div>{hoveredNote.text}</div>
        </div>
      )}

      {ctxMenu && (
        <div
          className="context-menu"
          role="menu"
          style={{
            left: Math.min(ctxMenu.x, window.innerWidth - 180),
            top: Math.min(ctxMenu.y, window.innerHeight - 120),
          }}
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.preventDefault()}
        >
          {ctxMenu.hasSelection && (
            <>
              <button
                className="context-menu-item"
                role="menuitem"
                onClick={() => void handleCopyText(ctxMenu.selectedText)}
              >
                Copy Text
              </button>
              <button
                className="context-menu-item"
                role="menuitem"
                onClick={() => {
                  highlightCurrentSelection(selectionRangeRef.current);
                  selectionRangeRef.current = null;
                  setCtxMenu(null);
                }}
              >
                Highlight Selection
              </button>
              <button
                className="context-menu-item"
                role="menuitem"
                onClick={() => {
                  addNoteToSelection(selectionRangeRef.current);
                  selectionRangeRef.current = null;
                  setCtxMenu(null);
                }}
              >
                Add Note
              </button>
            </>
          )}
          {!ctxMenu.hasSelection && !ctxMenu.hitAnnotationId && (
            <button
              className="context-menu-item"
              role="menuitem"
              onClick={addNoteAtContextPoint}
            >
              Add Note Here
            </button>
          )}

          {ctxMenu.hitAnnotationId && (
            <button
              className="context-menu-item danger"
              role="menuitem"
              onClick={() => {
                const annotationId = ctxMenu.hitAnnotationId;
                if (!annotationId) return;
                onDeleteAnnotation(annotationId);
                selectionRangeRef.current = null;
                setCtxMenu(null);
              }}
            >
              Remove{" "}
              {ctxMenu.hitAnnotationType === "draw"
                ? "Drawing"
                : ctxMenu.hitAnnotationType === "note"
                  ? "Note"
                  : "Highlight"}
            </button>
          )}
        </div>
      )}

      {noteDraft && (
        <div
          className="note-editor-backdrop"
          onClick={(e) => {
            e.stopPropagation();
            setNoteDraft(null);
          }}
        >
          <div
            className="note-editor-box"
            role="dialog"
            aria-modal="true"
            aria-label="Add note to selected text"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="note-editor-header">
              <span
                className="note-tooltip-dot"
                style={{ backgroundColor: editColor }}
              />
              <span>Add Note</span>
            </div>

            <textarea
              className="note-editor-textarea"
              placeholder="Write your note..."
              autoFocus
              value={noteDraft.text}
              onChange={(e) =>
                setNoteDraft((prev) =>
                  prev ? { ...prev, text: e.target.value } : null
                )
              }
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setNoteDraft(null);
                } else if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  commitNoteDraft();
                }
              }}
            />

            <div className="note-editor-actions">
              <button
                className="note-editor-btn"
                onClick={() => setNoteDraft(null)}
              >
                Cancel
              </button>
              <button
                className="note-editor-btn primary"
                onClick={commitNoteDraft}
              >
                Save Note
              </button>
            </div>
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
}, (previous, next) => {
  const basePropsMatch =
    previous.pdfDoc === next.pdfDoc &&
    previous.pageNumber === next.pageNumber &&
    previous.scale === next.scale &&
    previous.rotation === next.rotation &&
    previous.renderCanvas === next.renderCanvas &&
    previous.placeholderSize.width === next.placeholderSize.width &&
    previous.placeholderSize.height === next.placeholderSize.height &&
    previous.onVisible === next.onVisible &&
    previous.onRendered === next.onRendered &&
    previous.registerRef === next.registerRef;
  if (!basePropsMatch) return false;
  if (!previous.renderCanvas && !next.renderCanvas) return true;
  return (
    previous.findQuery === next.findQuery &&
    previous.findCaseSensitive === next.findCaseSensitive &&
    previous.activeFindMatchIndexOnPage === next.activeFindMatchIndexOnPage &&
    previous.selectedAnnotationId === next.selectedAnnotationId &&
    previous.textStyleDefaults === next.textStyleDefaults &&
    previous.editMode === next.editMode &&
    previous.activeTool === next.activeTool &&
    previous.editColor === next.editColor &&
    previous.annotations === next.annotations &&
    previous.watermarkOverlay === next.watermarkOverlay &&
    previous.pageNumberOverlay === next.pageNumberOverlay &&
    previous.onAddAnnotation === next.onAddAnnotation &&
    previous.onDeleteAnnotation === next.onDeleteAnnotation &&
    previous.onSelectTextAnnotation === next.onSelectTextAnnotation &&
    previous.onUpdateTextAnnotation === next.onUpdateTextAnnotation &&
    previous.onUpdateImageAnnotation === next.onUpdateImageAnnotation &&
    previous.onDuplicateImageAnnotation === next.onDuplicateImageAnnotation &&
    previous.onChangeImageOrder === next.onChangeImageOrder
  );
});

export interface PdfViewerProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  onFirstPageRendered?: (pdfDoc: pdfjsLib.PDFDocumentProxy) => void;
  scale: number;
  rotations: Record<number, number>;
  deletedPages: Set<number>;
  currentPage: number;
  continuous: boolean;
  dual: boolean;
  oddPagesLeft: boolean;
  findQuery: string;
  findCaseSensitive: boolean;
  activeFindMatch: FindMatchPosition | null;
  selectedAnnotationId: string | null;
  textStyleDefaults: TextAnnotationStyle;
  editMode: boolean;
  activeTool: EditTool;
  editColor: string;
  annotations: Annotation[];
  watermarkOverlay?: PdfWatermarkOverlay | null;
  pageNumberOverlay?: PdfPageNumberOverlay | null;
  onAddAnnotation: (annot: Annotation) => void;
  onDeleteAnnotation: (id: string) => void;
  onSelectTextAnnotation: (id: string | null) => void;
  onUpdateTextAnnotation: (id: string, changes: TextAnnotationChanges) => void;
  onUpdateImageAnnotation: (
    id: string,
    changes: ImageAnnotationChanges
  ) => void;
  onDuplicateImageAnnotation: (annotation: ImageAnnotation) => void;
  onChangeImageOrder: (id: string, toFront: boolean) => void;
  onPageChange: (page: number) => void;
  pageRefs: { current: Map<number, HTMLDivElement> };
}

interface PdfPageOnePreviewProps {
  pngBytes: ArrayBuffer;
  scale: number;
  visible: boolean;
  onLoad: () => void;
  onFadeOut: () => void;
  onError: () => void;
}

export function PdfPageOnePreview({
  pngBytes,
  scale,
  visible,
  onLoad,
  onFadeOut,
  onError,
}: PdfPageOnePreviewProps) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    const previewUrl = URL.createObjectURL(
      new Blob([pngBytes], { type: "image/png" })
    );
    setSrc(previewUrl);
    return () => URL.revokeObjectURL(previewUrl);
  }, [pngBytes]);

  if (!src) return null;

  return (
    <div
      aria-hidden="true"
      style={{
        position: "absolute",
        zIndex: 10,
        top: 18,
        left: 0,
        right: 0,
        display: "flex",
        justifyContent: "center",
        pointerEvents: "none",
      }}
    >
      <img
        src={src}
        alt=""
        onLoad={() => {
          onLoad();
          if (!visible) onFadeOut();
        }}
        onError={onError}
        onTransitionEnd={(event) => {
          if (!visible && event.propertyName === "opacity") onFadeOut();
        }}
        style={{
          display: "block",
          flex: "0 0 auto",
          opacity: visible ? 1 : 0,
          transform: `scale(${(96 / 120) * scale})`,
          transformOrigin: "top center",
          transition: "opacity 120ms ease-out",
        }}
      />
    </div>
  );
}

export function PdfViewer({
  pdfDoc,
  onFirstPageRendered: reportFirstPageRendered,
  scale,
  rotations,
  deletedPages,
  currentPage,
  continuous,
  dual,
  oddPagesLeft,
  findQuery,
  findCaseSensitive,
  activeFindMatch,
  selectedAnnotationId,
  textStyleDefaults,
  editMode,
  activeTool,
  editColor,
  annotations,
  watermarkOverlay,
  pageNumberOverlay,
  onAddAnnotation,
  onDeleteAnnotation,
  onSelectTextAnnotation,
  onUpdateTextAnnotation,
  onUpdateImageAnnotation,
  onDuplicateImageAnnotation,
  onChangeImageOrder,
  onPageChange,
  pageRefs,
}: PdfViewerProps) {
  const [coverPageSize, setCoverPageSize] = useState({ width: 0, height: 0 });
  const [firstPageRenderedDoc, setFirstPageRenderedDoc] =
    useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const firstPageRenderTimerRef = useRef<number | null>(null);
  const onPageChangeRef = useRef(onPageChange);
  onPageChangeRef.current = onPageChange;
  const onVisible = useCallback(
    (pageNumber: number) => onPageChangeRef.current(pageNumber),
    []
  );
  const onFirstPageRendered = useCallback(() => {
    reportFirstPageRendered?.(pdfDoc);
    if (firstPageRenderTimerRef.current !== null) {
      window.clearTimeout(firstPageRenderTimerRef.current);
    }
    firstPageRenderTimerRef.current = window.setTimeout(() => {
      firstPageRenderTimerRef.current = null;
      setFirstPageRenderedDoc(pdfDoc);
    }, 100);
  }, [pdfDoc, reportFirstPageRendered]);
  useLayoutEffect(() => {
    setFirstPageRenderedDoc(null);
    return () => {
      if (firstPageRenderTimerRef.current !== null) {
        window.clearTimeout(firstPageRenderTimerRef.current);
        firstPageRenderTimerRef.current = null;
      }
    };
  }, [pdfDoc]);
  const registerRef = useCallback(
    (pageNumber: number, element: HTMLDivElement | null) => {
      if (element) pageRefs.current.set(pageNumber, element);
      else pageRefs.current.delete(pageNumber);
    },
    [pageRefs]
  );
  const annotationsByPage = useMemo(() => {
    const grouped = new Map<number, Annotation[]>();
    for (const annotation of annotations) {
      const current = grouped.get(annotation.page);
      if (current) current.push(annotation);
      else grouped.set(annotation.page, [annotation]);
    }
    return grouped;
  }, [annotations]);

  useEffect(() => {
    let cancelled = false;
    void pdfDoc
      .getPage(1)
      .then((page) => {
        if (cancelled) return;
        const viewport = page.getViewport({
          scale: 1,
          rotation: (page.rotate + (rotations[1] || 0)) % 360,
        });
        setCoverPageSize({ width: viewport.width, height: viewport.height });
      })
      .catch((error) => console.error("Failed to measure cover page:", error));
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, rotations]);

  const spreads: (number | null)[][] = [];
  if (!dual) {
    for (let page = 1; page <= pdfDoc.numPages; page += 1) {
      spreads.push([page]);
    }
  } else if (oddPagesLeft) {
    for (let page = 1; page <= pdfDoc.numPages; page += 2) {
      spreads.push([page, page + 1 <= pdfDoc.numPages ? page + 1 : null]);
    }
  } else {
    spreads.push([null, 1]);
    for (let page = 2; page <= pdfDoc.numPages; page += 2) {
      spreads.push([page, page + 1 <= pdfDoc.numPages ? page + 1 : null]);
    }
  }

  const availableSpreads = spreads.filter((spread) =>
    spread.some((page) => page !== null && !deletedPages.has(page))
  );
  const visibleSpreads = continuous
    ? availableSpreads
    : [
        availableSpreads.find((spread) => spread.includes(currentPage)) ??
          availableSpreads[0],
      ].filter((spread): spread is (number | null)[] => spread !== undefined);

  return (
    <div className="pdf-viewer-pages">
      {visibleSpreads.map((spread, spreadIndex) => (
        <div
          className={`pdf-spread ${dual ? "dual" : ""}`}
          key={`${spreadIndex}-${spread.filter(Boolean).join("-")}`}
        >
          {spread.map((pageNum, pageIndex) => {
            if (pageNum === null) {
              return (
                <div
                  className="pdf-page-placeholder"
                  key={`blank-${pageIndex}`}
                  style={coverPageSize}
                />
              );
            }
            if (deletedPages.has(pageNum)) return null;
            const renderCanvas =
              pageNum === currentPage ||
              (firstPageRenderedDoc === pdfDoc &&
                pageNum >= Math.max(1, currentPage - 1) &&
                pageNum <= Math.min(pdfDoc.numPages, currentPage + 1));
            const pageAnnotations =
              renderCanvas
                ? annotationsByPage.get(pageNum) ?? EMPTY_ANNOTATIONS
                : EMPTY_ANNOTATIONS;
            return (
              <PdfPage
                key={pageNum}
                pdfDoc={pdfDoc}
                pageNumber={pageNum}
                scale={scale}
                rotation={rotations[pageNum] || 0}
                renderCanvas={renderCanvas}
                placeholderSize={coverPageSize}
                findQuery={renderCanvas ? findQuery : ""}
                findCaseSensitive={renderCanvas && findCaseSensitive}
                activeFindMatchIndexOnPage={
                  renderCanvas && activeFindMatch?.page === pageNum
                    ? activeFindMatch.matchIndexOnPage
                    : null
                }
                selectedAnnotationId={
                  pageAnnotations.some(
                    (annotation) => annotation.id === selectedAnnotationId
                  )
                    ? selectedAnnotationId
                    : null
                }
                textStyleDefaults={
                  renderCanvas ? textStyleDefaults : PLACEHOLDER_TEXT_STYLE
                }
                editMode={renderCanvas && editMode}
                activeTool={renderCanvas ? activeTool : "select"}
                editColor={renderCanvas ? editColor : "#000000"}
                annotations={pageAnnotations}
                watermarkOverlay={renderCanvas ? watermarkOverlay : null}
                pageNumberOverlay={renderCanvas ? pageNumberOverlay : null}
                onAddAnnotation={onAddAnnotation}
                onDeleteAnnotation={onDeleteAnnotation}
                onSelectTextAnnotation={onSelectTextAnnotation}
                onUpdateTextAnnotation={onUpdateTextAnnotation}
                onUpdateImageAnnotation={onUpdateImageAnnotation}
                onDuplicateImageAnnotation={onDuplicateImageAnnotation}
                onChangeImageOrder={onChangeImageOrder}
                onVisible={onVisible}
                onRendered={pageNum === 1 ? onFirstPageRendered : undefined}
                registerRef={registerRef}
              />
            );
          })}
        </div>
      ))}
    </div>
  );
}