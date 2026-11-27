import type { ReactNode } from "react";

/** The product's window language, shared with the landing page: a bar with a breadcrumb and search,
 * an optional side list of filters, and dense rows (avatar, name, line, status chip, age). */

export function initials(name: string | null | undefined): string {
  if (!name) return "··";
  const parts = name.replace(/@.*/, "").split(/[\s._-]+/).filter(Boolean);
  const s = parts.length > 1 ? parts[0][0] + parts[1][0] : (parts[0] ?? "?").slice(0, 2);
  return s.toUpperCase();
}

export function tone(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return (h % 5) + 1;
}

export function Avatar({ name, system }: { name: string | null | undefined; system?: boolean }) {
  if (system) return <span className="avatar system" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" strokeWidth="1.5" /><circle cx="12" cy="12" r="2" fill="currentColor" /></svg></span>;
  return <span className="avatar" data-tone={tone(name ?? "")} aria-hidden="true">{initials(name)}</span>;
}

export type ChipKind = "plain" | "you" | "done" | "work" | "bad";
export function Chip({ kind = "plain", children }: { kind?: ChipKind; children: ReactNode }) {
  return <span className={`chip-st is-${kind}`}>{typeof children === "string" ? children.charAt(0).toUpperCase() + children.slice(1) : children}</span>;
}

export function Win({ crumb, search, onSearch, searchLabel, side, cols, children, footer }: {
  crumb: ReactNode[]; search?: string; onSearch?: (v: string) => void; searchLabel?: string;
  side?: ReactNode; cols?: ReactNode; children: ReactNode; footer?: ReactNode;
}) {
  return (
    <div className={`win${side ? "" : " no-side"}`}>
      <div className="win-bar">
        <span className="win-dots" aria-hidden="true"><i /><i /><i /></span>
        <span className="win-crumb">
          {crumb.map((c, i) => i < crumb.length - 1
            ? <span key={i}>{c}<i>/</i></span>
            : <b key={i}>{c}</b>)}
        </span>
        <span className="spacer" />
        {onSearch && (
          <label className="win-search">
            <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" /></svg>
            <input value={search ?? ""} onChange={(e) => onSearch(e.target.value)} placeholder={searchLabel} aria-label={searchLabel} />
          </label>
        )}
      </div>
      <div className="win-body">
        {side && <nav className="win-side">{side}</nav>}
        <div className="win-main">
          {cols && <div className="win-cols" aria-hidden="true">{cols}</div>}
          {children}
          {footer}
        </div>
      </div>
    </div>
  );
}

export function SideItem({ on, count, onClick, children }: { on: boolean; count?: number; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className={`win-nav${on ? " is-on" : ""}`} aria-pressed={on} onClick={onClick}>
      <span>{children}</span>{count !== undefined && <em>{count}</em>}
    </button>
  );
}

/** Compact age, as in the landing rows: now, 5m, 2h, 3d, 2w; past four weeks, the date. */
export function ago(d: string | Date, locale: string, now = Date.now()): string {
  const s = Math.max(0, (now - new Date(d).getTime()) / 1000);
  const it = locale === "it";
  if (s < 60) return it ? "ora" : "now";
  if (s < 3600) return `${Math.floor(s / 60)}${it ? " min" : "m"}`;
  if (s < 86400) return `${Math.floor(s / 3600)}${it ? " h" : "h"}`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}${it ? " g" : "d"}`;
  if (s < 86400 * 28) return `${Math.floor(s / (86400 * 7))}${it ? " sett" : "w"}`;
  return new Date(d).toLocaleDateString(it ? "it-IT" : "en-GB", { day: "numeric", month: "short" });
}

/** Day heading for grouped feeds: Today, Yesterday, or the date. */
export function dayLabel(d: string | Date, locale: string, today: string, yesterday: string): string {
  const x = new Date(d); const n = new Date();
  const key = (v: Date) => `${v.getFullYear()}-${v.getMonth()}-${v.getDate()}`;
  if (key(x) === key(n)) return today;
  const y = new Date(n); y.setDate(n.getDate() - 1);
  if (key(x) === key(y)) return yesterday;
  return x.toLocaleDateString(locale === "it" ? "it-IT" : "en-GB", { weekday: "long", day: "numeric", month: "long" });
}
