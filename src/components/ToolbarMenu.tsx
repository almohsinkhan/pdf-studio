import { useEffect, useRef, useState } from "react";
import {
  Check,
  FileText,
  FolderOpen,
  Info,
  Keyboard,
  Maximize,
  Menu,
  Printer,
  RotateCw,
  Save,
  X,
} from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";

type DialogKind = "properties" | "shortcuts" | "about" | null;

interface ToolbarMenuProps {
  pdfDoc: PDFDocumentProxy | null;
  fileName: string;
  pageCount: number;
  hasFilePath: boolean;
  isFullscreen: boolean;
  continuous: boolean;
  dual: boolean;
  oddPagesLeft: boolean;
  nightMode: boolean;
  theme: "light" | "dark";
  showMinMaxButtons: boolean;
  onPrint: () => void;
  onOpenPdf: () => Promise<void>;
  onFullscreen: () => Promise<void>;
  onSaveAs: () => Promise<void>;
  onOpenContainingFolder: () => Promise<void>;
  onContinuousChange: (value: boolean) => void;
  onDualChange: (value: boolean) => void;
  onOddPagesLeftChange: (value: boolean) => void;
  onNightModeChange: (value: boolean) => void;
  onThemeChange: (theme: "light" | "dark") => void;
  onShowMinMaxButtonsChange: (value: boolean) => void;
  onRotate: () => void;
}

interface PdfProperties {
  title: string;
  author: string;
  subject: string;
}

function getMetadataValue(info: object, key: string): string {
  const value: unknown = Reflect.get(info, key);
  return typeof value === "string" && value.trim() ? value : "—";
}

