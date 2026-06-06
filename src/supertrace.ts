/**
 * Supertracing — minimal in-memory proof-of-concept.
 *
 * The one thing this proves: a supertrace can express "shared up to a fork,
 * isolated after it, in BOTH content and authority" — something a traditional
 * session ID cannot do without either conflating the branches (shared id, state
 * bleeds across) or orphaning the fork (fresh id, loses inherited history and
 * authority).
 *
 * The whole mechanism is a single-parent tree plus one shared primitive:
 * `pathToRoot`. Authority resolution (`allow`) and content reads (`readBranch`)
 * both walk that same path, which is exactly why "shared above the fork,
 * isolated below it" holds identically for permissions and for content.
 */

export type Method = "child" | "fork";

/** A node in the supertrace tree. Single parent only (no DAG, no multi-parent). */
export interface Node {
  key: string;
  parentKey: string | null; // null only for the root
  method: Method; // the edge that created this node: "child" (advance) | "fork"
  lexicon: string; // string tag (e.g. a lexicon/schema name)
  origin: string; // tenant / authority tag
}

/** A permission grant attached to one node. Inherits downward via `allow`. */
export interface Grant {
  id: string;
  nodeKey: string;
  permission: string; // simple named permission (e.g. "Z", "W")
  grantedBy: string; // the authorizer that conferred it
  revoked: boolean;
}

/** Per-branch content used to demonstrate post-fork content isolation. */
export interface BranchState {
  nodeKey: string;
  data: unknown;
}

/** Authorizer config: authorizer name -> the permissions it is allowed to grant. */
export type AuthorizerConfig = Record<string, Iterable<string>>;

export interface CreateSupertraceInput {
  parentKey: string | null;
  method: Method;
  lexicon: string;
  origin: string;
}

export interface SupertraceStore {
  createSupertrace(input: CreateSupertraceInput): Node;
  grant(input: { nodeKey: string; permission: string; authorizer: string }): Grant;
  allow(input: { nodeKey: string; permission: string }): boolean;
  revoke(input: { grantId: string }): void;
  appendState(input: { nodeKey: string; data: unknown }): void;
  readBranch(input: { nodeKey: string }): unknown[];
}

/**
 * Create a fresh, isolated supertrace store.
 *
 * State lives inside the closure, so every call yields an independent world —
 * which keeps the acceptance test deterministic and offline.
 */
export function createStore(config: { authorizers: AuthorizerConfig }): SupertraceStore {
  const nodes = new Map<string, Node>();
  const grants = new Map<string, Grant>();
  const states: BranchState[] = []; // append-ordered

  // Normalize the authorizer ceilings to sets for O(1) membership checks.
  const authorizers = new Map<string, Set<string>>();
  for (const [name, permissions] of Object.entries(config.authorizers)) {
    authorizers.set(name, new Set(permissions));
  }

  /** The path from a node up to the root, inclusive: [node, parent, ..., root]. */
  function pathToRoot(nodeKey: string): string[] {
    const path: string[] = [];
    let cursor: string | null = nodeKey;
    while (cursor !== null) {
      const node = nodes.get(cursor);
      if (!node) throw new Error(`unknown node: ${cursor}`);
      path.push(node.key);
      cursor = node.parentKey;
    }
    return path;
  }

  return {
    createSupertrace({ parentKey, method, lexicon, origin }) {
      if (parentKey !== null && !nodes.has(parentKey)) {
        throw new Error(`unknown parent: ${parentKey}`);
      }
      // Mint a FRESH unique key per node (never a hash of the inputs), so two
      // concurrent forks of the same parent can never collide.
      const node: Node = { key: crypto.randomUUID(), parentKey, method, lexicon, origin };
      nodes.set(node.key, node);
      return node;
    },

    grant({ nodeKey, permission, authorizer }) {
      // "Only an authorized authorizer can grant": reject anything outside the
      // authorizer's configured ceiling.
      const ceiling = authorizers.get(authorizer);
      if (!ceiling || !ceiling.has(permission)) {
        throw new Error(`authorizer "${authorizer}" may not grant permission "${permission}"`);
      }
      if (!nodes.has(nodeKey)) throw new Error(`unknown node: ${nodeKey}`);

      const grant: Grant = {
        id: crypto.randomUUID(),
        nodeKey,
        permission,
        grantedBy: authorizer,
        revoked: false,
      };
      grants.set(grant.id, grant);
      return grant;
    },

    allow({ nodeKey, permission }) {
      // True iff some node on the path to the root (inclusive) carries a
      // non-revoked grant for this permission. Grants inherit downward only,
      // so a grant below a fork is invisible to the sibling branch.
      const path = new Set(pathToRoot(nodeKey));
      for (const grant of grants.values()) {
        if (!grant.revoked && grant.permission === permission && path.has(grant.nodeKey)) {
          return true;
        }
      }
      return false;
    },

    revoke({ grantId }) {
      const grant = grants.get(grantId);
      if (!grant) throw new Error(`unknown grant: ${grantId}`);
      grant.revoked = true;
    },

    appendState({ nodeKey, data }) {
      if (!nodes.has(nodeKey)) throw new Error(`unknown node: ${nodeKey}`);
      states.push({ nodeKey, data });
    },

    readBranch({ nodeKey }) {
      // Follow this branch's own path to the root; a sibling branch's writes
      // live on nodes that are not on this path, so they never appear. Emitted
      // root-first, then in append order within each node.
      const rootFirst = pathToRoot(nodeKey).reverse(); // [root, ..., node]
      const out: unknown[] = [];
      for (const key of rootFirst) {
        for (const state of states) {
          if (state.nodeKey === key) out.push(state.data);
        }
      }
      return out;
    },
  };
}
