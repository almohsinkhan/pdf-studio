import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Copy, Trash2 } from "lucide-react";
import type {
  AnnotationFontFamily,
  TextAnnotation,
  TextAnnotationStyle,
} from "../types/annotations";
import type { EditTool } from "./EditToolbar";

export type TextAnnotationChanges = Partial<
  Pick<
    TextAnnotation,
    | "x"
    | "y"
    | "width"
    | "height"
    | "text"
    | "fontFamily"
    | "fontSize"
    | "bold"
    | "italic"
    | "underline"
    | "color"
  >
>;

interface TextAnnotationLayerProps {
  pageNumber: number;
  pageWidth: number;
  pageHeight: number;
  scale: number;
  annotations: TextAnnotation[];
  editMode: boolean;
  activeTool: EditTool;
  selectedAnnotationId: string | null;
  defaultStyle: TextAnnotationStyle;
  onPageActivate: () => void;
  onSelect: (id: string | null) => void;
  onAdd: (annotation: TextAnnotation) => void;
  onUpdate: (id: string, changes: TextAnnotationChanges) => void;
  onDelete: (id: string) => void;
}

interface PointerDrag {
  kind: "move" | "resize";
  pointerId: number;
  startClientX: number;
  startClientY: number;
  startX: number;
  startY: number;
  startWidth: number;
  startHeight: number;
  position: TextAnnotationChanges;
}

interface ContextMenuState {
  annotationId: string;
  x: number;
  y: number;
  editing: boolean;
}

const CSS_FONT_FAMILY: Record<AnnotationFontFamily, string> = {
  sans: "Helvetica, Arial, sans-serif",
  serif: '"Times New Roman", Times, serif',
  mono: '"Courier New", Courier, monospace',
};

const MIN_BOX_WIDTH = 0.06;
const MIN_BOX_HEIGHT = 0.025;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

interface TextAnnotationItemProps {
  annotation: TextAnnotation;
  pageWidth: number;
  pageHeight: number;
  scale: number;
  interactive: boolean;
  selected: boolean;
  editing: boolean;
  position: TextAnnotationChanges | null;
  onSelect: () => void;
  onEdit: () => void;
  onUpdate: (changes: TextAnnotationChanges) => void;
  onContextMenu: (event: React.MouseEvent<HTMLElement>) => void;
  onDragStart: (
    event: React.PointerEvent<HTMLButtonElement>,
    kind: PointerDrag["kind"]
  ) => void;
  onDragMove: (event: React.PointerEvent<HTMLButtonElement>) => void;
  onDragEnd: (event: React.PointerEvent<HTMLButtonElement>) => void;
}

