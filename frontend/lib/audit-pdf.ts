import type { AuditLog } from "@/lib/types";
import { plain } from "@/lib/pdf-text";

/**
 * Builds a PDF snapshot of the audit ledger.
 *
 * The file is rendered in the browser from the rows the API returned for the
 * current filter, so it cannot claim more than the ledger stored. It is a
 * readable record, not a signed export: the hash chain is described, and the
 * reader is told that integrity is proven by "Verify chain" in the app rather
 * than by this file.
 */

const PAGE = { width: 841.89, height: 595.28, margin: 36 };
const CONTENT = PAGE.width - PAGE.margin * 2;

const INK = [0.1, 0.11, 0.1] as const;
const MUTED = [0.36, 0.38, 0.35] as const;
const FAINT = [0.54, 0.56, 0.53] as const;
const ACCENT = [65 / 255, 87 / 255, 64 / 255] as const;
const RULE = [0.84, 0.85, 0.83] as const;
const WASH = [0.965, 0.968, 0.96] as const;

const COLUMNS: { key: keyof Row; label: string; width: number }[] = [
  { key: "time", label: "TIME (UTC)", width: 96 },
  { key: "action", label: "ACTION", width: 132 },
  { key: "actor", label: "ACTOR", width: 150 },
  { key: "target", label: "TARGET", width: CONTENT - 96 - 132 - 150 - 88 - 58 },
  { key: "ip", label: "CLIENT IP", width: 88 },
  { key: "hash", label: "HASH", width: 58 },
];

interface Row {
  time: string;
  action: string;
  actor: string;
  target: string;
  ip: string;
  hash: string;
}

export interface AuditPdfInput {
  logs: AuditLog[];
  total: number;
  scope: { label: string; value: string }[];
  generatedAt?: Date;
}

function utcStamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toISOString().slice(0, 19).replace("T", " ");
}

function filterScope(scope: { label: string; value: string }[]): string {
  const parts = scope.filter((item) => item.value.trim()).map((item) => `${item.label}: ${item.value}`);
  return parts.length ? parts.join("   |   ") : "No filters - newest first";
}

