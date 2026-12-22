import { PDFDocument, rgb, degrees, StandardFonts } from "pdf-lib";
import { Annotation } from "../types/annotations";

function hexToRgb(hex: string) {
  const clean = hex.replace("#", "");
  const num = parseInt(clean, 16);
  return rgb(
    ((num >> 16) & 255) / 255,
    ((num >> 8) & 255) / 255,
    (num & 255) / 255
  );
}

export async function exportEditedPdf(
  originalBytes: Uint8Array,
  annotations: Annotation[],
  rotations: Record<number, number>,
  deletedPages: Set<number>
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.load(originalBytes);
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const pages = pdfDoc.getPages();

  // 1. Apply rotations and annotations (1-indexed page numbers)
  pages.forEach((page, idx) => {
    const pageNum = idx + 1;
    if (deletedPages.has(pageNum)) return;

    const extraRot = rotations[pageNum] || 0;
    if (extraRot !== 0) {
      const current = page.getRotation().angle;
      page.setRotation(degrees((current + extraRot) % 360));
    }

    const { width, height } = page.getSize();
    const pageAnnots = annotations.filter((a) => a.page === pageNum);

    for (const a of pageAnnots) {
      const color = hexToRgb(a.color);

      if (a.type === "highlight") {
        page.drawRectangle({
          x: a.x * width,
          y: height - (a.y + a.h) * height,
          width: a.w * width,
          height: a.h * height,
          color,
          opacity: 0.35,
        });
      } else if (a.type === "text") {
        page.drawText(a.text, {
          x: a.x * width,
          y: height - a.y * height - a.fontSize,
          size: a.fontSize,
          font,
          color,
        });
      } else if (a.type === "draw" && a.points.length > 1) {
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
  });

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