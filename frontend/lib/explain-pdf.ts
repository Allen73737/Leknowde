import type {
  CodeExplainCall,
  CodeExplainEdge,
  CodeExplanation,
  CodeNarrativeResponse,
} from "@/lib/types";

/**
 * Builds the downloadable PDF for one explanation.
 *
 * The document is generated in the browser from the same deterministic payload
 * the screen renders, so the export cannot state more than the API returned.
 * pdf-lib is imported lazily: the explainer page stays light until the reader
 * asks for a file.
 */

const PAGE = { width: 595.28, height: 841.89, margin: 46 };
const CONTENT = PAGE.width - PAGE.margin * 2;

const INK = [0.1, 0.11, 0.1] as const;
const MUTED = [0.36, 0.38, 0.35] as const;
const FAINT = [0.54, 0.56, 0.53] as const;
const ACCENT = [65 / 255, 87 / 255, 64 / 255] as const;
const RULE = [0.84, 0.85, 0.83] as const;
const WASH = [0.965, 0.968, 0.96] as const;

const PUNCTUATION: Record<string, string> = {
  "\u2014": "-",
  "\u2013": "-",
  "\u00b7": "-",
  "\u2192": "->",
  "\u2190": "<-",
  "\u2026": "...",
  "\u201c": '"',
  "\u201d": '"',
  "\u2018": "'",
  "\u2019": "'",
  "\u00d7": "x",
  "\u2264": "<=",
  "\u2265": ">=",
  "\u2022": "-",
  "\u00a0": " ",
};

/** The base-14 fonts are WinAnsi only, so fold anything exotic to ASCII. */
function plain(value: string): string {
  let out = "";
  for (const char of value ?? "") {
    const mapped = PUNCTUATION[char];
    if (mapped) {
      out += mapped;
      continue;
    }
    const code = char.codePointAt(0) ?? 0;
    if (code === 9) {
      out += "  ";
    } else if ((code >= 32 && code <= 126) || (code >= 160 && code <= 255)) {
      out += char;
    } else {
      out += "?";
    }
  }
  return out;
}

export interface PdfInput {
  explanation: CodeExplanation;
  references: CodeExplainCall[];
  narrative?: CodeNarrativeResponse | null;
  repositoryName?: string;
  generatedAt?: Date;
}