export async function buildAuditPdf({
  logs,
  total,
  scope,
  generatedAt = new Date(),
}: AuditPdfInput): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");

  const doc = await PDFDocument.create();
  const body = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const mono = await doc.embedFont(StandardFonts.Courier);

  const stamp = `${generatedAt.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  doc.setTitle("LeKnowde audit ledger export");
  doc.setAuthor("LeKnowde");
  doc.setSubject("Audit ledger snapshot");
  doc.setCreator("LeKnowde audit log");
  doc.setProducer("LeKnowde");
  doc.setCreationDate(generatedAt);

  let page = doc.addPage([PAGE.width, PAGE.height]);
  let y = PAGE.height - PAGE.margin;

  /** Truncates a value to the column, walking characters so the ellipsis fits. */
  const fit = (value: string, font: typeof body, size: number, maxWidth: number): string => {
    let text = plain(value);
    if (font.widthOfTextAtSize(text, size) <= maxWidth) return text;
    while (text.length > 1 && font.widthOfTextAtSize(`${text}...`, size) > maxWidth) {
      text = text.slice(0, -1);
    }
    return `${text}...`;
  };

  const drawTableHeader = () => {
    let x = PAGE.margin;
    page.drawRectangle({
      x: PAGE.margin,
      y: y - 17,
      width: CONTENT,
      height: 17,
      color: rgb(...WASH),
    });
    for (const column of COLUMNS) {
      page.drawText(column.label, {
        x: x + 4,
        y: y - 12,
        size: 6.3,
        font: bold,
        color: rgb(...FAINT),
      });
      x += column.width;
    }
    page.drawLine({
      start: { x: PAGE.margin, y: y - 17 },
      end: { x: PAGE.margin + CONTENT, y: y - 17 },
      thickness: 0.5,
      color: rgb(...RULE),
    });
    y -= 21;
  };

  const newPage = () => {
    page = doc.addPage([PAGE.width, PAGE.height]);
    y = PAGE.height - PAGE.margin;
    drawTableHeader();
  };

  /* ------------------------------------------------------------------ header */

  page.drawText("LEKNOWDE", { x: PAGE.margin, y: y - 8, size: 7.5, font: bold, color: rgb(...ACCENT) });
  page.drawText("AUDIT LEDGER", {
    x: PAGE.margin + 62,
    y: y - 8,
    size: 7.5,
    font: body,
    color: rgb(...FAINT),
  });
  const stampWidth = body.widthOfTextAtSize(stamp, 7.5);
  page.drawText(stamp, {
    x: PAGE.width - PAGE.margin - stampWidth,
    y: y - 8,
    size: 7.5,
    font: body,
    color: rgb(...FAINT),
  });
  y -= 26;

  page.drawText("Audit ledger", { x: PAGE.margin, y: y - 16, size: 16, font: bold, color: rgb(...INK) });
  y -= 26;

  page.drawText(
    `${logs.length} event${logs.length === 1 ? "" : "s"} in this file  |  ${total} matching the filter`,
    { x: PAGE.margin, y: y - 8, size: 8.5, font: body, color: rgb(...MUTED) },
  );
  y -= 14;
  page.drawText(fit(filterScope(scope), mono, 8, CONTENT), {
    x: PAGE.margin,
    y: y - 8,
    size: 8,
    font: mono,
    color: rgb(...FAINT),
  });
  y -= 14;

  if (logs.length < total) {
    page.drawText(
      `Only the first ${logs.length} of ${total} matching events are in this file. Narrow the filter for a complete snapshot.`,
      { x: PAGE.margin, y: y - 8, size: 7.6, font: body, color: rgb(...MUTED) },
    );
    y -= 12;
  }

  page.drawText(
    "Snapshot of the audit API response for this filter. Not a signed export: run Verify chain in the app to prove the hash links.",
    { x: PAGE.margin, y: y - 8, size: 7.6, font: body, color: rgb(...FAINT) },
  );
  y -= 16;

  page.drawRectangle({ x: PAGE.margin, y, width: 46, height: 2, color: rgb(...ACCENT) });
  y -= 14;

  drawTableHeader();

  /* -------------------------------------------------------------------- rows */

  const rows: Row[] = logs.map((log) => ({
    time: utcStamp(log.created_at),
    action: log.action || "unknown",
    actor: log.actor_email || "system",
    target: log.target_id ? `${log.target_type || "unknown"}: ${log.target_id}` : log.target_type || "-",
    ip: log.ip || "-",
    hash: log.entry_hash ? log.entry_hash.slice(0, 10) : "legacy",
  }));

  rows.forEach((row, index) => {
    const lineHeight = 12.5;
    if (y - lineHeight < PAGE.margin + 24) newPage();
    if (index % 2 === 1) {
      page.drawRectangle({
        x: PAGE.margin,
        y: y - lineHeight + 1,
        width: CONTENT,
        height: lineHeight,
        color: rgb(...WASH),
      });
    }
    let x = PAGE.margin;
    for (const column of COLUMNS) {
      const isMono = column.key === "time" || column.key === "target" || column.key === "hash";
      const font = isMono ? mono : body;
      const size = column.key === "hash" ? 6.5 : 7.4;
      const text = fit(row[column.key], font, size, column.width - 8);
      const tone: readonly [number, number, number] = column.key === "hash" ? FAINT : INK;
      page.drawText(text, {
        x: x + 4,
        y: y - 8.5,
        size,
        font,
        color: rgb(tone[0], tone[1], tone[2]),
      });
      x += column.width;
    }
    page.drawLine({
      start: { x: PAGE.margin, y: y - lineHeight + 1 },
      end: { x: PAGE.margin + CONTENT, y: y - lineHeight + 1 },
      thickness: 0.35,
      color: rgb(...RULE),
    });
    y -= lineHeight;
  });

  if (rows.length === 0) {
    page.drawText("No events matched this filter.", {
      x: PAGE.margin + 4,
      y: y - 12,
      size: 8.5,
      font: body,
      color: rgb(...MUTED),
    });
  }

  /* ------------------------------------------------------------------ footer */

  const pages = doc.getPages();
  pages.forEach((sheet, index) => {
    sheet.drawLine({
      start: { x: PAGE.margin, y: 30 },
      end: { x: PAGE.width - PAGE.margin, y: 30 },
      thickness: 0.5,
      color: rgb(...RULE),
    });
    sheet.drawText("LeKnowde  |  audit ledger snapshot  |  not cryptographically signed", {
      x: PAGE.margin,
      y: 18,
      size: 6.6,
      font: body,
      color: rgb(...FAINT),
    });
    const label = `${index + 1} / ${pages.length}`;
    sheet.drawText(label, {
      x: PAGE.width - PAGE.margin - body.widthOfTextAtSize(label, 6.6),
      y: 18,
      size: 6.6,
      font: body,
      color: rgb(...FAINT),
    });
  });

  return doc.save();
}
