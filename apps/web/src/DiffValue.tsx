import { changedLines, looksLikeJson, prettyJson } from "./json";

/** One side of a before/after pair. JSON is indented; when both sides are JSON, the lines that differ are marked. */
export function DiffValue({ value, other, side }: { value: string; other: string; side: "before" | "after" }) {
  if (!looksLikeJson(value)) return <>{value}</>;
  const lines = prettyJson(value).split("\n");
  const otherLines = looksLikeJson(other) ? prettyJson(other).split("\n") : null;
  const changed = otherLines
    ? (side === "before" ? changedLines(lines, otherLines).a : changedLines(otherLines, lines).b)
    : new Set<number>();
  return (
    <pre className={`json-view ${side}`}>
      {lines.map((line, index) => <span key={index} className={changed.has(index) ? "is-changed" : undefined}>{line}{"\n"}</span>)}
    </pre>
  );
}
