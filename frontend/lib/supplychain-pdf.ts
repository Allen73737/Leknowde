import type { LicensesResponse, RiskResponse } from "@/lib/types";
import { plain } from "@/lib/pdf-text";

/**
 * Builds a PDF record of the deterministic supply-chain inventory and the
 * pattern-based risk scan for the indexed snapshot. It is a readable export
 * of the same API payloads shown on screen, not a signed attestation.
 */

const PAGE = { width: 841.89, height: 595.28, margin: 36 };
const CONTENT = PAGE.width - PAGE.margin * 2;

const INK: readonly [number, number, number] = [0.1, 0.11, 0.1];
const MUTED: readonly [number, number, number] = [0.36, 0.38, 0.35];
const FAINT: readonly [number, number, number] = [0.54, 0.56, 0.53];
const ACCENT: readonly [number, number, number] = [65 / 255, 87 / 255, 64 / 255];
const RULE: readonly [number, number, number] = [0.84, 0.85, 0.83];
const WASH: readonly [number, number, number] = [0.965, 0.968, 0.96];
const DANGER: readonly [number, number, number] = [0.55, 0.2, 0.17];
const WARNING: readonly [number, number, number] = [0.5, 0.4, 0.15];

export interface SupplyChainPdfInput {
  repositoryName: string;
  branch: string;
  pathScope?: string;
  licenses: LicensesResponse;
  risk: RiskResponse;
  generatedAt?: Date;
}