/** The narrative arrives as Markdown; the PDF prints it as plain prose. */
function stripMarkdown(value: string): string {
  return value
    .replace(/```[a-z]*\n?([\s\S]*?)```/gi, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^\s*[-*]\s+/gm, "- ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .trim();
}

export async function buildExplanationPdf({
  explanation,
  references,
  narrative,
  repositoryName,
  generatedAt = new Date(),
}: PdfInput): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");

  const doc = await PDFDocument.create();
  const body = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const italic = await doc.embedFont(StandardFonts.HelveticaOblique);
  const mono = await doc.embedFont(StandardFonts.Courier);

  const symbol = explanation.symbol;
  const title = symbol ? `${explanation.file.path} - ${symbol.name}` : explanation.file.path;
  doc.setTitle(plain(title));
  doc.setAuthor("LeKnowde");
  doc.setSubject("Deterministic code explanation");
  doc.setCreator("LeKnowde code explainer");
  doc.setProducer("LeKnowde");
  doc.setCreationDate(generatedAt);

  let page = doc.addPage([PAGE.width, PAGE.height]);
  let y = PAGE.height - PAGE.margin;

  const newPage = () => {
    page = doc.addPage([PAGE.width, PAGE.height]);
    y = PAGE.height - PAGE.margin;
  };

  const need = (height: number) => {
    if (y - height < PAGE.margin + 46) newPage();
  };

  /** Splits a word that is wider than the column so long paths still fit. */
  const breakWord = (word: string, font: typeof body, size: number, maxWidth: number): string[] => {
    const pieces: string[] = [];
    let current = "";
    for (const char of word) {
      const candidate = current + char;
      if (font.widthOfTextAtSize(candidate, size) > maxWidth && current) {
        pieces.push(current);
        current = char;
      } else {
        current = candidate;
      }
    }
    if (current) pieces.push(current);
    return pieces.length ? pieces : [""];
  };

  const wrap = (value: string, font: typeof body, size: number, maxWidth: number): string[] => {
    const lines: string[] = [];
    let line = "";
    for (const raw of plain(value).split(/\s+/)) {
      if (!raw) continue;
      const word = raw;
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      if (font.widthOfTextAtSize(word, size) > maxWidth) {
        const pieces = breakWord(word, font, size, maxWidth);
        lines.push(...pieces.slice(0, -1));
        line = pieces[pieces.length - 1] ?? "";
      } else {
        line = word;
      }
    }
    if (line) lines.push(line);
    return lines.length ? lines : [""];
  };

  interface TextOptions {
    x?: number;
    font?: typeof body;
    size?: number;
    color?: readonly [number, number, number];
    leading?: number;
    maxWidth?: number;
  }

  const write = (value: string, options: TextOptions = {}) => {
    const {
      x = PAGE.margin,
      font = body,
      size = 9,
      color = INK,
      leading = size * 1.42,
      maxWidth = CONTENT - (x - PAGE.margin),
    } = options;
    for (const line of wrap(value, font, size, maxWidth)) {
      need(leading);
      page.drawText(line, { x, y: y - size, size, font, color: rgb(...color) });
      y -= leading;
    }
  };

  const heading = (label: string) => {
    need(40);
    y -= 8;
    page.drawText(plain(label).toUpperCase(), {
      x: PAGE.margin,
      y: y - 9,
      size: 8.5,
      font: bold,
      color: rgb(...ACCENT),
    });
    y -= 12;
    page.drawLine({
      start: { x: PAGE.margin, y },
      end: { x: PAGE.width - PAGE.margin, y },
      thickness: 0.6,
      color: rgb(...RULE),
    });
    y -= 8;
  };

  const bullet = (value: string, options: TextOptions = {}) => {
    need(13);
    page.drawRectangle({
      x: PAGE.margin + 1,
      y: y - 9 + 2,
      width: 3,
      height: 3,
      color: rgb(...ACCENT),
    });
    write(value, { x: PAGE.margin + 11, size: 9, ...options });
    y -= 1.5;
  };

  const muted = (value: string) => write(value, { font: italic, size: 8.5, color: MUTED, leading: 11.5 });

  const columns = (cells: { value: string; width: number; font?: typeof body; size?: number; align?: "left" | "right" }[]) => {
    let x = PAGE.margin;
    for (const cell of cells) {
      const font = cell.font ?? body;
      const size = cell.size ?? 8.5;
      let text = plain(cell.value);
      const max = cell.width - 8;
      if (font.widthOfTextAtSize(text, size) > max) {
        const pieces = breakWord(text, font, size, max);
        text = pieces[0] ?? "";
        if (pieces.length > 1) text = `${text.slice(0, Math.max(0, text.length - 1))}...`;
      }
      const width = font.widthOfTextAtSize(text, size);
      page.drawText(text, {
        x: cell.align === "right" ? x + cell.width - 8 - width : x,
        y: y - size,
        size,
        font,
        color: rgb(...INK),
      });
      x += cell.width;
    }
    y -= 13;
    page.drawLine({
      start: { x: PAGE.margin, y: y + 3 },
      end: { x: PAGE.width - PAGE.margin, y: y + 3 },
      thickness: 0.4,
      color: rgb(...RULE),
    });
  };

  const edgeList = (edges: CodeExplainEdge[]) => {
    for (const edge of edges) {
      need(12);
      write(`${edge.path}  (${edge.relation}, line ${edge.line})`, {
        font: mono,
        size: 8,
        leading: 11,
        color: INK,
      });
      y -= 1;
    }
  };

  /* ---------------------------------------------------------------- header */

  page.drawText("LEKNOWDE", { x: PAGE.margin, y: y - 8, size: 7.5, font: bold, color: rgb(...ACCENT) });
  page.drawText("CODE EXPLAINER", {
    x: PAGE.margin + 62,
    y: y - 8,
    size: 7.5,
    font: body,
    color: rgb(...FAINT),
  });
  y -= 20;

  write(explanation.file.path, { font: bold, size: 15, leading: 18 });
  if (symbol) write(`${symbol.kind} ${symbol.qualified_name || symbol.name}`, { font: mono, size: 10, color: MUTED });

  const meta = [
    repositoryName,
    explanation.file.language || "plain text",
    `${explanation.file.line_count} lines`,
    `${Math.max(1, Math.round(explanation.file.size / 1024))} KB`,
    `sha ${(explanation.file.content_sha || "unknown").slice(0, 10)}`,
  ]
    .filter(Boolean)
    .join("  |  ");
  write(meta, { size: 8.5, color: FAINT, leading: 12 });

  y -= 4;
  page.drawRectangle({ x: PAGE.margin, y, width: 46, height: 2, color: rgb(...ACCENT) });
  y -= 14;

  muted(explanation.notice);
  y -= 4;

  /* --------------------------------------------------------------- metrics */

  const metrics: [string, string][] = [
    ["SYMBOLS", `${explanation.metrics.symbols}`],
    ["EXPORTED", `${explanation.metrics.exported_symbols}`],
    ["IMPORTS", `${explanation.metrics.imports}`],
    ["DEPENDENTS", `${explanation.metrics.dependents}`],
    ["CALLS IN", `${explanation.metrics.calls_in}`],
    ["FINDINGS", `${explanation.metrics.findings}`],
  ];
  const cellWidth = CONTENT / metrics.length;
  need(46);
  const stripTop = y;
  page.drawRectangle({
    x: PAGE.margin,
    y: stripTop - 40,
    width: CONTENT,
    height: 40,
    color: rgb(...WASH),
  });
  metrics.forEach(([label, value], index) => {
    const x = PAGE.margin + index * cellWidth + 10;
    page.drawText(label, { x, y: stripTop - 15, size: 6.5, font: bold, color: rgb(...FAINT) });
    page.drawText(plain(value), { x, y: stripTop - 32, size: 13, font: bold, color: rgb(...INK) });
  });
  y = stripTop - 52;

  /* --------------------------------------------------------------- summary */

  heading("Summary");
  for (const sentence of explanation.summary) bullet(sentence);
  if (explanation.summary.length === 0) muted("No summary statements were derived from the index.");

  /* ------------------------------------------------------------- structure */

  if (explanation.structure.length > 0) {
    heading("Structure");
    columns([
      { value: "KIND", width: 64, font: bold, size: 7.5 },
      { value: "SYMBOL", width: CONTENT - 64 - 76 - 54, font: bold, size: 7.5 },
      { value: "LINES", width: 76, font: bold, size: 7.5, align: "right" },
      { value: "EXPORTED", width: 54, font: bold, size: 7.5, align: "right" },
    ]);
    for (const item of explanation.structure) {
      need(14);
      columns([
        { value: item.kind, width: 64, size: 8 },
        { value: item.qualified_name || item.name, width: CONTENT - 64 - 76 - 54, font: mono, size: 8 },
        { value: `${item.start_line}-${item.end_line}`, width: 76, size: 8, align: "right" },
        { value: item.exported ? "yes" : "no", width: 54, size: 8, align: "right" },
      ]);
    }
  }

  /* ---------------------------------------------------------- dependencies */

  if (explanation.imports.length > 0) {
    heading("Imports");
    edgeList(explanation.imports);
  }
  if (explanation.dependents.length > 0) {
    heading("Imported by");
    edgeList(explanation.dependents);
  }

  /* ------------------------------------------------------------ references */

  if (references.length > 0) {
    heading("References");
    if (symbol) muted(`Scope: ${symbol.qualified_name || symbol.name}`);
    for (const call of references.slice(0, 40)) {
      need(13);
      write(`${call.from_label} -> ${call.to_label}`, { size: 8.5, leading: 11 });
      write(`${call.from_file_path}:${call.line}`, { font: mono, size: 7, color: FAINT, leading: 10 });
      y -= 1;
    }
    if (references.length > 40) muted(`${references.length - 40} more call edges are not printed.`);
  }

  /* ----------------------------------------------------------- review leads */

  if (explanation.risks.length > 0) {
    heading("Review leads");
    for (const risk of explanation.risks) {
      bullet(`${risk.severity.toUpperCase()}  ${risk.label}. ${risk.detail}`, { size: 8.5, leading: 11.5 });
    }
  }

  /* ------------------------------------------------------- static findings */

  if (explanation.findings.length > 0) {
    heading("Static findings");
    for (const finding of explanation.findings) {
      bullet(
        `${finding.severity.toUpperCase()}  ${finding.title} (lines ${finding.start_line}-${finding.end_line})`,
        { size: 8.5, leading: 11.5 },
      );
      if (finding.description && !explanation.risks.some((risk) => risk.detail.includes(finding.description))) {
        write(finding.description, { x: PAGE.margin + 11, size: 8, color: MUTED, leading: 10.5 });
      }
      y -= 2;
    }
  }

  /* -------------------------------------------------------------- evidence */

  if (explanation.evidence.length > 0) {
    heading("Evidence");
    for (const item of explanation.evidence) {
      need(12);
      write(`${item.path}:${item.start_line}-${item.end_line}  ${item.reason}`, {
        font: mono,
        size: 7.5,
        leading: 10.5,
      });
      y -= 1.5;
    }
  }

  /* ---------------------------------------------------------------- limits */

  if (explanation.limits.length > 0) {
    heading("Limits");
    for (const limit of explanation.limits) bullet(limit, { size: 8.5, leading: 11 });
  }

  /* ------------------------------------------------------------- narrative */

  if (narrative?.answer) {
    heading("Narrative");
    muted(
      narrative.mode === "generated"
        ? `Generated by ${narrative.model || "the configured model"}. Not deterministic: an aid, not evidence.`
        : "Deterministic fallback. No language model answered; this restates the structured explanation above.",
    );
    y -= 3;
    for (const paragraph of stripMarkdown(narrative.answer).split(/\n{2,}/)) {
      const rows = paragraph
        .split(/\n/)
        .map((row) => row.trim())
        .filter(Boolean);
      const prose = rows.filter((row) => !row.startsWith("- "));
      const items = rows.filter((row) => row.startsWith("- ")).map((row) => row.slice(2));
      if (prose.length > 0) {
        write(prose.join(" "), { size: 9, leading: 12 });
        y -= 3;
      }
      for (const item of items) bullet(item, { size: 9, leading: 11.5 });
    }
  }

  /* ---------------------------------------------------------------- footer */

  const pages = doc.getPages();
  const stamp = `${generatedAt.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  pages.forEach((sheet, index) => {
    sheet.drawLine({
      start: { x: PAGE.margin, y: 46 },
      end: { x: PAGE.width - PAGE.margin, y: 46 },
      thickness: 0.5,
      color: rgb(...RULE),
    });
    sheet.drawText(`LeKnowde  |  deterministic explanation  |  no language model  |  ${stamp}`, {
      x: PAGE.margin,
      y: 32,
      size: 6.8,
      font: body,
      color: rgb(...FAINT),
    });
    const label = `${index + 1} / ${pages.length}`;
    sheet.drawText(label, {
      x: PAGE.width - PAGE.margin - body.widthOfTextAtSize(label, 6.8),
      y: 32,
      size: 6.8,
      font: body,
      color: rgb(...FAINT),
    });
  });

  return doc.save();
}
