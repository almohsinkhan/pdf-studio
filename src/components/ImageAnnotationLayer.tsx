import { useEffect, useRef, useState } from "react";
import { Copy, Trash2 } from "lucide-react";
import type { ImageAnnotation } from "../types/annotations";
import type { EditTool } from "./EditToolbar";

export type ImageAnnotationChanges = Partial<
  Pick<
    ImageAnnotation,
    "x" | "y" | "width" | "height" | "opacity" | "dataUrl" | "mimeType"
  >
>;

interface ImageAnnotationLayerProps {
  pageNumber: number;
  pageWidth: number;
  pageHeight: number;
  annotations: ImageAnnotation[];
  editMode: boolean;
  activeTool: EditTool;
  selectedAnnotationId: string | null;
  onSelect: (id: string | null) => void;
  onUpdate: (id: string, changes: ImageAnnotationChanges) => void;
  onDelete: (id: string) => void;
  onDuplicate: (annotation: ImageAnnotation) => void;
  onChangeOrder: (id: string, toFront: boolean) => void;
}

interface DragState {
  pointerId: number;
  kind: "move" | "resize";
  startClientX: number;
  startClientY: number;
  startX: number;
  startY: number;
  startWidth: number;
  startHeight: number;
  aspectRatio: number;
}

interface ContextMenuState {
  annotationId: string;
  x: number;
  y: number;
}

interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface CropDragState {
  pointerId: number;
  kind: "move" | "nw" | "ne" | "sw" | "se";
  startClientX: number;
  startClientY: number;
  startCrop: CropRect;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

export function ImageAnnotationLayer({
  pageNumber,
  pageWidth,
  pageHeight,
  annotations,
  editMode,
  activeTool,
  selectedAnnotationId,
  onSelect,
  onUpdate,
  onDelete,
  onDuplicate,
  onChangeOrder,
}: ImageAnnotationLayerProps) {
  const [dragPosition, setDragPosition] = useState<
    ImageAnnotationChanges | null
  >(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [cropAnnotationId, setCropAnnotationId] = useState<string | null>(null);
  const [cropRect, setCropRect] = useState<CropRect>({
    x: 0,
    y: 0,
    width: 1,
    height: 1,
  });
  const dragRef = useRef<DragState | null>(null);
  const cropDragRef = useRef<CropDragState | null>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const selected = annotations.find(
    (annotation) => annotation.id === selectedAnnotationId
  );
  const menuAnnotation = contextMenu
    ? annotations.find(
        (annotation) => annotation.id === contextMenu.annotationId
      )
    : undefined;

  useEffect(() => {
    if (!cropAnnotationId) return;
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setCropAnnotationId(null);
      setCropRect({ x: 0, y: 0, width: 1, height: 1 });
    };
    window.addEventListener("keydown", cancelOnEscape, true);
    return () => window.removeEventListener("keydown", cancelOnEscape, true);
  }, [cropAnnotationId]);

  useEffect(() => {
    if (
      cropAnnotationId &&
      (!editMode ||
        selectedAnnotationId !== cropAnnotationId ||
        !annotations.some((annotation) => annotation.id === cropAnnotationId))
    ) {
      setCropAnnotationId(null);
      setCropRect({ x: 0, y: 0, width: 1, height: 1 });
    }
  }, [annotations, cropAnnotationId, editMode, selectedAnnotationId]);

  useEffect(() => {
    if (!selected || !editMode) return;
    const deselectOnOutsidePointer = (event: PointerEvent) => {
      if (!(event.target instanceof Element)) return;
      if (
        event.target.closest<HTMLElement>("[data-image-annotation-id]")
          ?.dataset.imageAnnotationId === selected.id ||
        event.target.closest(
          ".image-annotation-context-menu, .image-crop-controls"
        )
      ) {
        return;
      }
      onSelect(null);
      setCropAnnotationId(null);
      setDragPosition(null);
    };
    document.addEventListener("pointerdown", deselectOnOutsidePointer, true);
    return () =>
      document.removeEventListener(
        "pointerdown",
        deselectOnOutsidePointer,
        true
      );
  }, [editMode, onSelect, selected]);

  useEffect(() => {
    if (!selected || !editMode) return;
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
      onDelete(selected.id);
      onSelect(null);
    };
    window.addEventListener("keydown", removeSelectedOnKey);
    return () => window.removeEventListener("keydown", removeSelectedOnKey);
  }, [editMode, onDelete, onSelect, selected]);

  useEffect(() => {
    if (!contextMenu) return;
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !contextMenuRef.current?.contains(event.target)
      ) {
        setContextMenu(null);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setContextMenu(null);
    };
    const closeOnScroll = () => setContextMenu(null);
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    document.addEventListener("keydown", closeOnEscape, true);
    window.addEventListener("scroll", closeOnScroll, true);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer);
      document.removeEventListener("keydown", closeOnEscape, true);
      window.removeEventListener("scroll", closeOnScroll, true);
    };
  }, [contextMenu]);

  const startDrag = (
    event: React.PointerEvent<HTMLDivElement>,
    annotation: ImageAnnotation
  ) => {
    if (!editMode || !pageWidth || !pageHeight) return;
    if (cropAnnotationId === annotation.id) return;
    if (cropAnnotationId) setCropAnnotationId(null);
    event.preventDefault();
    event.stopPropagation();
    onSelect(annotation.id);
    const image = event.currentTarget.querySelector("img");
    const aspectRatio =
      image?.naturalWidth && image.naturalHeight
        ? image.naturalWidth / image.naturalHeight
        : (annotation.width * pageWidth) / (annotation.height * pageHeight);
    dragRef.current = {
      pointerId: event.pointerId,
      kind:
        event.target instanceof Element &&
        event.target.closest(".image-annotation-resize-handle")
          ? "resize"
          : "move",
      startClientX: event.clientX,
      startClientY: event.clientY,
      startX: annotation.x,
      startY: annotation.y,
      startWidth: annotation.width,
      startHeight: annotation.height,
      aspectRatio,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.kind === "move") {
      setDragPosition({
        x: clamp(
          drag.startX + (event.clientX - drag.startClientX) / pageWidth,
          0,
          1 - drag.startWidth
        ),
        y: clamp(
          drag.startY + (event.clientY - drag.startClientY) / pageHeight,
          0,
          1 - drag.startHeight
        ),
      });
      return;
    }

    const deltaX = (event.clientX - drag.startClientX) / pageWidth;
    const deltaY =
      ((event.clientY - drag.startClientY) / pageHeight) *
      (pageHeight / pageWidth) *
      drag.aspectRatio;
    const maxWidth = Math.min(
      1 - drag.startX,
      ((1 - drag.startY) * pageHeight * drag.aspectRatio) / pageWidth
    );
    if (event.shiftKey) {
      setDragPosition({
        width: clamp(
          drag.startWidth + deltaX,
          Math.min(0.035, maxWidth),
          maxWidth
        ),
        height: clamp(
          drag.startHeight + (event.clientY - drag.startClientY) / pageHeight,
          0.025,
          1 - drag.startY
        ),
      });
      return;
    }

    const widthDelta = Math.abs(deltaX) > Math.abs(deltaY) ? deltaX : deltaY;
    const width = clamp(
      drag.startWidth + widthDelta,
      Math.min(0.035, maxWidth),
      maxWidth
    );
    setDragPosition({
      width,
      height: (width * pageWidth) / (drag.aspectRatio * pageHeight),
    });
  };

  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (selected && dragPosition) onUpdate(selected.id, dragPosition);
    dragRef.current = null;
    setDragPosition(null);
  };

  const startCropDrag = (
    event: React.PointerEvent<HTMLElement>,
    kind: CropDragState["kind"]
  ) => {
    event.preventDefault();
    event.stopPropagation();
    cropDragRef.current = {
      pointerId: event.pointerId,
      kind,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startCrop: cropRect,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveCropDrag = (event: React.PointerEvent<HTMLElement>) => {
    const drag = cropDragRef.current;
    const annotation = annotations.find(
      (item) => item.id === cropAnnotationId
    );
    if (!drag || drag.pointerId !== event.pointerId || !annotation) return;
    const boxWidth = annotation.width * pageWidth;
    const boxHeight = annotation.height * pageHeight;
    if (!boxWidth || !boxHeight) return;
    const dx = (event.clientX - drag.startClientX) / boxWidth;
    const dy = (event.clientY - drag.startClientY) / boxHeight;
    const start = drag.startCrop;
    if (drag.kind === "move") {
      setCropRect({
        ...start,
        x: clamp(start.x + dx, 0, 1 - start.width),
        y: clamp(start.y + dy, 0, 1 - start.height),
      });
      return;
    }

    const minSize = 0.04;
    const left = drag.kind.endsWith("w");
    const top = drag.kind.startsWith("n");
    const rightEdge = start.x + start.width;
    const bottomEdge = start.y + start.height;
    const x = left
      ? clamp(start.x + dx, 0, rightEdge - minSize)
      : start.x;
    const y = top
      ? clamp(start.y + dy, 0, bottomEdge - minSize)
      : start.y;
    const width = left
      ? rightEdge - x
      : clamp(start.width + dx, minSize, 1 - start.x);
    const height = top
      ? bottomEdge - y
      : clamp(start.height + dy, minSize, 1 - start.y);
    setCropRect({ x, y, width, height });
  };

  const endCropDrag = (event: React.PointerEvent<HTMLElement>) => {
    if (cropDragRef.current?.pointerId !== event.pointerId) return;
    cropDragRef.current = null;
  };

  const applyCrop = async (annotation: ImageAnnotation) => {
    try {
      const response = await fetch(annotation.dataUrl);
      if (!response.ok) throw new Error("Could not read the selected image.");
      const bitmap = await createImageBitmap(await response.blob());
      const sourceX = Math.round(cropRect.x * bitmap.width);
      const sourceY = Math.round(cropRect.y * bitmap.height);
      const sourceWidth = Math.max(
        1,
        Math.min(
          bitmap.width - sourceX,
          Math.round(cropRect.width * bitmap.width)
        )
      );
      const sourceHeight = Math.max(
        1,
        Math.min(
          bitmap.height - sourceY,
          Math.round(cropRect.height * bitmap.height)
        )
      );
      const canvas = document.createElement("canvas");
      canvas.width = sourceWidth;
      canvas.height = sourceHeight;
      let dataUrl: string;
      try {
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Could not prepare the cropped image.");
        context.drawImage(
          bitmap,
          sourceX,
          sourceY,
          sourceWidth,
          sourceHeight,
          0,
          0,
          sourceWidth,
          sourceHeight
        );
        dataUrl = canvas.toDataURL("image/png");
      } finally {
        bitmap.close();
      }
      onUpdate(annotation.id, {
        x: annotation.x + cropRect.x * annotation.width,
        y: annotation.y + cropRect.y * annotation.height,
        width: annotation.width * cropRect.width,
        height: annotation.height * cropRect.height,
        dataUrl,
        mimeType: "image/png",
      });
      setCropAnnotationId(null);
      setCropRect({ x: 0, y: 0, width: 1, height: 1 });
    } catch (error) {
      console.error("Failed to crop image annotation:", error);
    }
  };

  const openContextMenu = (
    event: React.MouseEvent<HTMLDivElement>,
    annotation: ImageAnnotation
  ) => {
    event.preventDefault();
    event.stopPropagation();
    onSelect(annotation.id);
    if (cropAnnotationId !== annotation.id) {
      setCropAnnotationId(null);
    }
    const menuWidth = 210;
    const menuHeight = 250;
    setContextMenu({
      annotationId: annotation.id,
      x: Math.max(8, Math.min(event.clientX, window.innerWidth - menuWidth - 8)),
      y: Math.max(
        8,
        Math.min(event.clientY, window.innerHeight - menuHeight - 8)
      ),
    });
  };

  const layerEnabled =
    editMode && (activeTool === "image" || Boolean(selected));

  return (
    <div
      className="image-annotation-layer"
      style={{ pointerEvents: layerEnabled ? "auto" : "none" }}
      data-image-page={pageNumber}
      onContextMenu={(event) => {
        if (event.target === event.currentTarget) event.preventDefault();
      }}
    >
      {annotations.map((annotation) => {
        const isSelected =
          editMode && annotation.id === selectedAnnotationId;
        const cropping = cropAnnotationId === annotation.id;
        const position = isSelected ? dragPosition : null;
        return (
          <div
            key={annotation.id}
            className={`image-annotation-box ${isSelected ? "selected" : ""}`}
            data-image-annotation-id={annotation.id}
            style={{
              left: `${(position?.x ?? annotation.x) * 100}%`,
              top: `${(position?.y ?? annotation.y) * 100}%`,
              width: `${(position?.width ?? annotation.width) * 100}%`,
              height: `${(position?.height ?? annotation.height) * 100}%`,
              opacity: annotation.opacity,
              pointerEvents: editMode ? "auto" : "none",
            }}
            onClick={(event) => {
              event.stopPropagation();
              onSelect(annotation.id);
            }}
            onPointerDown={(event) => startDrag(event, annotation)}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onContextMenu={(event) => openContextMenu(event, annotation)}
          >
            <img src={annotation.dataUrl} alt="" draggable={false} />
            {cropping && (
              <>
                <div
                  className="image-crop-shade"
                  style={{
                    left: 0,
                    top: 0,
                    width: "100%",
                    height: `${cropRect.y * 100}%`,
                  }}
                />
                <div
                  className="image-crop-shade"
                  style={{
                    left: 0,
                    top: `${cropRect.y * 100}%`,
                    width: `${cropRect.x * 100}%`,
                    height: `${cropRect.height * 100}%`,
                  }}
                />
                <div
                  className="image-crop-shade"
                  style={{
                    left: `${(cropRect.x + cropRect.width) * 100}%`,
                    top: `${cropRect.y * 100}%`,
                    width: `${(1 - cropRect.x - cropRect.width) * 100}%`,
                    height: `${cropRect.height * 100}%`,
                  }}
                />
                <div
                  className="image-crop-shade"
                  style={{
                    left: 0,
                    top: `${(cropRect.y + cropRect.height) * 100}%`,
                    width: "100%",
                    height: `${(1 - cropRect.y - cropRect.height) * 100}%`,
                  }}
                />
                <div
                  className="image-crop-selection"
                  style={{
                    left: `${cropRect.x * 100}%`,
                    top: `${cropRect.y * 100}%`,
                    width: `${cropRect.width * 100}%`,
                    height: `${cropRect.height * 100}%`,
                  }}
                  onPointerDown={(event) => startCropDrag(event, "move")}
                  onPointerMove={moveCropDrag}
                  onPointerUp={endCropDrag}
                  onPointerCancel={endCropDrag}
                >
                  {(["nw", "ne", "sw", "se"] as const).map((corner) => (
                    <button
                      key={corner}
                      type="button"
                      className={`image-crop-handle ${corner}`}
                      aria-label={`Adjust ${corner} crop corner`}
                      onPointerDown={(event) =>
                        startCropDrag(event, corner)
                      }
                      onPointerMove={moveCropDrag}
                      onPointerUp={endCropDrag}
                      onPointerCancel={endCropDrag}
                    />
                  ))}
                </div>
                <div
                  className="image-crop-controls"
                  onPointerDown={(event) => event.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => void applyCrop(annotation)}
                  >
                    Apply Crop
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCropAnnotationId(null);
                      setCropRect({ x: 0, y: 0, width: 1, height: 1 });
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </>
            )}
            {isSelected && (
              <button
                type="button"
                className="image-annotation-resize-handle"
                aria-label="Resize image annotation"
                title="Drag to resize; hold Shift for free resize"
                onClick={(event) => event.stopPropagation()}
              />
            )}
          </div>
        );
      })}

      {contextMenu && menuAnnotation && (
        <div
          ref={contextMenuRef}
          className="text-annotation-context-menu image-annotation-context-menu"
          role="menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.preventDefault()}
        >
          <div className="image-context-opacity">
            <span>Opacity</span>
            {[1, 0.75, 0.5, 0.25].map((opacity) => (
              <button
                key={opacity}
                type="button"
                className={menuAnnotation.opacity === opacity ? "active" : ""}
                role="menuitem"
                onClick={() => onUpdate(menuAnnotation.id, { opacity })}
              >
                {Math.round(opacity * 100)}%
              </button>
            ))}
          </div>
          <button
            type="button"
            className="text-context-menu-item"
            role="menuitem"
            onClick={() => {
              setCropAnnotationId(menuAnnotation.id);
              setCropRect({ x: 0, y: 0, width: 1, height: 1 });
              setContextMenu(null);
            }}
          >
            Crop Image
          </button>
          <button
            type="button"
            className="text-context-menu-item"
            role="menuitem"
            onClick={() => {
              onDuplicate(menuAnnotation);
              setContextMenu(null);
            }}
          >
            <Copy size={14} />
            Duplicate
          </button>
          <button
            type="button"
            className="text-context-menu-item"
            role="menuitem"
            onClick={() => {
              onChangeOrder(menuAnnotation.id, true);
              setContextMenu(null);
            }}
          >
            Bring to Front
          </button>
          <button
            type="button"
            className="text-context-menu-item"
            role="menuitem"
            onClick={() => {
              onChangeOrder(menuAnnotation.id, false);
              setContextMenu(null);
            }}
          >
            Send to Back
          </button>
          <div className="text-context-menu-divider" />
          <button
            type="button"
            className="text-context-menu-item danger"
            role="menuitem"
            onClick={() => {
              onDelete(menuAnnotation.id);
              onSelect(null);
              setContextMenu(null);
            }}
          >
            <Trash2 size={14} />
            Delete Image
          </button>
        </div>
      )}
    </div>
  );
}