function utcStamp(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return typeof value === "string" ? value || "-" : "-";
  return date.toISOString().slice(0, 19).replace("T", " ") + " UTC";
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

export async function buildSupplyChainPdf({
  repositoryName,
  branch,
  pathScope,
  licenses,
  risk,
  generatedAt = new Date(),
}: SupplyChainPdfInput): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");

  const doc = await PDFDocument.create();
  const body = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const mono = await doc.embedFont(StandardFonts.Courier);

  doc.setTitle(`Supply chain and pattern scan - ${repositoryName}`);
  doc.setAuthor("LeKnowde");
  doc.setSubject("Lockfile-derived licence inventory, SBOM inputs and pattern-based risk scan");
  doc.setCreator("LeKnowde supply chain");
  doc.setProducer("LeKnowde");
  doc.setCreationDate(generatedAt);

  let page = doc.addPage([PAGE.width, PAGE.height]);
  let y = PAGE.height - PAGE.margin;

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

  const sectionTitle = (label: string) => {
    ensure(34);
    y -= 10;
    page.drawText(label, { x: PAGE.margin, y: y - 8, size: 7, font: bold, color: rgb(...FAINT) });
    y -= 15;
  };

  const paragraph = (text: string, size = 8.2, color: readonly [number, number, number] = MUTED, indent = 0) => {
    for (const line of wrap(text, body, size, CONTENT - indent)) {
      ensure(12);
      page.drawText(line, { x: PAGE.margin + indent, y: y - 8, size, font: body, color: rgb(...color) });
      y -= size + 2.4;
    }
  };

  /* ----------------------------------------------------------------- header */

  const stamp = utcStamp(generatedAt);
  page.drawText("LEKNOWDE", { x: PAGE.margin, y: y - 8, size: 7.5, font: bold, color: rgb(...ACCENT) });
  page.drawText("SUPPLY CHAIN + PATTERN-BASED RISK REPORT", {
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
  y -= 28;

  page.drawText(fit(repositoryName, bold, 18, CONTENT), {
    x: PAGE.margin,
    y: y - 16,
    size: 18,
    font: bold,
    color: rgb(...INK),
  });
  y -= 24;

  const meta = `${branch}  |  path scope: ${pathScope || "repository root"}  |  branch index`;
  page.drawText(fit(meta, mono, 8.5, CONTENT), {
    x: PAGE.margin,
    y: y - 8,
    size: 8.5,
    font: mono,
    color: rgb(...MUTED),
  });
  y -= 18;

  page.drawText("DETERMINISTIC OUTCOMES", { x: PAGE.margin, y: y - 8, size: 7, font: bold, color: rgb(...FAINT) });
  page.drawText("PATTERN-BASED SCAN + IMPORTED ADVISORY MATCH", {
    x: PAGE.margin + 160,
    y: y - 8,
    size: 7,
    font: bold,
    color: rgb(...FAINT),
  });
  y -= 18;

  paragraph(
    "Licences are read only from declarations present in indexed lockfiles and manifests; UNKNOWN means the manifest did not state a licence and it is never inferred. The risk section is a pattern-based scan plus exact matching against operator-imported advisory records: it is not full SAST, executes no code and does not query a live vulnerability database.",
    8.2,
    MUTED,
  );
  y -= 4;
  page.drawRectangle({ x: PAGE.margin, y, width: 46, height: 2, color: rgb(...ACCENT) });
  y -= 18;

  /* --------------------------------------------------------------- licences */

  sectionTitle("LICENCE INVENTORY");
  const manifestList = licenses.manifest_files.length > 0 ? licenses.manifest_files.join(", ") : "none detected";
  paragraph(
    `${licenses.dependency_count} dependencies in ${licenses.manifest_files.length} manifest file${licenses.manifest_files.length === 1 ? "" : "s"} (${manifestList})  |  ${licenses.unknown_license} with UNKNOWN licence`,
    8.4,
    INK,
  );
  y -= 2;
  if (licenses.licenses.length === 0) {
    paragraph("No supported lockfiles or manifests were found in this snapshot.", 8.2, FAINT);
  } else {
    const columns = [PAGE.margin + 4, PAGE.margin + 320];
    page.drawText("LICENCE", { x: columns[0], y: y - 8, size: 7, font: bold, color: rgb(...FAINT) });
    page.drawText("PACKAGES", { x: columns[1], y: y - 8, size: 7, font: bold, color: rgb(...FAINT) });
    y -= 15;
    licenses.licenses.forEach((entry, index) => {
      ensure(14);
      if (index % 2 === 1) {
        page.drawRectangle({ x: PAGE.margin, y: y - 11, width: CONTENT, height: 13, color: rgb(...WASH) });
      }
      page.drawText(fit(entry.license, mono, 8.2, 280), {
        x: columns[0],
        y: y - 8,
        size: 8.2,
        font: mono,
        color: entry.license === "UNKNOWN" ? rgb(...WARNING) : rgb(...INK),
      });
      page.drawText(String(entry.count), {
        x: columns[1],
        y: y - 8,
        size: 8.2,
        font: body,
        color: rgb(...MUTED),
      });
      y -= 14;
    });
  }
  y -= 6;

  const manifestReports = licenses.manifest_reports ?? [];
  if (manifestReports.length > 0) {
    sectionTitle("MANIFEST PARSER DIAGNOSTICS");
    manifestReports.forEach((report, index) => {
      ensure(14);
      if (index % 2 === 1) {
        page.drawRectangle({ x: PAGE.margin, y: y - 11, width: CONTENT, height: 13, color: rgb(...WASH) });
      }
      page.drawText(fit(report.path, mono, 7.8, 230), {
        x: PAGE.margin + 4,
        y: y - 8,
        size: 7.8,
        font: mono,
        color: rgb(...INK),
      });
      page.drawText(
        fit(`${report.kind} | ${report.status.replaceAll("_", " ")} | ${report.dependencies} dependencies`, body, 7.8, 300),
        {
          x: PAGE.margin + 250,
          y: y - 8,
          size: 7.8,
          font: body,
          color: report.status === "parse_error" ? rgb(...DANGER) : rgb(...MUTED),
        },
      );
      y -= 14;
      if (report.warning) {
        paragraph(`Warning: ${report.path}: ${report.warning}`, 7.5, WARNING, 4);
      }
    });
    y -= 4;
  }

  sectionTitle("DEPENDENCIES");
  if (licenses.dependencies.length === 0) {
    paragraph("No dependencies were parsed from the indexed manifests.", 8.2, FAINT);
  } else {
    const header = ["PACKAGE", "VERSION", "ECOSYSTEM", "LICENCE", "MANIFEST"];
    const xs = [PAGE.margin + 4, PAGE.margin + 168, PAGE.margin + 246, PAGE.margin + 356, PAGE.margin + 470];
    header.forEach((label, index) => {
      page.drawText(label, { x: xs[index], y: y - 8, size: 6.8, font: bold, color: rgb(...FAINT) });
    });
    y -= 15;
    licenses.dependencies.forEach((dep, index) => {
      ensure(13);
      if (index % 2 === 1) {
        page.drawRectangle({ x: PAGE.margin, y: y - 10, width: CONTENT, height: 12.5, color: rgb(...WASH) });
      }
      const cells = [
        { value: dep.name, width: 158, font: mono },
        { value: dep.version, width: 72, font: mono },
        { value: dep.ecosystem, width: 104, font: body },
        { value: dep.license, width: 108, font: mono },
        { value: dep.source_file, width: CONTENT - 466, font: mono },
      ];
      cells.forEach((cell, cellIndex) => {
        page.drawText(fit(cell.value, cell.font, 7.6, cell.width), {
          x: xs[cellIndex],
          y: y - 7.5,
          size: 7.6,
          font: cell.font,
          color: cellIndex === 3 && dep.license === "UNKNOWN" ? rgb(...WARNING) : rgb(...INK),
        });
      });
      y -= 13;
    });
    if (licenses.truncated) {
      y -= 3;
      paragraph(`Dependency list truncated by the API at ${licenses.dependencies.length} rows.`, 7.8, WARNING);
    }
  }
  y -= 6;

  /* ------------------------------------------------------------------- risk */

  sectionTitle("RISK: PATTERN-BASED SCAN + IMPORTED ADVISORY MATCH");
  paragraph(
    `Files scanned: ${risk.files_scanned}  |  findings: ${risk.counts.total}  |  critical ${risk.counts.severity.critical ?? 0}, high ${risk.counts.severity.high ?? 0}, medium ${risk.counts.severity.medium ?? 0}, low ${risk.counts.severity.low ?? 0}  |  advisories imported: ${risk.advisories_imported}  |  advisory matches: ${risk.advisory_matches}`,
    8.4,
    INK,
  );
  y -= 2;
  paragraph(risk.method + ". " + risk.notice, 8, MUTED);
  y -= 4;

  if (risk.findings.length === 0) {
    paragraph("No pattern or imported-advisory findings were produced for this snapshot. This is not proof that the code is free of vulnerabilities.", 8.2, ACCENT);
  } else {
    risk.findings.forEach((finding, index) => {
      const descLines = wrap(finding.description, body, 7.9, CONTENT - 180);
      const height = 16 + descLines.length * 10;
      ensure(height + 4);
      if (index % 2 === 1) {
        page.drawRectangle({ x: PAGE.margin, y: y - height + 3, width: CONTENT, height, color: rgb(...WASH) });
      }
      const tone = severityColor(finding.severity);
      page.drawText(finding.severity.toUpperCase(), {
        x: PAGE.margin + 4,
        y: y - 8,
        size: 7,
        font: bold,
        color: rgb(...tone),
      });
      page.drawText(fit(finding.kind, mono, 7, 130), {
        x: PAGE.margin + 56,
        y: y - 8,
        size: 7,
        font: mono,
        color: rgb(...MUTED),
      });
      const location = finding.file_path
        ? `${finding.file_path}${finding.start_line ? `:${finding.start_line}` : ""}`
        : "repository-wide";
      page.drawText(fit(location, mono, 7, CONTENT - 220), {
        x: PAGE.margin + 190,
        y: y - 8,
        size: 7,
        font: mono,
        color: rgb(...FAINT),
      });
      let lineY = y - 19;
      for (const line of descLines) {
        page.drawText(line, { x: PAGE.margin + 4, y: lineY, size: 7.9, font: body, color: rgb(...INK) });
        lineY -= 10;
      }
      page.drawLine({
        start: { x: PAGE.margin, y: y - height + 3 },
        end: { x: PAGE.margin + CONTENT, y: y - height + 3 },
        thickness: 0.35,
        color: rgb(...RULE),
      });
      y -= height + 2;
    });
  }
  y -= 8;

  /* ------------------------------------------------------------ limitations */

  sectionTitle("LIMITATIONS");
  for (const limitation of [...(licenses.limitations ?? []), ...(risk.limitations ?? [])]) {
    paragraph(`- ${limitation}`, 7.9, MUTED, 4);
  }

  /* ----------------------------------------------------------------- footer */

  const pages = doc.getPages();
  pages.forEach((sheet, index) => {
    sheet.drawLine({
      start: { x: PAGE.margin, y: 30 },
      end: { x: PAGE.width - PAGE.margin, y: 30 },
      thickness: 0.5,
      color: rgb(...RULE),
    });
    sheet.drawText("LeKnowde  |  supply chain + pattern-based scan  |  readable export, not a signed attestation", {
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