export function ToolbarMenu({
  pdfDoc,
  fileName,
  pageCount,
  hasFilePath,
  isFullscreen,
  continuous,
  dual,
  oddPagesLeft,
  nightMode,
  theme,
  showMinMaxButtons,
  onPrint,
  onOpenPdf,
  onFullscreen,
  onSaveAs,
  onOpenContainingFolder,
  onContinuousChange,
  onDualChange,
  onOddPagesLeftChange,
  onNightModeChange,
  onThemeChange,
  onShowMinMaxButtonsChange,
  onRotate,
}: ToolbarMenuProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [properties, setProperties] = useState<PdfProperties | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (!open && !dialog) return;

    const closeOnOutsideClick = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !rootRef.current?.contains(event.target) &&
        !document.querySelector(".toolbar-menu-dialog")?.contains(event.target)
      ) {
        setOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        setDialog(null);
      }
    };

    document.addEventListener("pointerdown", closeOnOutsideClick);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [open, dialog]);

  const runAction = async (action: () => Promise<void>) => {
    setActionError(null);
    try {
      await action();
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "The requested action failed."
      );
    }
  };

  const showProperties = async () => {
    if (!pdfDoc) return;
    setActionError(null);
    setOpen(false);
    setProperties(null);
    setDialog("properties");
    try {
      const { info } = await pdfDoc.getMetadata();
      setProperties({
        title: getMetadataValue(info, "Title"),
        author: getMetadataValue(info, "Author"),
        subject: getMetadataValue(info, "Subject"),
      });
    } catch (error) {
      setProperties({ title: "—", author: "—", subject: "—" });
      setActionError(
        error instanceof Error
          ? error.message
          : "Could not read PDF document properties."
      );
    }
  };

  const toggle = (
    label: string,
    checked: boolean,
    onChange: (value: boolean) => void,
    disabled = false
  ) => (
    <button
      type="button"
      className="toolbar-menu-check"
      role="menuitemcheckbox"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className={`toolbar-menu-checkbox ${checked ? "checked" : ""}`}>
        {checked && <Check size={12} />}
      </span>
      <span>{label}</span>
    </button>
  );

  return (
    <div className="toolbar-menu-root" ref={rootRef}>
      <button
        type="button"
        className={`icon-btn ${open ? "active" : ""}`}
        title="Menu"
        aria-label="Open menu"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setActionError(null);
          setOpen((value) => !value);
        }}
      >
        <Menu size={16} />
      </button>

      {open && (
        <div className="toolbar-menu-popover" role="menu" aria-label="PDF Studio menu">
          <div className="toolbar-menu-icon-row">
            <button
              type="button"
              className="toolbar-menu-icon"
              role="menuitem"
              title="Print"
              aria-label="Print"
              disabled={!pdfDoc}
              onClick={() => {
                setOpen(false);
                onPrint();
              }}
            >
              <Printer size={17} />
              <span>Print</span>
            </button>
            <button
              type="button"
              className="toolbar-menu-icon"
              role="menuitem"
              title={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
              aria-label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
              onClick={() => void runAction(onFullscreen)}
            >
              <Maximize size={17} />
              <span>Fullscreen</span>
            </button>
            <button
              type="button"
              className="toolbar-menu-icon"
              role="menuitem"
              title="Save As"
              aria-label="Save As"
              disabled={!pdfDoc}
              onClick={() => void runAction(onSaveAs)}
            >
              <Save size={17} />
              <span>Save As...</span>
            </button>
          </div>

          <div className="toolbar-menu-separator" />
          <button
            type="button"
            className="toolbar-menu-item"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              void runAction(onOpenPdf);
            }}
          >
            <FolderOpen size={15} />
            <span>Open PDF...</span>
          </button>
          <button
            type="button"
            className="toolbar-menu-item"
            role="menuitem"
            disabled={!hasFilePath}
            onClick={() => void runAction(onOpenContainingFolder)}
          >
            <FolderOpen size={15} />
            <span>Open Containing Folder</span>
          </button>
          <button
            type="button"
            className="toolbar-menu-item"
            role="menuitem"
            disabled={!pdfDoc}
            onClick={() => void runAction(onSaveAs)}
          >
            <Save size={15} />
            <span>Save As...</span>
          </button>

          <div className="toolbar-menu-separator" />
          <div className="toolbar-menu-section-label">View</div>
          {toggle("Continuous", continuous, onContinuousChange)}
          {toggle("Dual", dual, onDualChange)}
          {toggle(
            "Odd Pages Left",
            oddPagesLeft,
            onOddPagesLeftChange,
            !dual
          )}
          <button
            type="button"
            className="toolbar-menu-item"
            role="menuitem"
            disabled={!pdfDoc}
            onClick={onRotate}
          >
            <RotateCw size={15} />
            <span>Rotate ↻</span>
          </button>
          {toggle("Night Mode", nightMode, onNightModeChange)}
          {toggle(
            "Light Theme",
            theme === "light",
            (enabled) => onThemeChange(enabled ? "light" : "dark")
          )}
          {toggle(
            "Show min/max buttons",
            showMinMaxButtons,
            onShowMinMaxButtonsChange
          )}

          <div className="toolbar-menu-separator" />
          <div className="toolbar-menu-section-label">PDF Studio</div>
          <button
            type="button"
            className="toolbar-menu-item"
            role="menuitem"
            disabled={!pdfDoc}
            onClick={() => void showProperties()}
          >
            <FileText size={15} />
            <span>Properties</span>
          </button>
          <button
            type="button"
            className="toolbar-menu-item"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              setActionError(null);
              setDialog("shortcuts");
            }}
          >
            <Keyboard size={15} />
            <span>Keyboard Shortcuts</span>
          </button>
          <button
            type="button"
            className="toolbar-menu-item"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              setActionError(null);
              setDialog("about");
            }}
          >
            <Info size={15} />
            <span>About PDF Studio</span>
          </button>

          {actionError && <p className="toolbar-menu-error">{actionError}</p>}
        </div>
      )}

      {dialog && (
        <div
          className="toolbar-menu-modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setDialog(null);
          }}
        >
          <section
            className="toolbar-menu-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="toolbar-menu-dialog-title"
          >
            <div className="toolbar-menu-dialog-header">
              <h2 id="toolbar-menu-dialog-title">
                {dialog === "properties"
                  ? "Properties"
                  : dialog === "shortcuts"
                    ? "Keyboard Shortcuts"
                    : "About PDF Studio"}
              </h2>
              <button
                type="button"
                className="icon-btn"
                aria-label="Close dialog"
                onClick={() => setDialog(null)}
              >
                <X size={16} />
              </button>
            </div>

            {dialog === "properties" && (
              <dl className="toolbar-menu-properties">
                <dt>File</dt>
                <dd>{fileName}</dd>
                <dt>Pages</dt>
                <dd>{pageCount}</dd>
                <dt>Title</dt>
                <dd>{properties?.title ?? "Loading..."}</dd>
                <dt>Author</dt>
                <dd>{properties?.author ?? "Loading..."}</dd>
                <dt>Subject</dt>
                <dd>{properties?.subject ?? "Loading..."}</dd>
                {actionError && (
                  <dd className="toolbar-menu-error">{actionError}</dd>
                )}
              </dl>
            )}

            {dialog === "shortcuts" && (
              <dl className="toolbar-menu-shortcuts">
                <dt>Open PDF</dt>
                <dd>Ctrl/Cmd + O</dd>
                <dt>Previous / next page</dt>
                <dd>← / →</dd>
                <dt>Zoom in / out</dt>
                <dd>Ctrl/Cmd + + / − or Ctrl/Cmd + scroll</dd>
                <dt>Reset zoom</dt>
                <dd>Ctrl/Cmd + 0</dd>
                <dt>Fullscreen</dt>
                <dd>F11</dd>
                <dt>Search</dt>
                <dd>No keyboard shortcut assigned</dd>
              </dl>
            )}

            {dialog === "about" && (
              <div className="toolbar-menu-about">
                <h3>PDF Studio <span>v0.1.0</span></h3>
                <p>Tauri v2 · React · pdfjs-dist</p>
                <p>A lightweight desktop PDF reader.</p>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
