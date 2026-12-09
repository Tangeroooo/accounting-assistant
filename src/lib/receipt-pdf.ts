import { jsPDF } from "jspdf";
import { GlobalWorkerOptions, getDocument } from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

import type { Attachment, ProjectData } from "../types";
import { accountingRegionLabel } from "./currency";
import { attachmentRenderAsset } from "./attachment-assets";
import { attachmentAbsolutePath, readAttachmentBytes } from "./desktop";
import {
  buildReceiptBookItems,
  DEFAULT_IMAGE_LAYOUT,
  OFFLINE_INSET_GUIDE_COLOR,
  exportedOfflinePlaceholderLabel,
  layoutReceiptBookItems,
  normalizeReceiptBookSideMarginMm,
  receiptBookFlowWidthMm,
  receiptAmountLabel,
} from "./receipt-book";

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const PAGE_WIDTH_MM = 210;
const PAGE_HEIGHT_MM = 297;
const DPI = 200;
const PX_PER_MM = DPI / 25.4;

const mm = (value: number) => value * PX_PER_MM;

export interface RenderedReceiptBookObject {
  canvas: HTMLCanvasElement;
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm: number;
  name: string;
  description: string;
}

export interface RenderedReceiptBookPage {
  title: string;
  objects: RenderedReceiptBookObject[];
}

function createPageCanvas() {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(mm(PAGE_WIDTH_MM));
  canvas.height = Math.round(mm(PAGE_HEIGHT_MM));
  return canvas;
}

function drawPageHeader(context: CanvasRenderingContext2D, project: ProjectData) {
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, mm(PAGE_WIDTH_MM), mm(PAGE_HEIGHT_MM));
  context.fillStyle = "#111827";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.font = `700 ${Math.round(mm(5))}px -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif`;
  context.fillText(`${project.meta.community || "○○○"} 공동체 - ${accountingRegionLabel(project)} ${project.meta.teamName || "○○○팀"} - 영수증철`, mm(PAGE_WIDTH_MM / 2), mm(12));
}

async function renderPdfFirstPage(bytes: Uint8Array) {
  const pdfDocument = await getDocument({ data: bytes }).promise;
  const page = await pdfDocument.getPage(1);
  const initial = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(2.5, 1800 / initial.width) });
  const canvas = window.document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("PDF 증빙을 그릴 수 없습니다.");
  await page.render({ canvas, canvasContext: context, viewport }).promise;
  return canvas;
}

async function renderImage(bytes: Uint8Array, mimeType: string) {
  const blob = new Blob([bytes as BlobPart], { type: mimeType });
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("영수증 이미지를 그릴 수 없습니다.");
    context.drawImage(image, 0, 0);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function renderAttachment(project: ProjectData, attachment: Attachment) {
  if (!project.projectDirectory) throw new Error("프로젝트 작업 폴더가 없어 첨부파일을 읽을 수 없습니다.");
  const asset = attachmentRenderAsset(attachment);
  const bytes = await readAttachmentBytes(attachmentAbsolutePath(project.projectDirectory, asset.relativePath), false);
  return asset.mimeType === "application/pdf"
    ? renderPdfFirstPage(bytes)
    : renderImage(bytes, asset.mimeType);
}

function drawPlacedImage(
  context: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  bounds: { x: number; y: number; width: number; height: number },
  attachment: Attachment,
) {
  const layout = { ...DEFAULT_IMAGE_LAYOUT, ...attachment.layout };
  const rotation = layout.rotation * Math.PI / 180;
  const fittedWidth = Math.abs(source.width * Math.cos(rotation)) + Math.abs(source.height * Math.sin(rotation));
  const fittedHeight = Math.abs(source.width * Math.sin(rotation)) + Math.abs(source.height * Math.cos(rotation));
  const horizontalScale = bounds.width / fittedWidth;
  const verticalScale = bounds.height / fittedHeight;
  const baseScale = layout.fit === "cover"
    ? Math.max(horizontalScale, verticalScale)
    : Math.min(horizontalScale, verticalScale);
  const width = source.width * baseScale * layout.scale;
  const height = source.height * baseScale * layout.scale;
  const centerX = bounds.x + bounds.width / 2 + bounds.width * layout.offsetX / 100;
  const centerY = bounds.y + bounds.height / 2 + bounds.height * layout.offsetY / 100;
  context.save();
  context.beginPath();
  context.rect(bounds.x, bounds.y, bounds.width, bounds.height);
  context.clip();
  context.translate(centerX, centerY);
  context.rotate(layout.rotation * Math.PI / 180);
  context.drawImage(source, -width / 2, -height / 2, width, height);
  context.restore();
}

function drawOfflinePlaceholder(
  context: CanvasRenderingContext2D,
  bounds: { x: number; y: number; width: number; height: number },
  label: string,
  amountLabel?: string,
) {
  const width = mm(32);
  const height = mm(17);
  const x = bounds.x + (bounds.width - width) / 2;
  const y = bounds.y + (bounds.height - height) / 2;
  context.save();
  const inset = mm(10);
  if (bounds.width > inset * 2 && bounds.height > inset * 2) {
    context.strokeStyle = OFFLINE_INSET_GUIDE_COLOR;
    context.lineWidth = Math.max(1, mm(0.25));
    context.setLineDash([mm(5), mm(3)]);
    context.strokeRect(
      bounds.x + inset,
      bounds.y + inset,
      bounds.width - inset * 2,
      bounds.height - inset * 2,
    );
  }
  context.strokeStyle = "#9ca3af";
  context.lineWidth = Math.max(1, mm(0.2));
  context.setLineDash([mm(1.2), mm(1.2)]);
  context.strokeRect(x, y, width, height);
  context.setLineDash([]);
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillStyle = "#4b5563";
  context.font = `700 ${Math.round(mm(2.2))}px -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif`;
  context.fillText(label, x + width / 2, y + mm(amountLabel ? 4.7 : 6.2), width - mm(2));
  if (amountLabel) {
    context.fillStyle = "#4b5563";
    context.font = `700 ${Math.round(mm(1.75))}px -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif`;
    context.fillText(amountLabel, x + width / 2, y + mm(8.7), width - mm(2));
  }
  context.fillStyle = "#7c8592";
  context.font = `500 ${Math.round(mm(1.55))}px -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif`;
  context.fillText("실물을 중앙에 붙이세요", x + width / 2, y + mm(amountLabel ? 12.7 : 11), width - mm(2));
  context.restore();
}

function createObjectCanvas(widthMm: number, heightMm: number) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(mm(widthMm)));
  canvas.height = Math.max(1, Math.round(mm(heightMm)));
  return canvas;
}

