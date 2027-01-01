import { memo, useEffect, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;

export const pdfThumbnailCache = new Map<string, string>();
const pdfDocumentKeys = new WeakMap<Uint8Array, string>();
let nextPdfDocumentKey = 1;
const pdfThumbnailAspectRatios = new Map<string, number>();

export function getPdfCacheKey(bytes: Uint8Array): string {
  const cachedKey = pdfDocumentKeys.get(bytes);
  if (cachedKey) return cachedKey;
  const cacheKey = `pdf-${nextPdfDocumentKey++}-${bytes.byteLength}`;
  pdfDocumentKeys.set(bytes, cacheKey);
  return cacheKey;
}

export async function getFilePdfCacheKey(bytes: Uint8Array): Promise<string> {
  if (!globalThis.crypto?.subtle) return getPdfCacheKey(bytes);
  const digest = new Uint8Array(
    await globalThis.crypto.subtle.digest("SHA-256", Uint8Array.from(bytes).buffer)
  );
  return `sha256:${Array.from(digest, (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("")}`;
}

interface PdfThumbnailProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy | null;
  pdfCacheKey: string;
  pageNumber: number;
  className?: string;
  showPlaceholderPageNumber?: boolean;
  imageRotation?: number;
  cachePageIndex?: number;
}

export const PdfThumbnail = memo(function PdfThumbnail({
  pdfDoc,
  pdfCacheKey,
  pageNumber,
  className = "",
  showPlaceholderPageNumber = true,
  imageRotation = 0,
  cachePageIndex,
}: PdfThumbnailProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [image, setImage] = useState<string | null>(null);
  const [aspectRatio, setAspectRatio] = useState(0.72);
  const [renderError, setRenderError] = useState(false);
  const cacheKey = `${pdfCacheKey}:${cachePageIndex ?? pageNumber}`;

  useEffect(() => {
    let active = false;
    let disposed = false;
    let rendering = false;
    let failed = false;
    let renderTask: { cancel: () => void } | null = null;
    let observer: IntersectionObserver | null = null;
    const cachedImage = pdfThumbnailCache.get(cacheKey);
    setImage(cachedImage ?? null);
    setAspectRatio(pdfThumbnailAspectRatios.get(cacheKey) ?? 0.72);
    setRenderError(false);
    if (cachedImage || !pdfDoc || !containerRef.current) {
      return () => {
        disposed = true;
      };
    }

    const renderPage = async () => {
      if (!active || disposed || rendering || failed) return;
      rendering = true;
      let canvas: HTMLCanvasElement | null = null;
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (!active || disposed) return;
        const baseViewport = page.getViewport({ scale: 1 });
        const pageAspectRatio = baseViewport.width / baseViewport.height;
        pdfThumbnailAspectRatios.set(cacheKey, pageAspectRatio);
        setAspectRatio(pageAspectRatio);
        const scale = Math.min(0.2, 260 / baseViewport.width);
        const viewport = page.getViewport({ scale });
        canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Could not create a thumbnail canvas.");
        const task = page.render({
          canvas,
          canvasContext: context,
          viewport,
        });
        renderTask = task;
        await task.promise;
        if (!active || disposed) return;
        const dataUrl = canvas.toDataURL("image/jpeg", 0.68);
        pdfThumbnailCache.set(cacheKey, dataUrl);
        setImage(dataUrl);
      } catch (error) {
        const canceled =
          error instanceof Error &&
          (error.name === "RenderingCancelledException" ||
            error.name === "AbortException");
        if (!canceled && active && !disposed) {
          failed = true;
          setRenderError(true);
        }
      } finally {
        if (renderTask) renderTask = null;
        if (canvas) {
          canvas.width = 0;
          canvas.height = 0;
        }
        rendering = false;
        if (active && !disposed && !pdfThumbnailCache.has(cacheKey)) {
          void renderPage();
        }
      }
    };

    observer = new IntersectionObserver(
      (entries) => {
        active = entries.some((entry) => entry.isIntersecting);
        if (active) {
          void renderPage();
        } else {
          renderTask?.cancel();
          renderTask = null;
        }
      },
      { rootMargin: "150px" }
    );
    observer.observe(containerRef.current);

    return () => {
      disposed = true;
      active = false;
      observer?.disconnect();
      renderTask?.cancel();
    };
  }, [cacheKey, pdfDoc, pageNumber]);

  return (
    <div
      ref={containerRef}
      className={`pdf-thumbnail ${className}`}
      style={{ aspectRatio: String(aspectRatio) }}
      aria-label={`Page ${pageNumber} thumbnail`}
    >
      {image ? (
        <img
          src={image}
          alt=""
          draggable={false}
          style={{ transform: `rotate(${imageRotation}deg)` }}
        />
      ) : (
        <span className="pdf-thumbnail-placeholder">
          {renderError
            ? "Preview unavailable"
            : showPlaceholderPageNumber
              ? pageNumber
              : ""}
        </span>
      )}
    </div>
  );
});

export function usePdfDocument(bytes: Uint8Array | null, password?: string) {
  const [documentState, setDocumentState] = useState<{
    bytes: Uint8Array | null;
    password?: string;
    pdfDoc: pdfjsLib.PDFDocumentProxy | null;
    loading: boolean;
    error: string | null;
  }>({ bytes: null, password: undefined, pdfDoc: null, loading: false, error: null });

  useEffect(() => {
    let active = true;
    setDocumentState({
      bytes,
      password,
      pdfDoc: null,
      loading: !!bytes,
      error: null,
    });
    if (!bytes) {
      return () => {
        active = false;
      };
    }

    const loadingTask = pdfjsLib.getDocument({
      data: bytes.slice(),
      ...(password !== undefined ? { password } : {}),
    });
    void loadingTask.promise
      .then((document) => {
        if (active) {
          setDocumentState({
            bytes,
            password,
            pdfDoc: document,
            loading: false,
            error: null,
          });
        }
      })
      .catch((cause: unknown) => {
        if (active) {
          setDocumentState({
            bytes,
            password,
            pdfDoc: null,
            loading: false,
            error:
              cause instanceof Error
                ? cause.message
                : "Could not load this PDF.",
          });
        }
      });

    return () => {
      active = false;
      void loadingTask.destroy().catch(() => undefined);
    };
  }, [bytes, password]);

  if (documentState.bytes === bytes && documentState.password === password) {
    return documentState;
  }
  return {
    bytes,
    password,
    pdfDoc: null,
    loading: !!bytes,
    error: null,
  };
}
