/**
 * Fixed, offline "research corpus" + stub tools. No network, no AI, fully
 * deterministic — the POC asserts on trace shape and projection resolution, not
 * on output quality. The agent reaches all of this only through gated RPCs
 * (app.research.search / .fetch / .premiumdata).
 */

export interface Doc {
  id: string;
  title: string;
  snippet: string;
  source: string; // the lexicon method that surfaced it
}

// app.research.search — sub-question query -> hits
const SEARCH_INDEX: Record<string, Doc[]> = {
  "battery chemistries for grid storage": [
    { id: "li-ion", title: "Lithium-ion for grid storage", snippet: "High round-trip efficiency; best at 1-4h.", source: "app.research.search" },
    { id: "flow", title: "Vanadium flow batteries", snippet: "Decoupled power/energy; strong at 6-12h.", source: "app.research.search" },
  ],
  "economics of long-duration storage": [
    { id: "lcos", title: "Levelized cost of storage (LCOS)", snippet: "Falls with cycle count; chemistry-dependent.", source: "app.research.search" },
    { id: "iron-air", title: "Iron-air for multi-day storage", snippet: "Very low $/kWh, low efficiency, multi-day.", source: "app.research.search" },
  ],
};

// app.research.fetch — doc id -> full body
const FETCH_INDEX: Record<string, string> = {
  "li-ion": "Lithium-ion dominates 1-4h grid storage on cost and efficiency.",
  "flow": "Flow batteries decouple power and energy, favoring 6-12h durations.",
  "lcos": "LCOS = lifetime cost / lifetime energy throughput.",
  "iron-air": "Iron-air targets ~100-hour storage at very low capital cost.",
};

// app.research.premiumdata — entitlement-gated source (step 10, the auth lens)
const PREMIUM_INDEX: Record<string, Doc[]> = {
  "economics of long-duration storage": [
    { id: "ldes-2030", title: "2030 LDES cost forecast (premium)", snippet: "Proprietary $/kWh curve by chemistry to 2030.", source: "app.research.premiumdata" },
  ],
};

export function search(query: string): Doc[] {
  return SEARCH_INDEX[query] ?? [];
}

export function fetchDoc(id: string): string {
  return FETCH_INDEX[id] ?? `no document: ${id}`;
}

export function searchPremium(query: string): Doc[] {
  return PREMIUM_INDEX[query] ?? [];
}
