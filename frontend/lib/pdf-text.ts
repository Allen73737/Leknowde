/**
 * PDF text folding shared by the export renderers.
 *
 * pdf-lib's base-14 fonts are WinAnsi only, so typographic characters that the
 * interface uses are folded to ASCII before they reach a page. Keeping this in
 * one module lets every export agree on the same substitutions.
 */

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

export function plain(value: string): string {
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
