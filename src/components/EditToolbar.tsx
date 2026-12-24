import {
  MousePointer2,
  Highlighter,
  Type,
  PenTool,
  Image as ImageIcon,
  Eraser,
  RotateCw,
  Trash2,
  Undo2,
  Save,
} from "lucide-react";

export type EditTool = "select" | "highlight" | "text" | "draw" | "image" | "eraser";

interface EditToolbarProps {
  activeTool: EditTool;
  onSelectTool: (tool: EditTool) => void;
  onPickImage: () => void;
  color: string;
  onColorChange: (color: string) => void;
  onRotatePage: () => void;
  onDeletePage: () => void;
  onUndo: () => void;
  canUndo: boolean;
  onSave: () => void;
  isDirty: boolean;
}

const SWATCHES = ["#f6d32d", "#ff7800", "#e01b24", "#3584e4", "#2ec27e", "#1c1c1c"];

export function EditToolbar({
  activeTool,
  onSelectTool,
  onPickImage,
  color,
  onColorChange,
  onRotatePage,
  onDeletePage,
  onUndo,
  canUndo,
  onSave,
  isDirty,
}: EditToolbarProps) {
  return (
    <div className="edit-toolbar">
      {/* Drawing & Markup Tools */}
      <div className="edit-group">
        <button
          className={`tool-btn ${activeTool === "select" ? "active" : ""}`}
          title="Select / Pan"
          onClick={() => onSelectTool("select")}
        >
          <MousePointer2 size={14} />
          <span>Select</span>
        </button>

        <button
          className={`tool-btn ${activeTool === "highlight" ? "active" : ""}`}
          title="Highlight (drag over area)"
          onClick={() => onSelectTool("highlight")}
        >
          <Highlighter size={14} />
          <span>Highlight</span>
        </button>

        <button
          className={`tool-btn ${activeTool === "text" ? "active" : ""}`}
          title="Add Text (click on page)"
          onClick={() => onSelectTool("text")}
        >
          <Type size={14} />
          <span>Text</span>
        </button>

        <button
          className={`tool-btn ${activeTool === "draw" ? "active" : ""}`}
          title="Draw / Signature"
          onClick={() => onSelectTool("draw")}
        >
          <PenTool size={14} />
          <span>Draw</span>
        </button>

        <button
          className={`tool-btn ${activeTool === "eraser" ? "active" : ""}`}
          title="Erase highlight or drawing (click item to remove)"
          onClick={() => onSelectTool("eraser")}
        >
          <Eraser size={14} />
          <span>Erase</span>
        </button>

        <button
          className={`tool-btn ${activeTool === "image" ? "active" : ""}`}
          title="Insert Image"
          onClick={() => {
            onSelectTool("image");
            onPickImage();
          }}
        >
          <ImageIcon size={14} />
          <span>Image</span>
        </button>
      </div>

      <div className="edit-divider" />

      {/* Color Swatches */}
      <div className="edit-group">
        {SWATCHES.map((hex) => (
          <button
            key={hex}
            className={`color-swatch ${color === hex ? "active" : ""}`}
            style={{ backgroundColor: hex }}
            title={`Color: ${hex}`}
            onClick={() => onColorChange(hex)}
          />
        ))}
      </div>

      <div className="edit-divider" />

      {/* Page Management */}
      <div className="edit-group">
        <button
          className="tool-btn"
          title="Rotate current page 90° clockwise"
          onClick={onRotatePage}
        >
          <RotateCw size={14} />
          <span>Rotate</span>
        </button>

        <button
          className="tool-btn danger"
          title="Delete current page"
          onClick={onDeletePage}
        >
          <Trash2 size={14} />
          <span>Delete Page</span>
        </button>
      </div>

      <div className="edit-spacer" />

      {/* Undo & Save */}
      <div className="edit-group">
        <button
          className="tool-btn"
          title="Undo last edit"
          onClick={onUndo}
          disabled={!canUndo}
        >
          <Undo2 size={14} />
        </button>

        <button
          className={`tool-btn save-btn ${isDirty ? "dirty" : ""}`}
          title="Save PDF"
          onClick={onSave}
        >
          <Save size={14} />
          <span>{isDirty ? "Save*" : "Save"}</span>
        </button>
      </div>
    </div>
  );
}