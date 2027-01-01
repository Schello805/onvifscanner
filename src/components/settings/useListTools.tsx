"use client";

import { useState } from "react";

type Value = string | number | null | undefined;
const collator = new Intl.Collator("de", { numeric: true, sensitivity: "base" });

export function useListTools<Row>(items: Row[], fields: Record<string, (row: Row) => Value>, search: (row: Row) => Value[], descending = false) {
  const [query, setQuery] = useState("");
  const [field, setField] = useState("");
  const [reverse, setReverse] = useState(descending);
  const labels = Object.keys(fields);
  const selected = field || labels[0];
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const rows = items.filter(item => {
    if (!terms.length) return true;
    const text = search(item).join(" ").toLowerCase();
    return terms.every(term => text.includes(term));
  }).sort((left, right) => {
    const first = fields[selected](left);
    const second = fields[selected](right);
    if (first == null || second == null) return Number(first == null) - Number(second == null);
    const comparison = typeof first === "number" && typeof second === "number"
      ? first - second : collator.compare(String(first), String(second));
    return reverse ? -comparison : comparison;
  });
  const style = "min-h-11 rounded-lg border border-slate-700 bg-slate-950 px-3 text-xs text-slate-200 focus:border-cyan-400";
  const controls = <div className="flex flex-wrap items-center gap-2">
    <input type="search" aria-label="Liste durchsuchen" placeholder="Suchen …" value={query} onChange={event => setQuery(event.target.value)} className={style + " min-w-0 flex-auto basis-40"} />
    <select aria-label="Sortieren nach" className={style + " min-w-0 max-w-full flex-auto"} value={selected} onChange={event => setField(event.target.value)}>
      {labels.map(label => <option key={label}>{label}</option>)}
    </select>
    <button type="button" className={style} onClick={() => setReverse(!reverse)} aria-label={reverse ? "Aufsteigend sortieren" : "Absteigend sortieren"}>
      {reverse ? "↓ Absteigend" : "↑ Aufsteigend"}
    </button>
    <span className="text-xs text-slate-400">{rows.length} von {items.length}</span>
    {(query || field || reverse !== descending) && <button type="button" className="min-h-11 px-2 text-xs text-cyan-300" onClick={() => {
      setQuery(""); setField(""); setReverse(descending);
    }}>Zurücksetzen</button>}
  </div>;
  return { rows, controls, searching: terms.length > 0 };
}