function TextAnnotationItem({
  annotation,
  pageWidth,
  pageHeight,
  scale,
  interactive,
  selected,
  editing,
  position,
  onSelect,
  onEdit,
  onUpdate,
  onContextMenu,
  onDragStart,
  onDragMove,
  onDragEnd,
}: TextAnnotationItemProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const x = position?.x ?? annotation.x;
  const y = position?.y ?? annotation.y;
  const width = position?.width ?? annotation.width;
  const height = position?.height ?? annotation.height;
  const fontSize = annotation.fontSize * scale;
  const boxWidth = width
    ? width * pageWidth
    : Math.max(40, Math.min(280 * scale, pageWidth * (1 - x)));
  const boxHeight = height ? height * pageHeight : undefined;

  useLayoutEffect(() => {
    if (!editing || !inputRef.current) return;
    if (!boxHeight) {
      inputRef.current.style.height = "auto";
      inputRef.current.style.height = `${inputRef.current.scrollHeight}px`;
    }
  }, [annotation.text, boxHeight, editing, scale]);

  useEffect(() => {
    if (!editing || !inputRef.current) return;
    inputRef.current.focus();
    const end = inputRef.current.value.length;
    inputRef.current.setSelectionRange(end, end);
  }, [editing]);

  const textStyle = {
    color: annotation.color,
    fontFamily: CSS_FONT_FAMILY[annotation.fontFamily],
    fontSize: `${fontSize}px`,
    padding: `${Math.max(1, 2 * scale)}px ${Math.max(2, 4 * scale)}px`,
    fontWeight: annotation.bold ? 700 : 400,
    fontStyle: annotation.italic ? "italic" : "normal",
    textDecoration: annotation.underline ? "underline" : "none",
    lineHeight: 1.2,
  };

  return (
    <div
      ref={boxRef}
      className={`text-annotation-box ${selected ? "selected" : ""} ${
        editing ? "editing" : ""
      }`}
      data-text-annotation-id={annotation.id}
      style={{
        left: `${x * 100}%`,
        top: `${y * 100}%`,
        width: `${boxWidth}px`,
        height: boxHeight ? `${boxHeight}px` : undefined,
        pointerEvents: interactive ? "auto" : "none",
        ...textStyle,
      }}
      onClick={(event) => {
        event.stopPropagation();
        onSelect();
      }}
      onDoubleClick={(event) => {
        event.stopPropagation();
        onSelect();
        onEdit();
      }}
      onContextMenu={onContextMenu}
    >
      {selected && (
        <>
          <button
            type="button"
            className="text-annotation-drag-handle"
            title="Drag to move text"
            aria-label="Move text annotation"
            onPointerDown={(event) => onDragStart(event, "move")}
            onPointerMove={onDragMove}
            onPointerUp={onDragEnd}
            onPointerCancel={onDragEnd}
            onClick={(event) => event.stopPropagation()}
          />
          <button
            type="button"
            className="text-annotation-resize-handle"
            title="Drag to resize text box"
            aria-label="Resize text annotation"
            onPointerDown={(event) => onDragStart(event, "resize")}
            onPointerMove={onDragMove}
            onPointerUp={onDragEnd}
            onPointerCancel={onDragEnd}
            onClick={(event) => event.stopPropagation()}
          />
        </>
      )}
      {editing ? (
        <textarea
          ref={inputRef}
          className="text-annotation-input"
          value={annotation.text}
          rows={1}
          aria-label="Edit PDF text annotation"
          style={{
            ...textStyle,
            height: boxHeight ? "100%" : undefined,
            overflowY: boxHeight ? "auto" : "hidden",
          }}
          onChange={(event) => onUpdate({ text: event.target.value })}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onContextMenu={onContextMenu}
        />
      ) : (
        <div
          className="text-annotation-display"
          style={{ ...textStyle, height: boxHeight ? "100%" : undefined }}
        >
          {annotation.text || (selected ? " " : "")}
        </div>
      )}
    </div>
  );
}

