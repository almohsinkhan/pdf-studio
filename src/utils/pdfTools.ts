import {
  PDFDocument,
  StandardFonts,
  degrees,
  rgb,
} from "pdf-lib";
import { invoke } from "@tauri-apps/api/core";
import * as pdfjsLib from "pdfjs-dist";
import type { PDFDocumentProxy } from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;

export interface StudioSourceDoc {
  id: string;
  name: string;
  bytes: Uint8Array;
  pdfDoc: PDFDocumentProxy;
  password?: string;
}

export interface StudioPage {
  id: string;
  sourceId: string;
  pageIndex: number;
  rotation: number;
  selected: boolean;
  deleted: boolean;
}

export interface PdfMetadata {
  title: string;
  author: string;
  subject: string;
  keywords: string[];
  creator: string;
  producer: string;
}

function metadataText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function metadataKeywordList(value: unknown): string[] {
  const entries =
    typeof value === "string"
      ? value.split(",")
      : Array.isArray(value)
        ? value
        : [];
  return entries
    .filter((entry): entry is string => typeof entry === "string")
    .map((keyword) => keyword.trim())
    .filter(Boolean);
}

export async function readPdfMetadata(
  pdfBytes: Uint8Array
): Promise<PdfMetadata> {
  const pdf = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const rawKeywords: unknown = pdf.getKeywords();
  return {
    title: metadataText(pdf.getTitle()),
    author: metadataText(pdf.getAuthor()),
    subject: metadataText(pdf.getSubject()),
    keywords: metadataKeywordList(rawKeywords),
    creator: metadataText(pdf.getCreator()),
    producer: metadataText(pdf.getProducer()),
  };
}

export async function updatePdfMetadata(
  pdfBytes: Uint8Array,
  meta: PdfMetadata
): Promise<Uint8Array> {
  const pdf = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  pdf.setTitle(metadataText(meta.title));
  pdf.setAuthor(metadataText(meta.author));
  pdf.setSubject(metadataText(meta.subject));
  pdf.setKeywords(metadataKeywordList(meta.keywords));
  pdf.setCreator(metadataText(meta.creator));
  pdf.setProducer(metadataText(meta.producer));
  return pdf.save();
}

export async function compressPdf(
  inputBytes: Uint8Array,
  compressionLevel: number
): Promise<Uint8Array> {
  const bytes = await invoke<number[]>("compress_pdf", {
    inputBytes: Array.from(inputBytes),
    compressionLevel,
  });
  return Uint8Array.from(bytes);
}

export async function protectOrUnlockPdf(
  inputBytes: Uint8Array,
  mode: "protect" | "unlock",
  password: string
): Promise<Uint8Array> {
  const bytes = await invoke<number[]>("protect_or_unlock_pdf", {
    inputBytes: Array.from(inputBytes),
    mode,
    password,
  });
  return Uint8Array.from(bytes);
}

export async function convertOfficeToPdf(
  inputBytes: Uint8Array,
  filename: string
): Promise<Uint8Array> {
  const bytes = await invoke<number[]>("convert_office_to_pdf", {
    inputBytes: Array.from(inputBytes),
    filename,
  });
  return Uint8Array.from(bytes);
}

