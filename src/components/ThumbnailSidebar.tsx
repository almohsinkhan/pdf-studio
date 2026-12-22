import { useEffect, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";

interface ThumbnailItemProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  isActive: boolean;
  onSelect: (page: number) => void;
}

function ThumbnailItem({
  pdfDoc,
  pageNumber,
  isActive,
  onSelect,
}: ThumbnailItemProps) {
  const itemRef = useRef<HTMLButtonElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [rendered, setRendered] = useState(false);

  // Lazy-render the thumbnail only when visible inside the sidebar
  useEffect(() => {
    const el = itemRef.current;
    if (!el || rendered) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0].isIntersecting) return;
        observer.disconnect();

        let cancelled = false;
        pdfDoc.getPage(pageNumber).then((page) => {
          if (cancelled || !canvasRef.current) return;
          const viewport = page.getViewport({ scale: 0.25 });
          const canvas = canvasRef.current;
          const ctx = canvas.getContext("2d");
          if (!ctx) return;

          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          canvas.width = Math.floor(viewport.width * dpr);
          canvas.height = Math.floor(viewport.height * dpr);
          canvas.style.width = `${Math.floor(viewport.width)}px`;
          canvas.style.height = `${Math.floor(viewport.height)}px`;
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

          page.render({ canvas, canvasContext: ctx, viewport }).promise.then(() => {
            if (!cancelled) setRendered(true);
          });
        });

        return () => {
          cancelled = true;
        };
      },
      { rootMargin: "200px 0px 200px 0px" }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [pdfDoc, pageNumber, rendered]);

  // Keep the active thumbnail scrolled into view inside the sidebar
  useEffect(() => {
    if (isActive && itemRef.current) {
      itemRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [isActive]);

  return (
    <button
      ref={itemRef}
      className={`thumb-item ${isActive ? "active" : ""}`}
      onClick={() => onSelect(pageNumber)}
    >
      <div className="thumb-canvas-wrap">
        <canvas ref={canvasRef} />
      </div>
      <span className="thumb-label">{pageNumber}</span>
    </button>
  );
}

interface ThumbnailSidebarProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  currentPage: number;
  onSelectPage: (page: number) => void;
}

export function ThumbnailSidebar({
  pdfDoc,
  currentPage,
  onSelectPage,
}: ThumbnailSidebarProps) {
  const pages = Array.from({ length: pdfDoc.numPages }, (_, i) => i + 1);

  return (
    <aside className="thumbnail-sidebar">
      {pages.map((pageNum) => (
        <ThumbnailItem
          key={pageNum}
          pdfDoc={pdfDoc}
          pageNumber={pageNum}
          isActive={pageNum === currentPage}
          onSelect={onSelectPage}
        />
      ))}
    </aside>
  );
}