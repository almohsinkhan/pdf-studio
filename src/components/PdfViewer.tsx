import { useEffect, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;

interface PdfPageProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  onVisible: (pageNumber: number) => void;
  registerRef: (pageNumber: number, el: HTMLDivElement | null) => void;
}

function PdfPage({
  pdfDoc,
  pageNumber,
  scale,
  onVisible,
  registerRef,
}: PdfPageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null);

  const [baseSize, setBaseSize] = useState<{ width: number; height: number } | null>(null);
  const [shouldRender, setShouldRender] = useState(false);
  const renderedScaleRef = useRef<number | null>(null);

  useEffect(() => {
    registerRef(pageNumber, containerRef.current);
    return () => registerRef(pageNumber, null);
  }, [pageNumber, registerRef]);

  // Fetch page dimensions once so layout & placeholders never jump
  useEffect(() => {
    let cancelled = false;
    pdfDoc.getPage(pageNumber).then((page) => {
      if (cancelled) return;
      const vp = page.getViewport({ scale: 1 });
      setBaseSize({ width: vp.width, height: vp.height });
    });
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, pageNumber]);

  // Only render pages near the viewport (saves CPU & RAM during zoom)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const nearObserver = new IntersectionObserver(
      (entries) => {
        setShouldRender(entries[0].isIntersecting);
      },
      { rootMargin: "600px 0px 600px 0px", threshold: 0 }
    );

    const activeObserver = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          onVisible(pageNumber);
        }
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

  // Render at crisp resolution when visible & scale changed
  useEffect(() => {
    if (!shouldRender || renderedScaleRef.current === scale) return;
    let cancelled = false;

    const timer = window.setTimeout(async () => {
      const page = await pdfDoc.getPage(pageNumber);
      if (cancelled || !canvasRef.current) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = page.getViewport({ scale });
      const canvas = canvasRef.current;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      if (renderTaskRef.current) {
        renderTaskRef.current.cancel();
      }

      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const task = page.render({ canvas, canvasContext: ctx, viewport });
      renderTaskRef.current = task;

      try {
        await task.promise;
        renderedScaleRef.current = scale;
      } catch (err: unknown) {
        if ((err as { name?: string })?.name !== "RenderingCancelledException") {
          console.error(`Error rendering page ${pageNumber}:`, err);
        }
      }
    }, 60); // tiny debounce makes rapid zoom changes snappy

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      renderTaskRef.current?.cancel();
    };
  }, [pdfDoc, pageNumber, scale, shouldRender]);

  const width = baseSize ? Math.floor(baseSize.width * scale) : undefined;
  const height = baseSize ? Math.floor(baseSize.height * scale) : undefined;

  return (
    <div
      ref={containerRef}
      className="pdf-page-wrapper"
      data-page={pageNumber}
      style={{ width, height }}
    >
      <canvas
        ref={canvasRef}
        style={{ width: "100%", height: "100%", display: "block" }}
      />
    </div>
  );
}

interface PdfViewerProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  scale: number;
  onPageChange: (page: number) => void;
  pageRefs: React.MutableRefObject<Map<number, HTMLDivElement>>;
}

export function PdfViewer({
  pdfDoc,
  scale,
  onPageChange,
  pageRefs,
}: PdfViewerProps) {
  const pages = Array.from({ length: pdfDoc.numPages }, (_, i) => i + 1);

  const registerRef = (pageNumber: number, el: HTMLDivElement | null) => {
    if (el) {
      pageRefs.current.set(pageNumber, el);
    } else {
      pageRefs.current.delete(pageNumber);
    }
  };

  return (
    <>
      {pages.map((pageNum) => (
        <PdfPage
          key={pageNum}
          pdfDoc={pdfDoc}
          pageNumber={pageNum}
          scale={scale}
          onVisible={onPageChange}
          registerRef={registerRef}
        />
      ))}
    </>
  );
}