async function exportStudioGroups(
  sources: StudioSourceDoc[],
  pageGroups: StudioPage[][]
): Promise<Uint8Array[]> {
  const keptGroups = pageGroups.filter((group) => group.length > 0);
  if (!keptGroups.length) throw new Error("Keep at least one page.");

  const sourceDocuments = new Map<string, PDFDocument>();
  for (const source of sources) {
    if (!sourceDocuments.has(source.id)) {
      const sourceBytes = source.password !== undefined
        ? await protectOrUnlockPdf(source.bytes, "unlock", source.password)
        : source.bytes;
      sourceDocuments.set(source.id, await PDFDocument.load(sourceBytes));
    }
  }

  return Promise.all(
    keptGroups.map(async (group) => {
      const output = await PDFDocument.create();
      for (const page of group) {
        const source = sources.find((candidate) => candidate.id === page.sourceId);
        const sourceDocument = sourceDocuments.get(page.sourceId);
        if (!source || !sourceDocument) {
          throw new Error("A page references a missing source PDF.");
        }
        if (
          !Number.isInteger(page.pageIndex) ||
          page.pageIndex < 0 ||
          page.pageIndex >= sourceDocument.getPageCount()
        ) {
          throw new Error("A page references an invalid source page.");
        }
        const [copiedPage] = await output.copyPages(sourceDocument, [
          page.pageIndex,
        ]);
        const rotation = page.rotation % 360;
        if (rotation !== 0) {
          copiedPage.setRotation(
            degrees(
              ((copiedPage.getRotation().angle + rotation) % 360 + 360) % 360
            )
          );
        }
        output.addPage(copiedPage);
      }
      return output.save();
    })
  );
}

export async function exportStudioPages(
  sources: StudioSourceDoc[],
  pages: StudioPage[]
): Promise<Uint8Array> {
  const keptPages = pages.filter((page) => !page.deleted);
  const [bytes] = await exportStudioGroups(sources, [keptPages]);
  return bytes;
}

export async function exportStudioPageGroups(
  sources: StudioSourceDoc[],
  pages: StudioPage[],
  cutsAfterPageIds: ReadonlySet<string>
): Promise<Uint8Array[]> {
  const groups: StudioPage[][] = [];
  let currentGroup: StudioPage[] = [];
  for (const page of pages) {
    if (page.deleted) continue;
    currentGroup.push(page);
    if (cutsAfterPageIds.has(page.id)) {
      groups.push(currentGroup);
      currentGroup = [];
    }
  }
  if (currentGroup.length) groups.push(currentGroup);
  return exportStudioGroups(sources, groups);
}

function toRgb(hex: string) {
  const value = hex.trim().replace(/^#/, "");
  const normalized =
    value.length === 3
      ? value
          .split("")
          .map((digit) => `${digit}${digit}`)
          .join("")
      : value;
  if (!/^[\da-fA-F]{6}$/.test(normalized)) {
    throw new Error("Choose a valid six-digit hex color.");
  }
  const number = Number.parseInt(normalized, 16);
  return rgb(
    ((number >> 16) & 255) / 255,
    ((number >> 8) & 255) / 255,
    (number & 255) / 255
  );
}

export function parsePageSelection(
  pageRange: string,
  totalPages: number
): number[] {
  const entries = pageRange.split(",");
  if (!pageRange.trim() || entries.some((entry) => !entry.trim())) {
    throw new Error("Enter a page range, such as 1-3, 5.");
  }

  const selected = new Set<number>();
  const pages: number[] = [];
  for (const entry of entries) {
    const match = entry.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!match) {
      throw new Error(`Invalid page range segment: "${entry.trim()}".`);
    }
    const start = Number(match[1]);
    const end = match[2] ? Number(match[2]) : start;
    if (start > end) {
      throw new Error(`Page range "${entry.trim()}" is descending.`);
    }
    if (start < 1 || end > totalPages) {
      throw new Error(`Page numbers must be between 1 and ${totalPages}.`);
    }
    for (let page = start; page <= end; page += 1) {
      if (selected.has(page)) continue;
      selected.add(page);
      pages.push(page);
    }
  }
  if (!pages.length) throw new Error("Select at least one page.");
  return pages;
}

export function formatPageRanges(pages: Iterable<number>): string {
  const sortedPages = [...new Set(pages)]
    .filter((page) => Number.isInteger(page) && page > 0)
    .sort((left, right) => left - right);
  const ranges: string[] = [];
  for (let index = 0; index < sortedPages.length; ) {
    const start = sortedPages[index];
    let end = start;
    while (sortedPages[index + 1] === end + 1) {
      index += 1;
      end = sortedPages[index];
    }
    ranges.push(start === end ? String(start) : `${start}-${end}`);
    index += 1;
  }
  return ranges.join(", ");
}

