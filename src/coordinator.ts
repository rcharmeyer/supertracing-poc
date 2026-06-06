/**
 * Supertracing v1 — one address spine, six projections.
 *
 * v0 proved the topology (fork = shared-up-to / isolated-after, in authority and
 * content). v1 proves the thesis: a SINGLE supertrace, resolved by ONE generic
 * mechanism, simultaneously serves all six capabilities Harnestry wants —
 *
 *   1. config        — a value resolved at the address, inherited down the tree
 *   2. content        — message/blob storage at the address
 *   3. telemetry      — spans over the address's own lifecycle (the trace IS the telemetry)
 *   4. records         — immutable event-sourcing log; state = a fold over it
 *   5. version control — structural ops on the tree (fork = branch, seal = commit)
 *   6. tool RPCs       — invocations gated by what resolves at the address (auth)
 *
 * The load-bearing design fact: every read-projection is a thin lens over the
 * SAME `ancestry(node)` walk. `resolve()` computes that walk ONCE and hands the
 * very same array to each lens as `via`, so "config inheritance, telemetry
 * ancestry, record lineage, and auth scope resolve along the identical ancestor
 * chain" is true by construction — and assertable by reference equality.
 *
 * The agent is written against the `Coordinator` interface and holds nothing but
 * `Supertrace` handles: no config-id, no storage PK, no separate trace-id, no
 * stream-id. One handle indexes all six projections.
 */

export type Method = "child" | "fork";
export type Phase = "live" | "sealed";

/** The address handle the agent passes around. A Node is a Supertrace. */
export type Supertrace = { key: string; uri: string };

export interface Node extends Supertrace {
  key: string;
  uri: string; // trace://$origin/$lexicon/$key
  parentKey: string | null; // null only for a root
  method: Method; // the edge that minted this node
  lexicon: string; // NSID describing the node (e.g. app.research.task)
  origin: string; // authority tag (e.g. the authenticated user)
  phase: Phase; // live (mutable) | sealed (frozen, content-addressed)
  sealHash: string | null; // content address, assigned at seal
}

/** atproto-shaped rpc scope: restricted by lxm (method NSID) and/or aud (target). */
export interface RpcScope {
  lxm: string; // Lexicon Method NSID, or "*"
  aud: string; // target service identity, or "*"
}

export interface Grant {
  id: string;
  nodeKey: string;
  scope: RpcScope;
  grantedBy: string; // authorizer name
  revoked: boolean;
}

export interface TraceRecord {
  nodeKey: string;
  type: string;
  data: unknown;
}

export interface Span {
  nodeKey: string;
  name: string;
  attributes: Record<string, unknown>;
}

/** authorizer name -> the rpc scopes it is allowed to confer (its fixed ceiling). */
export type AuthorizerConfig = Record<string, RpcScope[]>;

// ---- resolution results. Every one carries `via`: the single ancestor chain
// the projection walked. The killer assertion checks these are the same array. ----
export interface Resolved<T> {
  value: T;
  via: string[];
}
export interface ConfigResolution {
  value: unknown;
  source: string | null; // node the value came from, or null if defaulted
  found: boolean;
  via: string[];
}
export interface AuthResolution {
  allowed: boolean;
  grant: Grant | null;
  via: string[];
}

/** The six read-projections, all bound to one shared `ancestry`/`via`. */
export interface ResolvedTrace {
  key: string;
  uri: string;
  ancestry: string[]; // [node, ..., root] — the ONE tree walk
  config(key: string, opts?: { default?: unknown }): ConfigResolution; // (1)
  content(): Resolved<unknown[]>; // (2)
  telemetry(): Resolved<Span[]>; // (3)
  records(opts?: { type?: string }): Resolved<TraceRecord[]>; // (4) the log
  fold<T>(reducer: (acc: T, rec: TraceRecord) => T, init: T): Resolved<T>; // (4) state = fold
  allows(lxm: string, aud: string): AuthResolution; // (6) the rpc gate
}

/** The generic resolve/store interface the agent is written against. */
export interface Coordinator {
  // (5) version control — structural ops on the tree
  createSupertrace(input: { parent: Supertrace | null; method: Method; lexicon: string; origin: string }): Node;
  advance(parent: Supertrace, opts?: { lexicon?: string; origin?: string }): Node;
  fork(parent: Supertrace, opts?: { lexicon?: string; origin?: string }): Node;
  seal(t: Supertrace): Node;
  // the one primitive every read-projection reuses
  ancestry(t: Supertrace): string[];
  // (1) config
  setConfig(t: Supertrace, key: string, value: unknown): void;
  // (2) content
  putContent(t: Supertrace, data: unknown): void;
  getContent(t: Supertrace): unknown[];
  // (4) records
  appendRecord(t: Supertrace, type: string, data: unknown): TraceRecord;
  // (3) telemetry
  emitSpan(t: Supertrace, name: string, attributes?: Record<string, unknown>): Span;
  // (6) auth / tool RPCs
  grant(input: { trace: Supertrace; scope: RpcScope; authorizer: string }): Grant;
  revoke(input: { grantId: string }): void;
  callRpc<T>(input: { trace: Supertrace; lxm: string; aud: string }, handler: () => T): T;
  // the unified resolve
  resolve(t: Supertrace): ResolvedTrace;
  // read helpers
  getNode(key: string): Node | undefined;
  listGrants(): Grant[];
}

