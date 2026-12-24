import {
  PDFDocument,
  rgb,
  degrees,
  StandardFonts,
  clip,
  endPath,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
} from "pdf-lib";
import type { Annotation, TextAnnotation } from "../types/annotations";

function hexToRgb(hex: string) {
  const clean = hex.replace("#", "");
  const num = parseInt(clean, 16);
  return rgb(
    ((num >> 16) & 255) / 255,
    ((num >> 8) & 255) / 255,
    (num & 255) / 255
  );
}

function getTextFont(annotation: TextAnnotation): StandardFonts {
  if (annotation.fontFamily === "serif") {
    if (annotation.bold && annotation.italic) {
      return StandardFonts.TimesRomanBoldItalic;
    }
    if (annotation.bold) return StandardFonts.TimesRomanBold;
    if (annotation.italic) return StandardFonts.TimesRomanItalic;
    return StandardFonts.TimesRoman;
  }
  if (annotation.fontFamily === "mono") {
    if (annotation.bold && annotation.italic) {
      return StandardFonts.CourierBoldOblique;
    }
    if (annotation.bold) return StandardFonts.CourierBold;
    if (annotation.italic) return StandardFonts.CourierOblique;
    return StandardFonts.Courier;
  }
  if (annotation.bold && annotation.italic) {
    return StandardFonts.HelveticaBoldOblique;
  }
  if (annotation.bold) return StandardFonts.HelveticaBold;
  if (annotation.italic) return StandardFonts.HelveticaOblique;
  return StandardFonts.Helvetica;
}

export async function exportEditedPdf(
  originalBytes: Uint8Array,
  annotations: Annotation[],
  rotations: Record<number, number>,
  deletedPages: Set<number>
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.load(originalBytes);
  const embeddedFonts = new Map<string, ReturnType<typeof pdfDoc.embedFont>>();
  const embeddedImages = new Map<string, ReturnType<typeof pdfDoc.embedPng>>();
  const pages = pdfDoc.getPages();

  // 1. Apply rotations and annotations (1-indexed page numbers)
  for (const [idx, page] of pages.entries()) {
    const pageNum = idx + 1;
    if (deletedPages.has(pageNum)) continue;

    const extraRot = rotations[pageNum] || 0;
    if (extraRot !== 0) {
      const current = page.getRotation().angle;
      page.setRotation(degrees((current + extraRot) % 360));
    }

    const { width, height } = page.getSize();
    const pageAnnots = annotations.filter((a) => a.page === pageNum);

    for (const a of pageAnnots) {
      if (a.type === "highlight") {
        const color = hexToRgb(a.color);
        page.drawRectangle({
          x: a.x * width,
          y: height - (a.y + a.h) * height,
          width: a.w * width,
          height: a.h * height,
          color,
          opacity: 0.35,
        });
      } else if (a.type === "text") {
        if (!a.text.trim()) continue;
        const color = hexToRgb(a.color);
        const fontName = getTextFont(a);
        let fontPromise = embeddedFonts.get(fontName);
        if (!fontPromise) {
          fontPromise = pdfDoc.embedFont(fontName);
          embeddedFonts.set(fontName, fontPromise);
        }
        const font = await fontPromise;
        const hasBounds = a.width !== undefined || a.height !== undefined;
        if (hasBounds) {
          const boxWidth = (a.width ?? 1 - a.x) * width;
          const boxHeight = (a.height ?? 1 - a.y) * height;
          page.pushOperators(
            pushGraphicsState(),
            rectangle(
              a.x * width,
              height - (a.y + (a.height ?? 1 - a.y)) * height,
              boxWidth,
              boxHeight
            ),
            clip(),
            endPath()
          );
        }
        try {
          page.drawText(a.text, {
            x: a.x * width,
            y: height - a.y * height - a.fontSize,
            size: a.fontSize,
            font,
            color,
            lineHeight: a.fontSize * 1.2,
            ...(a.width ? { maxWidth: a.width * width } : {}),
          });
          if (a.underline) {
            const textY = height - a.y * height - a.fontSize;
            const lineHeight = a.fontSize * 1.2;
            a.text.split(/\r\n|\r|\n/).forEach((line, index) => {
              if (!line) return;
              const measuredWidth = font.widthOfTextAtSize(line, a.fontSize);
              const textWidth = a.width
                ? Math.min(measuredWidth, a.width * width)
                : measuredWidth;
              if (textWidth <= 0) return;
              const baseline = textY - index * lineHeight;
              page.drawLine({
                start: { x: a.x * width, y: baseline - a.fontSize * 0.12 },
                end: {
                  x: a.x * width + textWidth,
                  y: baseline - a.fontSize * 0.12,
                },
                thickness: Math.max(0.5, a.fontSize * 0.045),
                color,
              });
            });
          }
        } finally {
          if (hasBounds) page.pushOperators(popGraphicsState());
        }
      } else if (a.type === "image") {
        let imagePromise = embeddedImages.get(a.dataUrl);
        if (!imagePromise) {
          const base64 = a.dataUrl.slice(a.dataUrl.indexOf(",") + 1);
          const bytes = Uint8Array.from(atob(base64), (char) =>
            char.charCodeAt(0)
          );
          imagePromise =
            a.mimeType === "image/png"
              ? pdfDoc.embedPng(bytes)
              : pdfDoc.embedJpg(bytes);
          embeddedImages.set(a.dataUrl, imagePromise);
        }
        const image = await imagePromise;
        page.drawImage(image, {
          x: a.x * width,
          y: height - a.y * height - a.height * height,
          width: a.width * width,
          height: a.height * height,
          opacity: a.opacity,
        });
      } else if (a.type === "draw" && a.points.length > 1) {
        const color = hexToRgb(a.color);
        for (let i = 1; i < a.points.length; i++) {
          const p1 = a.points[i - 1];
          const p2 = a.points[i];
          page.drawLine({
            start: { x: p1.x * width, y: height - p1.y * height },
            end: { x: p2.x * width, y: height - p2.y * height },
            thickness: a.lineWidth,
            color,
          });
        }
      } else if (a.type === "note") {
        const color = hexToRgb(a.color);
        page.drawRectangle({
          x: a.x * width,
          y: height - (a.y + a.h) * height,
          width: a.w * width,
          height: a.h * height,
          color,
          opacity: 0.35,
        });
      }
    }
  }

  // 2. Remove deleted pages from highest index down
  const toDelete = Array.from(deletedPages)
    .map((p) => p - 1)
    .filter((i) => i >= 0 && i < pages.length)
    .sort((a, b) => b - a);

  for (const idx of toDelete) {
    pdfDoc.removePage(idx);
  }

  return await pdfDoc.save();
}