export async function mergePdfs(files: Uint8Array[]): Promise<Uint8Array> {
  if (!files.length) throw new Error("Choose at least one PDF to merge.");
  const output = await PDFDocument.create();
  for (const bytes of files) {
    const source = await PDFDocument.load(bytes);
    const copiedPages = await output.copyPages(
      source,
      source.getPageIndices()
    );
    copiedPages.forEach((page) => output.addPage(page));
  }
  return output.save();
}

export async function splitPdf(
  pdfBytes: Uint8Array,
  pageRangeStr: string
): Promise<Uint8Array> {
  const source = await PDFDocument.load(pdfBytes);
  const pagesToCopy = parsePageSelection(pageRangeStr, source.getPageCount());
  const output = await PDFDocument.create();
  const copiedPages = await output.copyPages(
    source,
    pagesToCopy.map((page) => page - 1)
  );
  copiedPages.forEach((page) => output.addPage(page));
  return output.save();
}

export async function splitIntoRanges(
  pdfBytes: Uint8Array,
  ranges: number[][]
): Promise<Uint8Array[]> {
  if (!ranges.length || ranges.some((range) => range.length === 0)) {
    throw new Error("Choose at least one non-empty page range.");
  }
  const source = await PDFDocument.load(pdfBytes);
  const totalPages = source.getPageCount();
  for (const range of ranges) {
    const seen = new Set<number>();
    for (const page of range) {
      if (!Number.isInteger(page) || page < 1 || page > totalPages) {
        throw new Error(`Page numbers must be between 1 and ${totalPages}.`);
      }
      if (seen.has(page)) {
        throw new Error(`Page ${page} is repeated in a split range.`);
      }
      seen.add(page);
    }
  }

  return Promise.all(
    ranges.map(async (range) => {
      const output = await PDFDocument.create();
      const copiedPages = await output.copyPages(
        source,
        range.map((page) => page - 1)
      );
      copiedPages.forEach((page) => output.addPage(page));
      return output.save();
    })
  );
}

export async function splitEveryPage(
  pdfBytes: Uint8Array
): Promise<Uint8Array[]> {
  const source = await PDFDocument.load(pdfBytes);
  return splitIntoRanges(
    pdfBytes,
    source.getPageIndices().map((index) => [index + 1])
  );
}

export async function splitEqualParts(
  pdfBytes: Uint8Array,
  pagesPerPart: number
): Promise<Uint8Array[]> {
  if (!Number.isInteger(pagesPerPart) || pagesPerPart < 1) {
    throw new Error("Pages per file must be a positive whole number.");
  }
  const source = await PDFDocument.load(pdfBytes);
  const ranges: number[][] = [];
  for (let start = 1; start <= source.getPageCount(); start += pagesPerPart) {
    const range: number[] = [];
    for (
      let page = start;
      page < start + pagesPerPart && page <= source.getPageCount();
      page += 1
    ) {
      range.push(page);
    }
    ranges.push(range);
  }
  return splitIntoRanges(pdfBytes, ranges);
}

export interface WatermarkOptions {
  text: string;
  opacity: number;
  fontSize: number;
  color: string;
  angle: number;
  pages: "all" | string;
}