// ---- scope algebra (atproto: full wildcards only; restricted by at least one) ----

/** Does an authorizer's ceiling scope cover (permit granting) a requested scope? */
function scopeCovers(ceiling: RpcScope, scope: RpcScope): boolean {
  return (ceiling.lxm === "*" || ceiling.lxm === scope.lxm) && (ceiling.aud === "*" || ceiling.aud === scope.aud);
}

/** Does a granted scope match a concrete (lxm, aud) invocation? */
function scopeMatches(grant: RpcScope, lxm: string, aud: string): boolean {
  return (grant.lxm === "*" || grant.lxm === lxm) && (grant.aud === "*" || grant.aud === aud);
}

// ---- content-addressing: a small, stable, dependency-free hash (toy SHA stand-in) ----

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  const obj = value as Record<string, unknown>;
  return "{" + Object.keys(obj).sort().map((k) => JSON.stringify(k) + ":" + canonical(obj[k])).join(",") + "}";
}

function stableHash(value: unknown): string {
  const str = canonical(value);
  let h = 0x811c9dc5; // FNV-1a 32-bit
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export class InMemoryCoordinator implements Coordinator {
  private nodes = new Map<string, Node>();
  private grants = new Map<string, Grant>();
  private configEntries: { nodeKey: string; key: string; value: unknown }[] = [];
  private contents: { nodeKey: string; data: unknown }[] = [];
  private records: TraceRecord[] = [];
  private spans: Span[] = [];
  private authorizers: Map<string, RpcScope[]>;

  constructor(config: { authorizers?: AuthorizerConfig } = {}) {
    this.authorizers = new Map(Object.entries(config.authorizers ?? {}));
  }

  // ---- (5) version control: structural ops on the tree ----

  createSupertrace(input: { parent: Supertrace | null; method: Method; lexicon: string; origin: string }): Node {
    const { parent, method, lexicon, origin } = input;
    if (parent && !this.nodes.has(parent.key)) throw new Error(`unknown parent: ${parent.key}`);
    // Fresh key (never a content hash) so concurrent same-method forks never collide.
    const key = crypto.randomUUID();
    const node: Node = {
      key,
      uri: `trace://${origin}/${lexicon}/${key}`,
      parentKey: parent ? parent.key : null,
      method,
      lexicon,
      origin,
      phase: "live",
      sealHash: null,
    };
    this.nodes.set(key, node);
    this.emitSpan(node, "node.created", { method, lexicon }); // every step is a span
    return node;
  }

  advance(parent: Supertrace, opts: { lexicon?: string; origin?: string } = {}): Node {
    const p = this.requireNode(parent.key);
    return this.createSupertrace({ parent, method: "child", lexicon: opts.lexicon ?? p.lexicon, origin: opts.origin ?? p.origin });
  }

  fork(parent: Supertrace, opts: { lexicon?: string; origin?: string } = {}): Node {
    const p = this.requireNode(parent.key);
    return this.createSupertrace({ parent, method: "fork", lexicon: opts.lexicon ?? p.lexicon, origin: opts.origin ?? p.origin });
  }

  seal(t: Supertrace): Node {
    const node = this.requireNode(t.key);
    if (node.phase === "sealed") return node;
    node.phase = "sealed";
    // version = commit: content-address the frozen artifact (its content + records).
    node.sealHash = stableHash({
      lexicon: node.lexicon,
      content: this.contents.filter((c) => c.nodeKey === node.key).map((c) => c.data),
      records: this.records.filter((r) => r.nodeKey === node.key).map((r) => ({ type: r.type, data: r.data })),
    });
    this.emitSpan(node, "node.sealed", { sealHash: node.sealHash });
    return node;
  }

  // ---- the ONE primitive every read-projection reuses ----

  ancestry(t: Supertrace): string[] {
    const path: string[] = [];
    let cursor: string | null = t.key;
    while (cursor !== null) {
      const node = this.nodes.get(cursor);
      if (!node) throw new Error(`unknown node: ${cursor}`);
      path.push(node.key);
      cursor = node.parentKey;
    }
    return path; // [node, ..., root]
  }

  // ---- (1) config (late-bound, mutable, fail-open) ----

  setConfig(t: Supertrace, key: string, value: unknown): void {
    this.requireLive(t.key);
    this.configEntries.push({ nodeKey: t.key, key, value });
  }

  // ---- (2) content ----

  putContent(t: Supertrace, data: unknown): void {
    this.requireLive(t.key); // sealed nodes are immutable
    this.contents.push({ nodeKey: t.key, data });
  }

  getContent(t: Supertrace): unknown[] {
    return this.contents.filter((c) => c.nodeKey === t.key).map((c) => c.data);
  }

  // ---- (4) records / event-sourcing ----

  appendRecord(t: Supertrace, type: string, data: unknown): TraceRecord {
    this.requireLive(t.key); // the log is append-only and frozen at seal
    const rec: TraceRecord = { nodeKey: t.key, type, data };
    this.records.push(rec);
    return rec;
  }

  // ---- (3) telemetry ----

  emitSpan(t: Supertrace, name: string, attributes: Record<string, unknown> = {}): Span {
    const span: Span = { nodeKey: t.key, name, attributes };
    this.spans.push(span);
    return span;
  }

  // ---- (6) auth / tool RPCs ----

  grant(input: { trace: Supertrace; scope: RpcScope; authorizer: string }): Grant {
    const { trace, scope, authorizer } = input;
    this.requireNode(trace.key);
    // atproto: an rpc permission must be restricted by at least one of lxm / aud.
    if (scope.lxm === "*" && scope.aud === "*") {
      throw new Error(`rpc scope must be restricted by lxm or aud (bare *:* not allowed)`);
    }
    // "only an authorized authorizer can grant", bounded by its fixed ceiling.
    const ceiling = this.authorizers.get(authorizer);
    if (!ceiling || !ceiling.some((s) => scopeCovers(s, scope))) {
      throw new Error(`authorizer "${authorizer}" may not grant ${scope.lxm}/${scope.aud}`);
    }
    const grant: Grant = { id: crypto.randomUUID(), nodeKey: trace.key, scope, grantedBy: authorizer, revoked: false };
    this.grants.set(grant.id, grant);
    this.emitSpan(trace, "grant.issued", { lxm: scope.lxm, aud: scope.aud, by: authorizer });
    return grant;
  }

  revoke(input: { grantId: string }): void {
    const grant = this.grants.get(input.grantId);
    if (!grant) throw new Error(`unknown grant: ${input.grantId}`);
    grant.revoked = true;
  }

  callRpc<T>(input: { trace: Supertrace; lxm: string; aud: string }, handler: () => T): T {
    const { trace, lxm, aud } = input;
    const decision = this.resolve(trace).allows(lxm, aud); // gate resolves along the same spine
    this.emitSpan(trace, "rpc.call", { lxm, aud, allowed: decision.allowed });
    if (!decision.allowed) throw new Error(`rpc denied: ${lxm} (aud ${aud})`);
    return handler();
  }

  // ---- the unified resolve: ONE ancestry walk, six lenses bound to it ----

  resolve(t: Supertrace): ResolvedTrace {
    const node = this.requireNode(t.key);
    const via = this.ancestry(t); // computed ONCE; the same array flows to every lens
    const onPath = new Set(via);
    const rootFirst = [...via].reverse();
    const nearest = (k: string) => via.indexOf(k); // smaller index = nearer the node
    const self = this;

    return {
      key: node.key,
      uri: node.uri,
      ancestry: via,

      config(key, opts) {
        // nearest ancestor on the path that sets the key wins; latest write at
        // that node wins (config is late-bound / mutable). Fail-open otherwise.
        let best: { nodeKey: string; value: unknown } | null = null;
        let bestIdx = Infinity;
        for (const e of self.configEntries) {
          if (e.key !== key || !onPath.has(e.nodeKey)) continue;
          const i = nearest(e.nodeKey);
          if (i <= bestIdx) {
            bestIdx = i;
            best = { nodeKey: e.nodeKey, value: e.value };
          }
        }
        if (best) return { value: best.value, source: best.nodeKey, found: true, via };
        return { value: opts?.default, source: null, found: false, via }; // fail-open
      },

      content() {
        const items = rootFirst.flatMap((k) => self.contents.filter((c) => c.nodeKey === k).map((c) => c.data));
        return { value: items, via };
      },

      telemetry() {
        const spans = rootFirst.flatMap((k) => self.spans.filter((s) => s.nodeKey === k));
        return { value: spans, via };
      },

      records(opts) {
        const recs = rootFirst.flatMap((k) => self.records.filter((r) => r.nodeKey === k && (!opts?.type || r.type === opts.type)));
        return { value: recs, via };
      },

      fold(reducer, init) {
        const recs = rootFirst.flatMap((k) => self.records.filter((r) => r.nodeKey === k));
        return { value: recs.reduce(reducer, init), via };
      },

      allows(lxm, aud) {
        for (const k of via) {
          for (const grant of self.grants.values()) {
            if (grant.revoked || grant.nodeKey !== k) continue;
            if (scopeMatches(grant.scope, lxm, aud)) return { allowed: true, grant, via };
          }
        }
        return { allowed: false, grant: null, via };
      },
    };
  }

  // ---- read helpers ----

  getNode(key: string): Node | undefined {
    return this.nodes.get(key);
  }

  listGrants(): Grant[] {
    return [...this.grants.values()];
  }

  private requireNode(key: string): Node {
    const node = this.nodes.get(key);
    if (!node) throw new Error(`unknown node: ${key}`);
    return node;
  }

  private requireLive(key: string): Node {
    const node = this.requireNode(key);
    if (node.phase === "sealed") throw new Error(`node is sealed (immutable): ${key}`);
    return node;
  }
}
