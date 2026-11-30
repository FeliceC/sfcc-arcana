import { useState } from "react";
import { api, can, formatValue, type Changeset, type ChangesetItem, type Definition, type Grant, type Suggestion, type User } from "./api";
import { DiffValue } from "./DiffValue";
import { useI18n } from "./i18n";
import { Chip, ago, type ChipKind } from "./ui";
import { ValueEditor } from "./ValueEditor";
import type { RunAction } from "./Changesets";

const STATUS_CHIP: Record<Suggestion["status"], ChipKind> = { open: "work", applied: "done", dismissed: "plain" };

/** The key a suggestion shares with the item it is about; item ids change when the author edits. */
export const valueKey = (row: Pick<ChangesetItem, "siteId" | "definitionId" | "instanceType" | "locale">) =>
  `${row.siteId}|${row.definitionId}|${row.instanceType}|${row.locale}`;

/** How many suggestions still wait for an answer, counting only those on values still in the changeset. */
export function OpenSuggestionsChip({ suggestions, items }: { suggestions: Suggestion[]; items: ChangesetItem[] }) {
  const { t } = useI18n();
  const itemKeys = new Set(items.map(valueKey));
  const openCount = suggestions.filter((suggestion) => suggestion.status === "open" && itemKeys.has(valueKey(suggestion))).length;
  if (openCount === 0) return null;
  return <> <Chip kind="work">{openCount === 1 ? t("sug.openCount1") : t("sug.openCountN", { n: openCount })}</Chip></>;
}

/** The suggestions on one value of a changeset, and the form to add one. */
export function ItemSuggestions({ item, definition, suggestions, changeset, me, grants, busy, act }: {
  item: ChangesetItem; definition?: Definition; suggestions: Suggestion[]; changeset: Changeset; me: User; grants: Grant[];
  busy: boolean; act: RunAction;
}) {
  const { t } = useI18n();
  const [writing, setWriting] = useState(false);
  const isChangesetAuthor = changeset.authorId === me.id;
  const maySuggest = changeset.status === "in_review" && (isChangesetAuthor
    || can(grants, "approve", { siteId: item.siteId, groupId: definition?.groupId, instanceType: item.instanceType }));
  if (suggestions.length === 0 && !maySuggest) return null;
  const secret = item.secret || !!definition?.isSecret;
  return (
    <div className="sug">
      {suggestions.map((suggestion) => (
        <SuggestionEntry key={suggestion.id} suggestion={suggestion} item={item} busy={busy} act={act}
          mayApply={isChangesetAuthor && changeset.status !== "published" && changeset.status !== "rolled_back"}
          mayDismiss={isChangesetAuthor || suggestion.authorId === me.id} />
      ))}
      {maySuggest && !writing && (
        <button type="button" className="btn ghost small sug-start" onClick={() => setWriting(true)}>{t("sug.suggest")}</button>
      )}
      {maySuggest && writing && (
        <SuggestionForm item={item} definition={secret ? undefined : definition} busy={busy} onCancel={() => setWriting(false)}
          onSend={(comment, value) => act(async () => {
            await api.suggest(changeset.id, { siteId: item.siteId, definitionId: item.definitionId, instanceType: item.instanceType, locale: item.locale, comment, ...value });
            setWriting(false);
          }, t("sug.sent"))} />
      )}
    </div>
  );
}

function SuggestionEntry({ suggestion, item, mayApply, mayDismiss, busy, act }: {
  suggestion: Suggestion; item: ChangesetItem; mayApply: boolean; mayDismiss: boolean; busy: boolean; act: RunAction;
}) {
  const { t, locale } = useI18n();
  const isOpen = suggestion.status === "open";
  const suggested = formatValue(suggestion.valuePlain);
  return (
    <article className={`sug-item is-${suggestion.status}`}>
      <div className="sug-by">
        <b>{suggestion.author}</b>
        <time dateTime={suggestion.createdAt}>{ago(suggestion.createdAt, locale)}</time>
        <Chip kind={STATUS_CHIP[suggestion.status]}>{t(`sug.status.${suggestion.status}`)}</Chip>
      </div>
      <p className="sug-msg">{suggestion.comment}</p>
      {suggestion.hasValue && (
        <div className="sug-value" aria-label={t("sug.suggestedValue")}>
          {suggested ? <DiffValue value={suggested} other={formatValue(item.valuePlain)} side="after" /> : <i className="muted">{t("common.empty")}</i>}
        </div>
      )}
      {isOpen && (
        <div className="sug-actions">
          {mayApply && suggestion.hasValue && (
            <button type="button" className="btn small primary" disabled={busy} onClick={() => act(() => api.applySuggestion(suggestion.id), t("sug.appliedToast"))}>{t("sug.apply")}</button>
          )}
          {mayDismiss && (
            <button type="button" className="btn small ghost" disabled={busy} onClick={() => act(() => api.dismissSuggestion(suggestion.id), t("sug.dismissedToast"))}>{t("sug.dismiss")}</button>
          )}
        </div>
      )}
    </article>
  );
}

/** Without a definition (a secret, or one not loaded) the form takes a comment only. */
function SuggestionForm({ item, definition, busy, onSend, onCancel }: {
  item: ChangesetItem; definition?: Definition; busy: boolean;
  onSend: (comment: string, value: { value?: unknown }) => void; onCancel: () => void;
}) {
  const { t } = useI18n();
  const [comment, setComment] = useState("");
  const [proposed, setProposed] = useState<{ value: unknown } | null>(null);
  const [editingValue, setEditingValue] = useState(false);
  const trimmed = comment.trim();
  return (
    <div className="sug-form">
      <textarea className="input" autoFocus maxLength={2000} placeholder={t("sug.commentPlaceholder")} aria-label={t("sug.comment")}
        value={comment} onChange={(event) => setComment(event.target.value)} />
      {!definition && <span className="hint">{t("sug.commentOnly")}</span>}
      {definition && editingValue && (
        <ValueEditor def={definition} initial={proposed ? proposed.value : item.valuePlain} saveLabel={t("sug.useValue")}
          onSave={(value) => { setProposed({ value }); setEditingValue(false); }} onCancel={() => setEditingValue(false)} />
      )}
      {definition && !editingValue && proposed && (
        <div className="sug-proposed">
          <span className="sug-value">{formatValue(proposed.value) || <i className="muted">{t("common.empty")}</i>}</span>
          <button type="button" className="btn ghost small" onClick={() => setEditingValue(true)}>{t("sug.changeValue")}</button>
          <button type="button" className="btn ghost small" onClick={() => setProposed(null)}>{t("sug.removeValue")}</button>
        </div>
      )}
      <div className="sug-actions">
        {definition && !editingValue && !proposed && (
          <button type="button" className="btn small" onClick={() => setEditingValue(true)}>{t("sug.addValue")}</button>
        )}
        <span className="spacer" />
        <button type="button" className="btn small ghost" onClick={onCancel}>{t("common.cancel")}</button>
        <button type="button" className="btn small primary" disabled={busy || !trimmed || editingValue}
          onClick={() => onSend(trimmed, proposed ?? {})}>{t("sug.send")}</button>
      </div>
    </div>
  );
}
