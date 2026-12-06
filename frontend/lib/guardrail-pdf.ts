import type { CheckResult } from "@/lib/types";
import { plain } from "@/lib/pdf-text";

/**
 * Builds a PDF of one stored guardrail run.
 *
 * The file is rendered from the result the API persisted for that run, so it
 * reports the commit and branch that were actually evaluated. It is a readable
 * record, not a signed attestation: the run can be reopened in the app, and the
 * index may have moved on since.
 */

const PAGE = { width: 841.89, height: 595.28, margin: 36 };
const CONTENT = PAGE.width - PAGE.margin * 2;

const INK = [0.1, 0.11, 0.1] as const;
const MUTED = [0.36, 0.38, 0.35] as const;
const FAINT = [0.54, 0.56, 0.53] as const;
const ACCENT = [65 / 255, 87 / 255, 64 / 255] as const;
const RULE = [0.84, 0.85, 0.83] as const;
const WASH = [0.965, 0.968, 0.96] as const;
const DANGER = [0.55, 0.2, 0.17] as const;
const WARNING = [0.5, 0.4, 0.15] as const;

export interface GuardrailPdfInput {
  policyName: string;
  policyDescription?: string;
  repository: string;
  branch: string;
  commit: string;
  result: CheckResult;
  runAt: string;
  generatedAt?: Date;
}

function utcStamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso || "-";
  return date.toISOString().slice(0, 19).replace("T", " ");
}

function severityColor(severity: string): readonly [number, number, number] {
  switch (severity.toLowerCase()) {
    case "critical":
    case "high":
      return DANGER;
    case "medium":
      return WARNING;
    default:
      return MUTED;
  }
}