export function TextAnnotationLayer({
  pageNumber,
  pageWidth,
  pageHeight,
  scale,
  annotations,
  editMode,
  activeTool,
  selectedAnnotationId,
  defaultStyle,
  onPageActivate,
  onSelect,
  onAdd,
  onUpdate,
  onDelete,
}: TextAnnotationLayerProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [dragPosition, setDragPosition] = useState<TextAnnotationChanges | null>(
    null
  );
  const selectedAnnotation = editMode
    ? annotations.find((annotation) => annotation.id === selectedAnnotationId)
    : undefined;
  const textToolActive = editMode && activeTool === "text";
  const dragRef = useRef<PointerDrag | null>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);

  const clearContextMenu = () => setContextMenu(null);

  const finishEditing = (annotation: TextAnnotation | undefined) => {
    if (annotation && !annotation.text.trim()) onDelete(annotation.id);
    setEditingId(null);
    onSelect(null);
    setDragPosition(null);
  };

  useEffect(() => {
    if (editMode) return;
    const annotation = annotations.find((item) => item.id === editingId);
    if (annotation && !annotation.text.trim()) onDelete(annotation.id);
    setEditingId(null);
    setContextMenu(null);
  }, [annotations, editMode, editingId, onDelete]);

  useEffect(() => {
    if (!editingId || editingId === selectedAnnotationId) return;
    const annotation = annotations.find((item) => item.id === editingId);
    if (annotation && !annotation.text.trim()) onDelete(annotation.id);
    setEditingId(null);
  }, [annotations, editingId, onDelete, selectedAnnotationId]);

  useEffect(() => {
    if (!contextMenu) return;
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !contextMenuRef.current?.contains(event.target)
      ) {
        clearContextMenu();
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        clearContextMenu();
      }
    };
    const closeOnScroll = () => clearContextMenu();
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    document.addEventListener("keydown", closeOnEscape, true);
    window.addEventListener("scroll", closeOnScroll, true);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer);
      document.removeEventListener("keydown", closeOnEscape, true);
      window.removeEventListener("scroll", closeOnScroll, true);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (!selectedAnnotation || !editMode) return;
    const deselectOnOutsidePointer = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const targetBox = target.closest<HTMLElement>(
        "[data-text-annotation-id]"
      );
      if (targetBox?.dataset.textAnnotationId === selectedAnnotation.id) return;
      if (target.closest(".text-annotation-context-menu")) return;
      finishEditing(
        editingId === selectedAnnotation.id ? selectedAnnotation : undefined
      );
    };
    document.addEventListener("pointerdown", deselectOnOutsidePointer, true);
    return () =>
      document.removeEventListener("pointerdown", deselectOnOutsidePointer, true);
  }, [
    annotations,
    editMode,
    editingId,
    finishEditing,
    onDelete,
    onSelect,
    selectedAnnotation,
  ]);

  useEffect(() => {
    if (!selectedAnnotation || editingId) return;
    const removeSelectedOnKey = (event: KeyboardEvent) => {
      if (event.key !== "Backspace" && event.key !== "Delete") return;
      if (
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement ||
        event.target instanceof HTMLSelectElement ||
        (event.target instanceof HTMLElement && event.target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      onDelete(selectedAnnotation.id);
      onSelect(null);
    };
    window.addEventListener("keydown", removeSelectedOnKey);
    return () => window.removeEventListener("keydown", removeSelectedOnKey);
  }, [editingId, onDelete, onSelect, selectedAnnotation]);

  const handleLayerClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!textToolActive || event.target !== event.currentTarget) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const x = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    const y = clamp((event.clientY - rect.top) / rect.height, 0, 1);
    const annotation: TextAnnotation = {
      id: crypto.randomUUID(),
      type: "text",
      page: pageNumber,
      x,
      y,
      width: Math.min(280 * scale, pageWidth * (1 - x)) / pageWidth,
      text: "",
      ...defaultStyle,
    };
    onPageActivate();
    onAdd(annotation);
    onSelect(annotation.id);
    setEditingId(annotation.id);
  };

  const handleDragStart = (
    event: React.PointerEvent<HTMLButtonElement>,
    kind: PointerDrag["kind"],
    annotation: TextAnnotation
  ) => {
    if (!pageWidth || !pageHeight) return;
    event.preventDefault();
    event.stopPropagation();
    onSelect(annotation.id);

    const box = event.currentTarget
      .closest<HTMLElement>(".text-annotation-box")
      ?.getBoundingClientRect();
    dragRef.current = {
      kind,
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startX: annotation.x,
      startY: annotation.y,
      startWidth:
        annotation.width ??
        (box?.width ?? Math.min(280 * scale, pageWidth * (1 - annotation.x))) /
          pageWidth,
      startHeight: annotation.height ?? (box?.height ?? 0) / pageHeight,
      position: {
        x: annotation.x,
        y: annotation.y,
        width: annotation.width,
        height: annotation.height,
      },
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handleDragMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.kind === "move") {
      drag.position = {
        x: clamp(
          drag.startX + (event.clientX - drag.startClientX) / pageWidth,
          0,
          1 - drag.startWidth
        ),
        y: clamp(
          drag.startY + (event.clientY - drag.startClientY) / pageHeight,
          0,
          drag.startHeight ? 1 - drag.startHeight : 1
        ),
      };
    } else {
      drag.position = {
        width: clamp(
          drag.startWidth + (event.clientX - drag.startClientX) / pageWidth,
          Math.min(MIN_BOX_WIDTH, 1 - drag.startX),
          1 - drag.startX
        ),
        height: clamp(
          drag.startHeight +
            (event.clientY - drag.startClientY) / pageHeight,
          Math.min(MIN_BOX_HEIGHT, 1 - drag.startY),
          1 - drag.startY
        ),
      };
    }
    setDragPosition(drag.position);
  };

  const handleDragEnd = (event: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const annotation = selectedAnnotation;
    if (annotation) onUpdate(annotation.id, drag.position);
    dragRef.current = null;
    setDragPosition(null);
  };

  const openContextMenu = (
    event: React.MouseEvent<HTMLElement>,
    annotation: TextAnnotation
  ) => {
    event.preventDefault();
    event.stopPropagation();
    onPageActivate();
    onSelect(annotation.id);
    const menuWidth = 250;
    const menuHeight = editingId === annotation.id ? 230 : 290;
    setContextMenu({
      annotationId: annotation.id,
      x: Math.max(8, Math.min(event.clientX, window.innerWidth - menuWidth - 8)),
      y: Math.max(8, Math.min(event.clientY, window.innerHeight - menuHeight - 8)),
      editing: editingId === annotation.id,
    });
  };

  const duplicateAnnotation = (annotation: TextAnnotation) => {
    const duplicate: TextAnnotation = {
      ...annotation,
      id: crypto.randomUUID(),
      x: clamp(annotation.x + 0.02, 0, 1 - (annotation.width ?? 0.1)),
      y: clamp(annotation.y + 0.02, 0, 1 - (annotation.height ?? 0.05)),
    };
    onAdd(duplicate);
    onSelect(duplicate.id);
    setEditingId(null);
    clearContextMenu();
  };

  const menuAnnotation = contextMenu
    ? annotations.find(
        (annotation) => annotation.id === contextMenu.annotationId
      )
    : undefined;
  const updateStyle = (changes: Partial<TextAnnotationStyle>) => {
    if (menuAnnotation) onUpdate(menuAnnotation.id, changes);
  };

  const renderFormatMenuItems = (annotation: TextAnnotation) => (
    <>
      <div className="text-context-menu-row">
        <button
          type="button"
          className={annotation.bold ? "active" : ""}
          aria-label="Bold"
          aria-pressed={annotation.bold}
          onClick={() => updateStyle({ bold: !annotation.bold })}
        >
          <strong>B</strong>
        </button>
        <button
          type="button"
          className={annotation.italic ? "active" : ""}
          aria-label="Italic"
          aria-pressed={annotation.italic}
          onClick={() => updateStyle({ italic: !annotation.italic })}
        >
          <em>I</em>
        </button>
        <select
          aria-label="Font family"
          value={annotation.fontFamily}
          onChange={(event) =>
            updateStyle({
              fontFamily: event.target.value as AnnotationFontFamily,
            })
          }
        >
          <option value="sans">Sans</option>
          <option value="serif">Serif</option>
          <option value="mono">Mono</option>
        </select>
      </div>
      <div className="text-context-menu-row">
        <span className="text-context-size">
          <button
            type="button"
            aria-label="Decrease font size"
            onClick={() =>
              updateStyle({ fontSize: Math.max(8, annotation.fontSize - 1) })
            }
          >
            −
          </button>
          <span>{annotation.fontSize} pt</span>
          <button
            type="button"
            aria-label="Increase font size"
            onClick={() =>
              updateStyle({ fontSize: Math.min(72, annotation.fontSize + 1) })
            }
          >
            +
          </button>
        </span>
        <label className="text-context-color" title="Text color">
          <input
            type="color"
            aria-label="Text color"
            value={annotation.color}
            onChange={(event) => updateStyle({ color: event.target.value })}
          />
        </label>
      </div>
    </>
  );

  const layerEnabled =
    textToolActive || Boolean(selectedAnnotation && editMode);

  return (
    <div
      className="text-annotation-layer"
      style={{ pointerEvents: layerEnabled ? "auto" : "none" }}
      onClick={handleLayerClick}
      onContextMenu={(event) => {
        if (event.target === event.currentTarget) event.preventDefault();
      }}
    >
      {annotations.map((annotation) => (
        <TextAnnotationItem
          key={annotation.id}
          annotation={annotation}
          pageWidth={pageWidth}
          pageHeight={pageHeight}
          scale={scale}
          interactive={editMode}
          selected={editMode && annotation.id === selectedAnnotationId}
          editing={editMode && annotation.id === editingId}
          position={
            annotation.id === selectedAnnotationId ? dragPosition : null
          }
          onSelect={() => {
            onPageActivate();
            onSelect(annotation.id);
          }}
          onEdit={() => setEditingId(annotation.id)}
          onUpdate={(changes) => onUpdate(annotation.id, changes)}
          onContextMenu={(event) => openContextMenu(event, annotation)}
          onDragStart={(event, kind) =>
            handleDragStart(event, kind, annotation)
          }
          onDragMove={handleDragMove}
          onDragEnd={handleDragEnd}
        />
      ))}

      {contextMenu && menuAnnotation && (
        <div
          ref={contextMenuRef}
          className="text-annotation-context-menu"
          role="menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.preventDefault()}
        >
          {!contextMenu.editing && (
            <>
              <button
                type="button"
                className="text-context-menu-item"
                role="menuitem"
                onClick={() => {
                  onSelect(menuAnnotation.id);
                  setEditingId(menuAnnotation.id);
                  clearContextMenu();
                }}
              >
                Edit Text
              </button>
              <button
                type="button"
                className="text-context-menu-item"
                role="menuitem"
                onClick={() => duplicateAnnotation(menuAnnotation)}
              >
                <Copy size={14} />
                Duplicate
              </button>
              <div className="text-context-menu-divider" />
            </>
          )}

          {renderFormatMenuItems(menuAnnotation)}

          <div className="text-context-menu-divider" />
          <button
            type="button"
            className="text-context-menu-item danger"
            role="menuitem"
            onClick={() => {
              onDelete(menuAnnotation.id);
              onSelect(null);
              setEditingId(null);
              clearContextMenu();
            }}
          >
            <Trash2 size={14} />
            Delete Box
          </button>
        </div>
      )}
    </div>
  );
}
