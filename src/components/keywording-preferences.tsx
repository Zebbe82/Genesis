"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DEFAULT_KEYWORDING_OPTIONS,
  MAX_KEYWORD_COUNT,
  MIN_KEYWORD_COUNT,
  parseKeywordingOptions,
  validKeywordRange,
  type KeywordingOptions,
} from "@/lib/keywording-options";

const control = "h-9 w-full rounded-lg border border-border bg-[var(--field)] px-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-primary";
const titleModes = ["Short", "Similar to description", "Same as description"];
const titleSummary = ["Short title", "Title similar to description", "Title matches description"];
const descriptionLengths = ["Short", "Medium", "Long"];

export function KeywordingPreferences() {
  const [saved, setSaved] = useState<KeywordingOptions | null>(null);
  const [draft, setDraft] = useState<KeywordingOptions>({ ...DEFAULT_KEYWORDING_OPTIONS });
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const valid = validKeywordRange(draft.minKeywords, draft.maxKeywords);
  const dirty = saved !== null && JSON.stringify(saved) !== JSON.stringify(draft);

  useEffect(() => {
    const abort = new AbortController();
    void fetch("/api/settings", { cache: "no-store", signal: abort.signal })
      .then(async response => {
        if (!response.ok) throw new Error("Could not load keywording preferences.");
        const payload = await response.json() as { keywording?: unknown };
        if (abort.signal.aborted) return;
        const options = parseKeywordingOptions(payload.keywording);
        setSaved(options);
        setDraft(options);
      })
      .catch(() => {
        if (!abort.signal.aborted) setError("Could not load keywording preferences.");
      });
    return () => abort.abort();
  }, []);

  function change<K extends keyof KeywordingOptions>(key: K, value: KeywordingOptions[K]) {
    setDraft(current => ({ ...current, [key]: value }));
    setMessage("");
    setError("");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid || !dirty || saving) return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch("/api/settings", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keywording: draft }),
      });
      if (!response.ok) throw new Error("Could not save keywording preferences.");
      const payload = await response.json() as { keywording?: unknown };
      const options = parseKeywordingOptions(payload.keywording);
      setSaved(options);
      setDraft(options);
      setMessage("Saved for new batches.");
    } catch {
      setError("Could not save keywording preferences. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <details className="rounded-lg border border-border bg-card px-3 py-2">
      <summary className="cursor-pointer text-sm font-semibold text-foreground">PhotoKeyworder preferences</summary>
      {saved ? (
        <p className="mt-1 text-xs text-muted-foreground">
          {saved.minKeywords === saved.maxKeywords ? saved.minKeywords : saved.minKeywords + "–" + saved.maxKeywords} keywords · {titleSummary[saved.titleMode]} · {descriptionLengths[saved.descriptionLength]} description
        </p>
      ) : null}
      <form className="mt-3 space-y-2" onSubmit={event => void save(event)}>
        <fieldset disabled={!saved || saving} className="grid gap-3">
          <legend className="sr-only">Keywording preferences for new batches</legend>
          <div className="grid grid-cols-2 gap-2">
            {(["minKeywords", "maxKeywords"] as const).map(key => (
              <label key={key} className="grid gap-1 text-sm">
                {key === "minKeywords" ? "Minimum keywords" : "Maximum keywords"}
                <input className={control} type="number" min={MIN_KEYWORD_COUNT} max={MAX_KEYWORD_COUNT} step={1}
                  value={Number.isFinite(draft[key]) ? draft[key] : ""} aria-invalid={!valid}
                  onChange={event => change(key, event.currentTarget.valueAsNumber)} />
              </label>
            ))}
            <label className="grid gap-1 text-sm">
              Title length
              <select className={control} value={draft.titleMode} onChange={event => change("titleMode", Number(event.target.value) as KeywordingOptions["titleMode"])}>
                {titleModes.map((mode, index) => <option key={mode} value={index}>{mode}</option>)}
              </select>
            </label>
            <label className="grid gap-1 text-sm">
              Description length
              <select className={control} value={draft.descriptionLength} onChange={event => change("descriptionLength", Number(event.target.value) as KeywordingOptions["descriptionLength"])}>
                {descriptionLengths.map((length, index) => <option key={length} value={index}>{length}</option>)}
              </select>
            </label>
          </div>
          <label className="grid gap-1 text-sm">
            Keyword format
            <select className={control} value={draft.compoundKeywords ? "compound" : "single"}
              onChange={event => change("compoundKeywords", event.target.value === "compound")}>
              <option value="single">Single words</option>
              <option value="compound">Compound phrases</option>
            </select>
          </label>
          <details className="text-sm">
            <summary className="cursor-pointer text-muted-foreground">Advanced formatting</summary>
            <div className="mt-2 grid gap-2">
              <label className="grid gap-1">
                Always exclude these keywords
                <input className={control} type="text" placeholder="Comma-separated keywords" value={draft.excludeKeywords}
                  onChange={event => change("excludeKeywords", event.target.value)} />
              </label>
              {([
                ["avoidBrands", "Exclude brand names"],
                ["lowercase", "Use sentence case"],
                ["convertSpecialChars", "Convert accented characters to ASCII"],
              ] as const).map(([key, label]) => (
                <label className="flex items-center gap-2" key={key}>
                  <Checkbox checked={draft[key]} onCheckedChange={next => change(key, next === true)} />{label}
                </label>
              ))}
            </div>
          </details>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" disabled={!valid || !dirty || saving}>
              {saving ? "Saving…" : "Save preferences"}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => {
              setDraft({ ...DEFAULT_KEYWORDING_OPTIONS });
              setMessage("");
              setError("");
            }}>Restore stock defaults</Button>
          </div>
        </fieldset>
        {error ? <p className="text-xs text-red-300" role="alert">{error}</p> :
          <p className="text-xs text-muted-foreground" role="status">
            {!valid ? "Enter a range from 5 to 50 with the minimum first." :
              dirty ? "Save to use these preferences for new batches." : message}
          </p>}
      </form>
    </details>
  );
}
