# supertracing-poc

A standalone, offline, in-memory proof-of-concept for **supertracing** — a
single composable address (a tree of nodes) that every concern keys on, instead
of each subsystem inventing its own id.

Two POCs live here, built in sequence:

- **v0 — the auth spine** (`src/supertrace.ts`): proves the topology. A fork is
  *shared up to the fork, isolated after it, in both authority and content* —
  the thing a session id cannot express. Seven-step test. (Proven; kept as the
  foundation.)
- **v1 — the deep-research agent** (`src/coordinator.ts`, `src/agent.ts`): proves
  the thesis. *One* supertrace, resolved by *one* generic mechanism,
  simultaneously serves **six projections** across a realistic agent workflow,
  with the agent code holding no identifier of its own.

## Run it

Requires [Bun](https://bun.sh). **No install needed** — the code imports only
`bun:test` and the Web-standard `crypto` global.

```sh
bun test                      # all 28 tests (v0 + v1)
bun test test/stage-a-spine.test.ts   # a single stage
bun run typecheck             # optional; needs `typescript` installed
```

---

## v1 — one address spine, six projections

A single supertrace, resolved once, serves all six capabilities Harnestry wants.
Each is a thin lens over the **same** `ancestry(node)` walk:

| # | Projection | How it rides the trace |
|---|------------|------------------------|
| 1 | **config** | a value resolved at the address, inherited down the tree (fail-open) |
| 2 | **content** | message/blob storage at the address |
| 3 | **telemetry** | spans over the address's own lifecycle (the trace *is* the telemetry) |
| 4 | **records** | immutable event-sourcing log; state = a fold over it |
| 5 | **version control** | structural ops on the tree (`fork` = branch, `seal` = commit) |
| 6 | **tool RPCs** | invocations gated by what resolves at the address (auth, atproto `lxm`/`aud`) |

The agent is written against the generic `Coordinator` interface and holds
nothing but `Supertrace` handles — **no config-id, no storage PK, no separate
trace-id, no stream-id.** One handle indexes all six projections.

### The flow (deep-research assistant)

An authenticated user asks the agent to research a topic and draft a brief. Every
step rides the same trace tree (`src/agent.ts`):

1. **Kickoff** — create the workflow root `trace://{user}/app.research.task/{key}`; resolve config (depth, model, sources, format). *(config; identity from the authed user)*
2. **Fan-out** — decompose into sub-question nodes; they inherit task config. *(fork/fan-out; config inheritance)*
3. **Gather** — each sub-question calls gated `app.research.search`/`.fetch`; results become immutable records + stored content + spans. *(RPCs; records; telemetry; content)*
4. **Branch a hypothesis** — fork one sub-question into two interpretations; both share gathered context, findings on A never pollute B. *(version control; the v0 differentiator)*
5. **Synthesize** — fold each branch's records into a section; store the draft as content. *(event-sourcing fold; content)*
6. **Revise** — seal a section as a checkpoint, fork from it, regenerate only that section; the revision supersedes (copy-on-write, no merge). *(version control)*
7. **Config change** — user bumps depth mid-run; the subtree re-resolves; a missing key fails open to a default. *(config, value changes)*
8. **Seal** — the final brief seals: immutable, content-addressed, versioned. *(live/sealed; commit)*
9. **Telemetry** — the whole run is one trace; every step/tool-call/fork is a span. *(telemetry, on the same tree)*
10. **Auth lens** — a premium source is denied for a free user, allowed after an entitlement grant. *(auth = the RPC gate, proportionate)*

### The killer assertion (`test/flow-and-killer.test.ts`)

At a deep sub-task node, **config inheritance, telemetry ancestry, record
lineage, and auth scope all resolve along the IDENTICAL ancestor chain — one
tree walk reused by every projection.** Proven by reference identity:

```ts
const r = coord.resolve(deepNode);
expect(r.config("depth").via).toBe(r.ancestry); // same array object…
expect(r.telemetry().via).toBe(r.ancestry);     // …reused by…
expect(r.records().via).toBe(r.ancestry);       // …every…
expect(r.allows("app.research.search","corpus").via).toBe(r.ancestry); // …projection
```

If that holds, the thesis holds: one spine, six projections, separated from code.
A second test asserts the agent's outputs are all `trace://` addresses keyed back
into the store — no foreign identifier anywhere.

### Staging (each green before the next)

- **Stage A** (`test/stage-a-spine.test.ts`) — steps 1-3, 9: the spine. Every projection except fork/seal exists and shares the trace.
- **Stage B** (`test/stage-b-version.test.ts`) — steps 4, 6: fork isolation, revise-via-fork, seal.
- **Stage C** (`test/stage-c-synthesis-auth.test.ts`) — steps 5, 7, 8, 10: fold, config change/fail-open, seal, auth lens.
- **Flow + killer** (`test/flow-and-killer.test.ts`) — the whole agent run plus the killer assertion.

### Model (`src/coordinator.ts`)

- **Node** `{ key, uri, parentKey, method: child|fork, lexicon (NSID), origin, phase: live|sealed, sealHash }`
- **Grant** `{ id, nodeKey, scope: { lxm, aud }, grantedBy, revoked }` — atproto rpc shape; restricted by at least one of lxm/aud; full wildcards only.
- **TraceRecord** / **Span** / config entries / content — all keyed by `nodeKey`.
- `resolve(trace)` returns a `ResolvedTrace` exposing all six lenses bound to one
  `ancestry`. `Coordinator` is the interface the agent is written against;
  `InMemoryCoordinator` is the store.

---

## v0 — the auth spine (`src/supertrace.ts`, `test/acceptance.test.ts`)

The seven-step fork test, kept as the proven foundation:

1. Root chat trace; advance a few linear `child` nodes.
2. Grant **Z** at an ancestor above the fork (authorizer must be permitted).
3. Fork at `N` into branch **A** and branch **B** (fresh keys).
4. `allow(Z)` true on both A and B. — *shared-ancestor authority*
5. Grant **W** inside A; true on A and descendants, **false on B**. — *post-fork authority isolation (load-bearing)*
6. `appendState` in A; `readBranch(B)` excludes it. — *post-fork content isolation*
7. Revoke Z; `allow(Z)` flips false on both. — *revocation cascade*

---

## Out of scope (both POCs)

Merges / DAG joins (no two-parent nodes — revisions supersede via fork). Real
AI (search is a fixed corpus, "synthesis" is a deterministic fold). The full
atproto permission grammar (simple named scopes + the rpc `lxm`/`aud` shape are
enough), real OAuth/DIDs, NSID resolution, any query language, scale/durability,
and persistence beyond the local in-memory store. The test path is deterministic
and offline, with no LLM anywhere.

## Layout

```
src/supertrace.ts      v0 — auth spine (tree + grants + allow/readBranch)
src/coordinator.ts     v1 — six projections + the one generic `resolve`
src/agent.ts           v1 — the deep-research agent (the flow)
src/corpus.ts          v1 — fixed offline corpus + stub tools
test/acceptance.test.ts            v0 seven-step test
test/stage-a-spine.test.ts         v1 Stage A
test/stage-b-version.test.ts       v1 Stage B
test/stage-c-synthesis-auth.test.ts  v1 Stage C
test/flow-and-killer.test.ts       v1 full flow + killer assertion
```
