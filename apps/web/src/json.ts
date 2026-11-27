import { applyEdits, createScanner, format, parse, printParseErrorCode, SyntaxKind, type ParseError } from "jsonc-parser";

const STRICT = { disallowComments: true, allowTrailingComma: false, allowEmptyContent: false };

/** The first syntax error with its 1-based line and column, or null when the text is valid JSON. */
export function jsonProblem(text: string): { line: number; column: number; code: string } | null {
  const errors: ParseError[] = [];
  parse(text, errors, STRICT);
  const first = errors[0];
  if (!first) return null;
  const lines = text.slice(0, first.offset).split("\n");
  return { line: lines.length, column: lines[lines.length - 1]!.length + 1, code: printParseErrorCode(first.error) };
}

export function looksLikeJson(text: string): boolean {
  return /^\s*[[{]/.test(text) && jsonProblem(text) === null;
}

/** Indents by changing whitespace only: numbers, escapes and key order stay exactly as written. */
export function prettyJson(text: string): string {
  return applyEdits(text, format(text, undefined, { tabSize: 2, insertSpaces: true, eol: "\n" }));
}

/** Removes the whitespace between tokens, and nothing else. */
export function compactJson(text: string): string {
  const scanner = createScanner(text, true);
  let out = "";
  for (let kind = scanner.scan(); kind !== SyntaxKind.EOF; kind = scanner.scan()) {
    out += text.slice(scanner.getTokenOffset(), scanner.getTokenOffset() + scanner.getTokenLength());
  }
  return out;
}

/**
 * What to store after editing: the original text when only whitespace changed, otherwise the edit in the original's
 * layout (a one-line value stays on one line), so a save never adds a whitespace-only difference with SFCC.
 */
export function jsonToSave(edited: string, original: string): string {
  if (compactJson(edited) === compactJson(original)) return original;
  return original.includes("\n") ? edited : compactJson(edited);
}

/** Line numbers (0-based) of each side that are not in the longest common subsequence of the two. */
export function changedLines(a: string[], b: string[]): { a: Set<number>; b: Set<number> } {
  // ponytail: O(a·b) table, fine for preference values (hundreds of lines); a Myers diff if values grow to thousands.
  const common = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i]![j] = a[i] === b[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
    }
  }
  const out = { a: new Set<number>(), b: new Set<number>() };
  let i = 0; let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; }
    else if (common[i + 1]![j]! >= common[i]![j + 1]!) out.a.add(i++);
    else out.b.add(j++);
  }
  while (i < a.length) out.a.add(i++);
  while (j < b.length) out.b.add(j++);
  return out;
}