export async function addWatermark(
  pdfBytes: Uint8Array,
  opts: WatermarkOptions
): Promise<Uint8Array> {
  const text = opts.text.trim();
  if (!text) throw new Error("Enter watermark text.");
  if (!Number.isFinite(opts.opacity) || opts.opacity < 0 || opts.opacity > 1) {
    throw new Error("Watermark opacity must be between 0 and 1.");
  }
  if (!Number.isFinite(opts.fontSize) || opts.fontSize <= 0) {
    throw new Error("Watermark font size must be greater than zero.");
  }
  if (!Number.isFinite(opts.angle)) {
    throw new Error("Watermark angle must be a number.");
  }

  const pdfDoc = await PDFDocument.load(pdfBytes);
  const selectedPages =
    opts.pages === "all"
      ? new Set(pdfDoc.getPageIndices())
      : new Set(
          parsePageSelection(opts.pages, pdfDoc.getPageCount()).map(
            (page) => page - 1
          )
        );
  const font = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const color = toRgb(opts.color);
  const angle = degrees(opts.angle);
  const radians = (opts.angle * Math.PI) / 180;
  const textWidth = font.widthOfTextAtSize(text, opts.fontSize);
  const textHeight = opts.fontSize;
  const corners = [
    [0, 0],
    [textWidth, 0],
    [0, textHeight],
    [textWidth, textHeight],
  ].map(([x, y]) => ({
    x: x * Math.cos(radians) - y * Math.sin(radians),
    y: x * Math.sin(radians) + y * Math.cos(radians),
  }));
  const minX = Math.min(...corners.map((point) => point.x));
  const maxX = Math.max(...corners.map((point) => point.x));
  const minY = Math.min(...corners.map((point) => point.y));
  const maxY = Math.max(...corners.map((point) => point.y));

  for (const [index, page] of pdfDoc.getPages().entries()) {
    if (!selectedPages.has(index)) continue;
    const { width, height } = page.getSize();
    page.drawText(text, {
      x: width / 2 - (minX + maxX) / 2,
      y: height / 2 - (minY + maxY) / 2,
      size: opts.fontSize,
      font,
      color,
      opacity: opts.opacity,
      rotate: angle,
    });
  }
  return pdfDoc.save();
}

export async function imagesToPdf(
  images: {
    bytes: Uint8Array;
    mimeType: "image/png" | "image/jpeg";
  }[]
): Promise<Uint8Array> {
  if (!images.length) throw new Error("Choose at least one image.");
  const pdfDoc = await PDFDocument.create();
  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const margin = 36;

  for (const item of images) {
    const image =
      item.mimeType === "image/png"
        ? await pdfDoc.embedPng(item.bytes)
        : await pdfDoc.embedJpg(item.bytes);
    const maxWidth = pageWidth - margin * 2;
    const maxHeight = pageHeight - margin * 2;
    const scale = Math.min(
      maxWidth / image.width,
      maxHeight / image.height,
      1
    );
    const width = image.width * scale;
    const height = image.height * scale;
    const page = pdfDoc.addPage([pageWidth, pageHeight]);
    page.drawImage(image, {
      x: (pageWidth - width) / 2,
      y: (pageHeight - height) / 2,
      width,
      height,
    });
  }
  return pdfDoc.save();
}

export async function pdfToImages(
  pdfBytes: Uint8Array,
  format: "png" | "jpeg",
  scale: number,
  password?: string
): Promise<{ page: number; dataUrl: string }[]> {
  if (!Number.isFinite(scale) || scale <= 0 || scale > 5) {
    throw new Error("Image scale must be greater than zero and at most 5.");
  }
  const loadingTask = pdfjsLib.getDocument({
    data: Uint8Array.from(pdfBytes),
    ...(password !== undefined ? { password } : {}),
  });
  const pdf = await loadingTask.promise;
  const images: { page: number; dataUrl: string }[] = [];
  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Could not create an image canvas.");
      if (format === "jpeg") {
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
      await page.render({ canvas, canvasContext: context, viewport }).promise;
      images.push({
        page: pageNumber,
        dataUrl: canvas.toDataURL(
          format === "png" ? "image/png" : "image/jpeg",
          0.92
        ),
      });
    }
  } finally {
    await loadingTask.destroy();
  }
  return images;
}

