import { useEffect, useLayoutEffect, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { Annotation } from "../types/annotations";
import { EditTool } from "./EditToolbar";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;

interface PdfPageProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  rotation: number;
  editMode: boolean;
  activeTool: EditTool;
  editColor: string;
  annotations: Annotation[];
  onAddAnnotation: (annot: Annotation) => void;
  onDeleteAnnotation: (id: string) => void;
  onVisible: (pageNumber: number) => void;
  registerRef: (pageNumber: number, el: HTMLDivElement | null) => void;
}

function PdfPage({
  pdfDoc,
  pageNumber,
  scale,
  rotation,
  editMode,
  activeTool,
  editColor,
  annotations,
  onAddAnnotation,
  onDeleteAnnotation,
  onVisible,
  registerRef,
}: PdfPageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null);

  const [baseSize, setBaseSize] = useState<{ width: number; height: number } | null>(null);
  const [shouldRender, setShouldRender] = useState(false);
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
    let cancelled = false;
    pdfDoc.getPage(pageNumber).then((page) => {
      if (cancelled) return;
      const vp = page.getViewport({ scale: 1, rotation: (page.rotate + rotation) % 360 });
      setBaseSize({ width: vp.width, height: vp.height });
    });
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, pageNumber, rotation]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const nearObserver = new IntersectionObserver(
      (entries) => setShouldRender(entries[0].isIntersecting),
      { rootMargin: "600px 0px 600px 0px", threshold: 0 }
    );

    const activeObserver = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) onVisible(pageNumber);
      },
      { rootMargin: "-40% 0px -40% 0px", threshold: 0 }
    );

    nearObserver.observe(el);
    activeObserver.observe(el);
    return () => {
      nearObserver.disconnect();
      activeObserver.disconnect();
    };
  }, [pageNumber, onVisible]);

  // Render Canvas + TextLayer together
  useEffect(() => {
    const renderKey = `${scale}-${rotation}`;
    if (
      !shouldRender ||
      (renderedDocRef.current === pdfDoc && renderedKeyRef.current === renderKey)
    ) {
      return;
    }
    let cancelled = false;

    const timer = window.setTimeout(async () => {
      const page = await pdfDoc.getPage(pageNumber);
      if (cancelled || !canvasRef.current || !textLayerRef.current) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = page.getViewport({
        scale,
        rotation: (page.rotate + rotation) % 360,
      });

      const canvas = canvasRef.current;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      if (renderTaskRef.current) renderTaskRef.current.cancel();

      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const task = page.render({ canvas, canvasContext: ctx, viewport });
      renderTaskRef.current = task;

      try {
        await task.promise;
        if (cancelled || !textLayerRef.current) return;

        // Build selectable text layer right over the canvas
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

        const endOfContent = document.createElement("div");
        endOfContent.className = "endOfContent";
        textContainer.appendChild(endOfContent);

        renderedDocRef.current = pdfDoc;
        renderedKeyRef.current = renderKey;
      } catch (err: unknown) {
        if ((err as { name?: string })?.name !== "RenderingCancelledException") {
          console.error(`Error rendering page ${pageNumber}:`, err);
        }
      }
    }, 60);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      renderTaskRef.current?.cancel();
    };
  }, [pdfDoc, pageNumber, scale, rotation, shouldRender]);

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
    if (!hasSelection && !annotation) {
      selectionRangeRef.current = null;
      setCtxMenu(null);
      return;
    }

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

  // Click to place text annotation
  const handlePageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!editMode || activeTool !== "text" || !containerRef.current) return;
    if (getAnnotationAtPoint(e.clientX, e.clientY)) return;
    const rect = containerRef.current.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));

    const text = window.prompt("Enter text to place on page:");
    if (text && text.trim()) {
      onAddAnnotation({
        id: crypto.randomUUID(),
        type: "text",
        page: pageNumber,
        x,
        y,
        text: text.trim(),
        color: editColor,
        fontSize: 14,
      });
    }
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

  const width = baseSize ? Math.floor(baseSize.width * scale) : undefined;
  const height = baseSize ? Math.floor(baseSize.height * scale) : undefined;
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
      onClick={handlePageClick}
      onDoubleClick={handleHighlightDoubleClick}
      onContextMenu={handleContextMenu}
    >
      {/* Layer 1: Rendered PDF pixels */}
      <canvas
        ref={canvasRef}
        style={{ width: "100%", height: "100%", display: "block" }}
      />

      {/* Layer 2: Real selectable PDF text layer */}
      <div
        ref={textLayerRef}
        className="textLayer"
        style={{ pointerEvents: isDrawing ? "none" : "auto" }}
        onMouseDown={(e) => e.currentTarget.classList.add("selecting")}
        onMouseUp={(e) => e.currentTarget.classList.remove("selecting")}
        onMouseLeave={(e) => e.currentTarget.classList.remove("selecting")}
      />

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

      {/* Layer 4: Placed text annotations */}
      {annotations
        .filter((a) => a.type === "text")
        .map((a) => {
          if (a.type !== "text") return null;
          return (
            <div
              key={a.id}
              style={{
                position: "absolute",
                left: `${a.x * 100}%`,
                top: `${a.y * 100}%`,
                color: a.color,
                fontSize: `${a.fontSize * scale}px`,
                lineHeight: 1.1,
                whiteSpace: "pre",
                pointerEvents: "none",
                zIndex: 4,
                fontFamily: "Helvetica, Arial, sans-serif",
              }}
            >
              {a.text}
            </div>
          );
        })}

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
    </div>
  );
}

interface PdfViewerProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  scale: number;
  rotations: Record<number, number>;
  deletedPages: Set<number>;
  editMode: boolean;
  activeTool: EditTool;
  editColor: string;
  annotations: Annotation[];
  onAddAnnotation: (annot: Annotation) => void;
  onDeleteAnnotation: (id: string) => void;
  onPageChange: (page: number) => void;
  pageRefs: { current: Map<number, HTMLDivElement> };
}

export function PdfViewer({
  pdfDoc,
  scale,
  rotations,
  deletedPages,
  editMode,
  activeTool,
  editColor,
  annotations,
  onAddAnnotation,
  onDeleteAnnotation,
  onPageChange,
  pageRefs,
}: PdfViewerProps) {
  const pages = Array.from({ length: pdfDoc.numPages }, (_, i) => i + 1).filter(
    (p) => !deletedPages.has(p)
  );

  const registerRef = (pageNumber: number, el: HTMLDivElement | null) => {
    if (el) pageRefs.current.set(pageNumber, el);
    else pageRefs.current.delete(pageNumber);
  };

  return (
    <>
      {pages.map((pageNum) => (
        <PdfPage
          key={pageNum}
          pdfDoc={pdfDoc}
          pageNumber={pageNum}
          scale={scale}
          rotation={rotations[pageNum] || 0}
          editMode={editMode}
          activeTool={activeTool}
          editColor={editColor}
          annotations={annotations.filter((a) => a.page === pageNum)}
          onAddAnnotation={onAddAnnotation}
          onDeleteAnnotation={onDeleteAnnotation}
          onVisible={onPageChange}
          registerRef={registerRef}
        />
      ))}
    </>
  );
}