export async function renderReceiptBookObjectPages(project: ProjectData): Promise<RenderedReceiptBookPage[]> {
  const items = buildReceiptBookItems(project);
  const renderedAttachments = new Map<string, HTMLCanvasElement>();
  const measuredAspectRatios = new Map<string, number>();
  for (const item of items) {
    if (!item.attachment || renderedAttachments.has(item.attachment.id)) continue;
    const rendered = await renderAttachment(project, item.attachment);
    renderedAttachments.set(item.attachment.id, rendered);
    measuredAspectRatios.set(item.attachment.id, rendered.width / rendered.height);
  }
  const sideMarginMm = normalizeReceiptBookSideMarginMm(project.receiptBookSideMarginMm);
  const pages = layoutReceiptBookItems(items, measuredAspectRatios, receiptBookFlowWidthMm(sideMarginMm));
  if (pages.length === 0) throw new Error("내보낼 영수증이 없습니다.");
  const title = `${project.meta.community || "○○○"} 공동체 - ${accountingRegionLabel(project)} ${project.meta.teamName || "○○○팀"} - 영수증철`;

  return pages.map((placements) => ({
    title,
    objects: placements.flatMap<RenderedReceiptBookObject>((placement) => {
      const { item } = placement;
      const objectCanvas = createObjectCanvas(placement.widthMm, placement.heightMm);
      const context = objectCanvas.getContext("2d");
      if (!context) throw new Error("영수증철 개체를 만들 수 없습니다.");
      const bounds = { x: 0, y: 0, width: objectCanvas.width, height: objectCanvas.height };
      if (item.offlineHolder) {
        drawOfflinePlaceholder(context, bounds, exportedOfflinePlaceholderLabel(item), receiptAmountLabel(item));
      } else if (item.attachment) {
        const rendered = renderedAttachments.get(item.attachment.id);
        if (!rendered) return [];
        drawPlacedImage(context, rendered, bounds, item.attachment);
      } else {
        return [];
      }
      return [{
        canvas: objectCanvas,
        xMm: sideMarginMm + placement.xMm,
        yMm: 25 + placement.yMm,
        widthMm: placement.widthMm,
        heightMm: placement.heightMm,
        name: item.attachment?.originalName ?? exportedOfflinePlaceholderLabel(item),
        description: item.attachment?.originalName ?? `${exportedOfflinePlaceholderLabel(item)} 실물 영수증 부착 영역`,
      }];
    }),
  }));
}

export async function renderReceiptBookPageCanvases(project: ProjectData) {
  const pages = await renderReceiptBookObjectPages(project);
  const pageCanvases: HTMLCanvasElement[] = [];

  for (const page of pages) {
    const canvas = createPageCanvas();
    const context = canvas.getContext("2d");
    if (!context) throw new Error("영수증철 페이지를 만들 수 없습니다.");
    drawPageHeader(context, project);
    for (const object of page.objects) {
      context.drawImage(object.canvas, mm(object.xMm), mm(object.yMm), mm(object.widthMm), mm(object.heightMm));
    }
    pageCanvases.push(canvas);
  }

  return pageCanvases;
}

export async function createReceiptBookPdf(project: ProjectData) {
  const pageCanvases = await renderReceiptBookPageCanvases(project);
  const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4", compress: true });
  pageCanvases.forEach((canvas, index) => {
    if (index > 0) pdf.addPage("a4", "portrait");
    pdf.addImage(canvas.toDataURL("image/jpeg", 0.94), "JPEG", 0, 0, PAGE_WIDTH_MM, PAGE_HEIGHT_MM, undefined, "FAST");
  });
  return new Uint8Array(pdf.output("arraybuffer"));
}