export async function addPageNumbers(
  pdfBytes: Uint8Array,
  position:
    | "top-left"
    | "top-center"
    | "top-right"
    | "bottom-left"
    | "bottom-center"
    | "bottom-right",
  startNum: number,
  fontSize: number,
  format: "number" | "page" | "fraction" = "number",
  pageRange: "all" | string = "all"
): Promise<Uint8Array> {
  if (!Number.isInteger(startNum) || startNum < 0) {
    throw new Error("Starting page number must be a non-negative integer.");
  }
  if (!Number.isFinite(fontSize) || fontSize <= 0) {
    throw new Error("Page number font size must be greater than zero.");
  }
  const pdfDoc = await PDFDocument.load(pdfBytes);
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const totalPages = pdfDoc.getPageCount();
  const selectedPages =
    pageRange === "all"
      ? new Set(pdfDoc.getPageIndices())
      : new Set(
          parsePageSelection(pageRange, totalPages).map((page) => page - 1)
        );
  const horizontal = position.split("-")[1];
  const vertical = position.split("-")[0];
  const padding = 18;
  for (const [index, page] of pdfDoc.getPages().entries()) {
    if (!selectedPages.has(index)) continue;
    const number = startNum + index;
    const text =
      format === "page"
        ? `Page ${number}`
        : format === "fraction"
          ? `${number} / ${totalPages}`
          : String(number);
    const { width, height } = page.getSize();
    const textWidth = font.widthOfTextAtSize(text, fontSize);
    page.drawText(text, {
      x:
        horizontal === "left"
          ? padding
          : horizontal === "right"
            ? width - textWidth - padding
            : (width - textWidth) / 2,
      y: vertical === "top" ? height - fontSize - padding : padding,
      size: fontSize,
      font,
      color: rgb(0.25, 0.25, 0.25),
    });
  }
  return pdfDoc.save();
}

export async function rotatePdf(
  pdfBytes: Uint8Array,
  rotation: 90 | 180 | 270,
  pageRange: string
): Promise<Uint8Array> {
  if (![90, 180, 270].includes(rotation)) {
    throw new Error("Rotation must be 90°, 180°, or 270°.");
  }
  const pdfDoc = await PDFDocument.load(pdfBytes);
  const pageIndices =
    pageRange.trim().toLowerCase() === "all"
      ? pdfDoc.getPageIndices()
      : parsePageSelection(pageRange, pdfDoc.getPageCount()).map(
          (page) => page - 1
        );
  for (const index of pageIndices) {
    const page = pdfDoc.getPage(index);
    page.setRotation(
      degrees(((page.getRotation().angle + rotation) % 360 + 360) % 360)
    );
  }
  return pdfDoc.save();
}

export async function removePages(
  pdfBytes: Uint8Array,
  pageRange: string
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.load(pdfBytes);
  const indices = parsePageSelection(pageRange, pdfDoc.getPageCount())
    .map((page) => page - 1)
    .sort((left, right) => right - left);
  if (indices.length >= pdfDoc.getPageCount()) {
    throw new Error("At least one page must remain in the PDF.");
  }
  for (const index of indices) pdfDoc.removePage(index);
  return pdfDoc.save();
}

export async function rearrangePdfPages(
  pdfBytes: Uint8Array,
  pageOrder: number[],
  rotations: Record<number, number> = {}
): Promise<Uint8Array> {
  if (!pageOrder.length) throw new Error("Keep at least one page.");
  const source = await PDFDocument.load(pdfBytes);
  const totalPages = source.getPageCount();
  const seen = new Set<number>();
  for (const pageNumber of pageOrder) {
    if (
      !Number.isInteger(pageNumber) ||
      pageNumber < 1 ||
      pageNumber > totalPages
    ) {
      throw new Error(`Page numbers must be between 1 and ${totalPages}.`);
    }
    if (seen.has(pageNumber)) {
      throw new Error(`Page ${pageNumber} appears more than once.`);
    }
    seen.add(pageNumber);
  }

  const output = await PDFDocument.create();
  const pages = await output.copyPages(
    source,
    pageOrder.map((pageNumber) => pageNumber - 1)
  );
  pages.forEach((page, index) => {
    const extraRotation = rotations[pageOrder[index]] ?? 0;
    if (extraRotation) {
      page.setRotation(
        degrees(
          ((page.getRotation().angle + extraRotation) % 360 + 360) % 360
        )
      );
    }
    output.addPage(page);
  });
  return output.save();
}
