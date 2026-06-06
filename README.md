# supertracing-poc

A standalone, offline, in-memory proof-of-concept for **supertracing**.

## The one thing it proves

A supertrace can express **"shared up to a fork, isolated after it, in both
content and authority"** — something a traditional session ID cannot do without
either:

- **conflating** the branches (one shared id → state and authority bleed across), or
- **orphaning** the fork (a fresh id → loses inherited history and authority).

A supertrace is a single-parent **tree** of nodes. Two edge methods: `child`
(advance) and `fork`. Authority resolution (`allow`) and content reads
(`readBranch`) both walk the **same** path-to-root, which is precisely why
"shared above the fork, isolated below it" holds identically for permissions and
for content.

## Run it

Requires [Bun](https://bun.sh) (already the runner here). **No install needed** —
the code imports only `bun:test` and the Web-standard `crypto` global.

```sh
bun test
```

Optional, requires `typescript` installed: `bun run typecheck` (type-checks the
framework-agnostic `src/` core).

> The runner is `bun test` purely because it needs zero dependencies and runs
> offline. `src/supertrace.ts` has no test-framework coupling, so the suite ports
> to vitest by changing one import (`bun:test` → `vitest`).

## Model (`src/supertrace.ts`)

| Type          | Shape                                                                    |
| ------------- | ------------------------------------------------------------------------ |
| `Node`        | `{ key, parentKey (null for root), method: "child" \| "fork", lexicon, origin }` |
| `Grant`       | `{ id, nodeKey, permission, grantedBy, revoked }`                        |
| `BranchState` | `{ nodeKey, data }`                                                      |
| authorizers   | `{ [authorizerName]: permissions[] }` — the ceiling of what it may grant |

## Operations

- `createSupertrace({ parentKey, method, lexicon, origin }) -> Node` — mints a
  **fresh** unique key (uuid), never a hash of the inputs, so concurrent forks
  never collide. Root has `parentKey = null`.
- `grant({ nodeKey, permission, authorizer }) -> Grant` — rejects unless the
  authorizer's config lists the permission (the "only an authorized authorizer
  can grant" guard).
- `allow({ nodeKey, permission }) -> boolean` — walks from the node up to the
  root; true iff some node on that path (inclusive) has a non-revoked grant.
- `revoke({ grantId }) -> void`
- `appendState({ nodeKey, data }) -> void`
- `readBranch({ nodeKey }) -> data[]` — content along the node's path to the
  root, so a sibling branch's writes never appear.

## The acceptance test (`test/acceptance.test.ts`) — this IS the spec

Tree built by the suite (`N` is the fork point):

```
root ─ s1 ─ s2 ─ N ┬─ A(fork) ─ A1
       │           └─ B(fork) ─ B1
       └ Z granted here (above the fork)
```

1. Create a root chat trace; advance a few linear `child` nodes.
2. Grant **Z** at an ancestor above the fork (`s1`); the authorizer must be
   permitted to grant Z.
3. Fork at `N` into branch **A** and branch **B** (two `fork` children, fresh keys).
4. `allow(Z)` is true on both A and B. — **shared-ancestor authority**
5. Grant **W** on a node below the fork, inside branch A. `allow(W)` is true on A
   and its descendants and **false on B**. — **post-fork authority isolation**
6. `appendState` on a node in A; `readBranch(B)` does not contain it.
   — **post-fork content isolation**
7. Revoke the **Z** grant at the common ancestor; `allow(Z)` is now false on both
   A and B. — **shared-ancestor revocation cascade**

**Load-bearing assertion (step 5):** the W grant must attach to a node *inside*
branch A, **never to N (the fork point)**; if W leaks to B the isolation claim is
dead. The test asserts this explicitly (`grantW.nodeKey === A.key`,
`!== N.key`, and `allow(W)` false on B, B1, and N).

## Out of scope

Config resolution, identify, live/sealed phases, OAuth/DIDs/token issuance, the
atproto permission grammar (simple named permissions are used instead), NSID
resolution, any query language, multi-parent DAGs, and any persistence beyond the
local in-memory store. No AI/LLM anywhere — the test is deterministic and offline.