export async function buildGuardrailPdf({
  policyName,
  policyDescription,
  repository,
  branch,
  commit,
  result,
  runAt,
  generatedAt = new Date(),
}: GuardrailPdfInput): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");

  const doc = await PDFDocument.create();
  const body = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const mono = await doc.embedFont(StandardFonts.Courier);

  doc.setTitle(`Guardrail report - ${policyName}`);
  doc.setAuthor("LeKnowde");
  doc.setSubject("Architecture guardrail evaluation");
  doc.setCreator("LeKnowde guardrails");
  doc.setProducer("LeKnowde");
  doc.setCreationDate(generatedAt);

  let page = doc.addPage([PAGE.width, PAGE.height]);
  let y = PAGE.height - PAGE.margin;

  const stamp = `${generatedAt.toISOString().slice(0, 16).replace("T", " ")} UTC`;

  const fit = (value: string, font: typeof body, size: number, maxWidth: number): string => {
    let text = plain(value);
    if (font.widthOfTextAtSize(text, size) <= maxWidth) return text;
    while (text.length > 1 && font.widthOfTextAtSize(`${text}...`, size) > maxWidth) {
      text = text.slice(0, -1);
    }
    return `${text}...`;
  };

  const wrap = (value: string, font: typeof body, size: number, maxWidth: number): string[] => {
    const words = plain(value).split(/\s+/).filter(Boolean);
    const lines: string[] = [];
    let line = "";
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) <= maxWidth) {
        line = next;
        continue;
      }
      if (line) lines.push(line);
      if (font.widthOfTextAtSize(word, size) <= maxWidth) {
        line = word;
      } else {
        let chunk = "";
        for (const char of word) {
          if (font.widthOfTextAtSize(chunk + char, size) > maxWidth && chunk) {
            lines.push(chunk);
            chunk = char;
          } else {
            chunk += char;
          }
        }
        line = chunk;
      }
    }
    if (line) lines.push(line);
    return lines.length > 0 ? lines : [""];
  };

  const newPage = () => {
    page = doc.addPage([PAGE.width, PAGE.height]);
    y = PAGE.height - PAGE.margin;
  };

  const ensure = (needed: number) => {
    if (y - needed < PAGE.margin + 30) newPage();
  };

  /* ------------------------------------------------------------------ header */

  page.drawText("LEKNOWDE", { x: PAGE.margin, y: y - 8, size: 7.5, font: bold, color: rgb(...ACCENT) });
  page.drawText("GUARDRAIL REPORT", {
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

  const titleLines = wrap(policyName, bold, 17, CONTENT - 140);
  for (const line of titleLines.slice(0, 2)) {
    page.drawText(line, { x: PAGE.margin, y: y - 16, size: 17, font: bold, color: rgb(...INK) });
    y -= 21;
  }
  y += 5;

  const verdict = result.passed ? "PASS" : "FAIL";
  const verdictWidth = bold.widthOfTextAtSize(verdict, 13);
  page.drawText(verdict, {
    x: PAGE.width - PAGE.margin - verdictWidth,
    y: y + 6,
    size: 13,
    font: bold,
    color: result.passed ? rgb(...ACCENT) : rgb(...DANGER),
  });

  const meta = `${repository}  |  ${branch}  |  ${commit ? commit.slice(0, 12) : "working tree"}`;
  page.drawText(fit(meta, mono, 8.5, CONTENT), {
    x: PAGE.margin,
    y: y - 8,
    size: 8.5,
    font: mono,
    color: rgb(...MUTED),
  });
  y -= 16;

  const summary = `Health ${result.health.score}/100 (${result.health.grade || "ungraded"})  |  ${result.health.findings} findings  |  ${result.violations.length} violation${result.violations.length === 1 ? "" : "s"}  |  run ${utcStamp(runAt)} UTC`;
  page.drawText(fit(summary, body, 8.5, CONTENT), {
    x: PAGE.margin,
    y: y - 8,
    size: 8.5,
    font: body,
    color: rgb(...INK),
  });
  y -= 15;

  if (policyDescription) {
    const lines = wrap(policyDescription, body, 8.2, CONTENT).slice(0, 3);
    for (const line of lines) {
      page.drawText(line, { x: PAGE.margin, y: y - 8, size: 8.2, font: body, color: rgb(...MUTED) });
      y -= 11;
    }
    y -= 2;
  }

  page.drawText(
    "Deterministic evaluation of the indexed snapshot. It does not run code and is not a signed attestation; reopen the run in the app for the stored result.",
    { x: PAGE.margin, y: y - 8, size: 7.6, font: body, color: rgb(...FAINT) },
  );
  y -= 16;
  page.drawRectangle({ x: PAGE.margin, y, width: 46, height: 2, color: rgb(...ACCENT) });
  y -= 20;

  /* -------------------------------------------------------------- violations */

  const severityOrder = ["critical", "high", "medium", "low", "info"];
  const counts = result.counts ?? {};
  let cursorX = PAGE.margin;
  for (const severity of severityOrder) {
    const count = counts[severity] ?? 0;
    const label = `${severity.toUpperCase()} ${count}`;
    page.drawText(label, {
      x: cursorX,
      y: y - 8,
      size: 7.4,
      font: bold,
      color: count > 0 ? rgb(...severityColor(severity)) : rgb(...FAINT),
    });
    cursorX += bold.widthOfTextAtSize(label, 7.4) + 18;
  }
  y -= 18;

  page.drawText("VIOLATIONS", { x: PAGE.margin, y: y - 8, size: 7, font: bold, color: rgb(...FAINT) });
  y -= 14;

  if (result.violations.length === 0) {
    page.drawText("No violations. Every configured rule passed for this snapshot.", {
      x: PAGE.margin,
      y: y - 10,
      size: 9,
      font: body,
      color: rgb(...ACCENT),
    });
    y -= 22;
  } else {
    result.violations.forEach((violation, index) => {
      const messageLines = wrap(violation.message, body, 8.2, CONTENT - 20);
      const height = 18 + messageLines.length * 10.5;
      ensure(height + 6);
      if (index % 2 === 1) {
        page.drawRectangle({
          x: PAGE.margin,
          y: y - height + 4,
          width: CONTENT,
          height,
          color: rgb(...WASH),
        });
      }
      const tone = severityColor(violation.severity);
      page.drawText(violation.severity.toUpperCase(), {
        x: PAGE.margin + 4,
        y: y - 9,
        size: 7.2,
        font: bold,
        color: rgb(...tone),
      });
      page.drawText(fit(violation.rule || violation.code, mono, 7.4, 170), {
        x: PAGE.margin + 74,
        y: y - 9,
        size: 7.4,
        font: mono,
        color: rgb(...MUTED),
      });
      const location = violation.file
        ? `${violation.file}${violation.line ? `:${violation.line}` : ""}`
        : "repository-wide";
      page.drawText(fit(location, mono, 7.2, CONTENT - 260), {
        x: PAGE.margin + 252,
        y: y - 9,
        size: 7.2,
        font: mono,
        color: rgb(...FAINT),
      });
      let lineY = y - 20;
      for (const line of messageLines) {
        page.drawText(line, {
          x: PAGE.margin + 4,
          y: lineY,
          size: 8.2,
          font: body,
          color: rgb(...INK),
        });
        lineY -= 10.5;
      }
      page.drawLine({
        start: { x: PAGE.margin, y: y - height + 4 },
        end: { x: PAGE.margin + CONTENT, y: y - height + 4 },
        thickness: 0.35,
        color: rgb(...RULE),
      });
      y -= height + 2;
    });
  }

  /* ------------------------------------------------------------- limitations */

  ensure(60);
  y -= 8;
  page.drawText("LIMITATIONS", { x: PAGE.margin, y: y - 8, size: 7, font: bold, color: rgb(...FAINT) });
  y -= 16;
  for (const limitation of result.limitations ?? []) {
    const lines = wrap(limitation, body, 8, CONTENT - 12);
    ensure(lines.length * 10 + 4);
    lines.forEach((line) => {
      page.drawText(line, { x: PAGE.margin + 10, y: y - 8, size: 8, font: body, color: rgb(...MUTED) });
      y -= 10;
    });
    y -= 2;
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
    sheet.drawText("LeKnowde  |  guardrail report  |  not cryptographically signed", {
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
