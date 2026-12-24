import { BookOpen, FolderOpen, Sparkles, Wrench, X } from "lucide-react";

export type AppMode = "read" | "tools";

interface NavigationSidebarProps {
  open: boolean;
  mode: AppMode;
  onClose: () => void;
  onModeChange: (mode: AppMode) => void;
  onOpenPdf: () => void;
  onAskPdf: () => void;
}

const MODES = [
  { id: "read", label: "Read", Icon: BookOpen },
  { id: "tools", label: "Tools", Icon: Wrench },
] as const;

export function NavigationSidebar({
  open,
  mode,
  onClose,
  onModeChange,
  onOpenPdf,
  onAskPdf,
}: NavigationSidebarProps) {
  const chooseMode = (nextMode: AppMode) => {
    onModeChange(nextMode);
    onClose();
  };

  return (
    <>
      {open && (
        <button
          type="button"
          className="navigation-backdrop"
          aria-label="Close navigation"
          onClick={onClose}
        />
      )}
      <aside
        className={`navigation-sidebar ${open ? "open" : ""}`}
        aria-label="Workspace navigation"
        aria-hidden={!open}
      >
        <div className="navigation-sidebar-header">
          <strong>PDF Studio</strong>
          <button type="button" aria-label="Close navigation" onClick={onClose}>
            <X size={17} />
          </button>
        </div>
        <p className="navigation-section-label">WORKSPACE</p>
        <nav className="navigation-mode-list" aria-label="Workspace modes">
          {MODES.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              className={`navigation-item ${mode === id ? "active" : ""}`}
              aria-current={mode === id ? "page" : undefined}
              tabIndex={open ? 0 : -1}
              onClick={() => chooseMode(id)}
            >
              <Icon size={17} />
              <span>{label}</span>
            </button>
          ))}
        </nav>
        <div className="navigation-divider" />
        <p className="navigation-section-label">QUICK ACTIONS</p>
        <button
          type="button"
          className="navigation-item"
          tabIndex={open ? 0 : -1}
          onClick={() => {
            onOpenPdf();
            onClose();
          }}
        >
          <FolderOpen size={17} />
          <span>Open PDF</span>
        </button>
        <button
          type="button"
          className="navigation-item"
          tabIndex={open ? 0 : -1}
          onClick={() => {
            onAskPdf();
            onClose();
          }}
        >
          <Sparkles size={17} />
          <span>Ask PDF</span>
        </button>
      </aside>
    </>
  );
}
