import { describe, it, expect, beforeEach } from "bun:test";
import { createStore, type SupertraceStore, type Node, type Grant } from "../src/supertrace";

/**
 * THE acceptance test — this IS the spec.
 *
 * It proves the one property: "shared up to a fork, isolated after it, in both
 * content and authority." A session ID cannot pass this set — conflating fails
 * steps 5 and 6, orphaning fails steps 4 and 7.
 */

// Authorizer ceilings (stubbed; no real OAuth/DIDs). Who may grant what.
const AUTHORIZERS = {
  rootAuthority: ["Z"], // permitted to grant Z (the shared-ancestor authority)
  branchAuthority: ["W"], // permitted to grant W (the post-fork authority)
};

interface World {
  s: SupertraceStore;
  // shared spine, root -> s1 -> s2 -> N, where N is the fork point:
  root: Node;
  s1: Node;
  s2: Node;
  N: Node;
  A: Node; // branch A: fork-child of N
  A1: Node; // descendant of A
  B: Node; // branch B: fork-child of N
  B1: Node; // descendant of B
  grantZ: Grant; // Z, granted above the fork (on s1)
}

/**
 * Steps 1-3 plus the step-2 grant: a forked world that is shared up to N, with
 * Z granted above the fork. Rebuilt fresh before every test so each assertion
 * stands on its own (a failure points at exactly one step).
 */
function setup(): World {
  const s = createStore({ authorizers: AUTHORIZERS });

  // 1. Create a root chat trace; advance a few linear "child" nodes.
  const root = s.createSupertrace({ parentKey: null, method: "child", lexicon: "chat.thread", origin: "tenant-1" });
  const s1 = s.createSupertrace({ parentKey: root.key, method: "child", lexicon: "chat.message", origin: "tenant-1" });
  const s2 = s.createSupertrace({ parentKey: s1.key, method: "child", lexicon: "chat.message", origin: "tenant-1" });
  const N = s.createSupertrace({ parentKey: s2.key, method: "child", lexicon: "chat.message", origin: "tenant-1" });

  // 2. Grant Z at an ancestor ABOVE the fork point (s1), via an authorizer
  //    that is permitted to grant Z.
  const grantZ = s.grant({ nodeKey: s1.key, permission: "Z", authorizer: "rootAuthority" });

  // 3. Fork at N into branch A and branch B: two "fork" children of N, each a
  //    fresh key. (Plus one descendant per branch, to test downward inheritance.)
  const A = s.createSupertrace({ parentKey: N.key, method: "fork", lexicon: "chat.message", origin: "tenant-1" });
  const A1 = s.createSupertrace({ parentKey: A.key, method: "child", lexicon: "chat.message", origin: "tenant-1" });
  const B = s.createSupertrace({ parentKey: N.key, method: "fork", lexicon: "chat.message", origin: "tenant-1" });
  const B1 = s.createSupertrace({ parentKey: B.key, method: "child", lexicon: "chat.message", origin: "tenant-1" });

  return { s, root, s1, s2, N, A, A1, B, B1, grantZ };
}

describe("supertracing: shared up to a fork, isolated after it", () => {
  let w: World;
  beforeEach(() => {
    w = setup();
  });

  it("steps 1-3: the fork mints two fresh keys under one parent (single-parent tree, no collision)", () => {
    expect(w.root.parentKey).toBeNull(); // root has no parent
    // both branches are "fork" children of the SAME fork point N
    expect(w.A.method).toBe("fork");
    expect(w.B.method).toBe("fork");
    expect(w.A.parentKey).toBe(w.N.key);
    expect(w.B.parentKey).toBe(w.N.key);
    // fresh keys: the two forks never collide, and neither one is the fork point
    expect(w.A.key).not.toBe(w.B.key);
    expect(w.A.key).not.toBe(w.N.key);
    expect(w.B.key).not.toBe(w.N.key);
  });

  it("step 4 [shared-ancestor authority]: allow(Z) is true on BOTH A and B", () => {
    expect(w.s.allow({ nodeKey: w.A.key, permission: "Z" })).toBe(true);
    expect(w.s.allow({ nodeKey: w.B.key, permission: "Z" })).toBe(true);
    // and it inherits all the way down each branch
    expect(w.s.allow({ nodeKey: w.A1.key, permission: "Z" })).toBe(true);
    expect(w.s.allow({ nodeKey: w.B1.key, permission: "Z" })).toBe(true);
  });

  it("step 5 [post-fork authority isolation] *** LOAD-BEARING ***: W granted inside A never resolves on B", () => {
    // Grant W BELOW the fork, INSIDE branch A (on A — a fork-child of N, not N).
    const grantW = w.s.grant({ nodeKey: w.A.key, permission: "W", authorizer: "branchAuthority" });

    // LOAD-BEARING: the W grant attaches to a node inside branch A, NEVER to N
    // (the fork point). If it leaked to N it would bleed into B.
    expect(grantW.nodeKey).toBe(w.A.key);
    expect(grantW.nodeKey).not.toBe(w.N.key);

    // allow(W) is true on A and its descendants...
    expect(w.s.allow({ nodeKey: w.A.key, permission: "W" })).toBe(true);
    expect(w.s.allow({ nodeKey: w.A1.key, permission: "W" })).toBe(true);

    // ...and FALSE on B and its descendants. This is the assertion that, if it
    // fails, kills the whole isolation claim: W must never appear on B.
    expect(w.s.allow({ nodeKey: w.B.key, permission: "W" })).toBe(false);
    expect(w.s.allow({ nodeKey: w.B1.key, permission: "W" })).toBe(false);

    // It must also not leak UP to the fork point or the shared spine.
    expect(w.s.allow({ nodeKey: w.N.key, permission: "W" })).toBe(false);
    expect(w.s.allow({ nodeKey: w.s1.key, permission: "W" })).toBe(false);
  });

  it("step 6 [post-fork content isolation]: appendState in A does not appear in readBranch(B)", () => {
    // A write above the fork is shared content; a write in A is post-fork content.
    w.s.appendState({ nodeKey: w.s1.key, data: "shared-before-fork" });
    w.s.appendState({ nodeKey: w.A1.key, data: "A-only-after-fork" });

    const branchA = w.s.readBranch({ nodeKey: w.A1.key });
    const branchB = w.s.readBranch({ nodeKey: w.B1.key });

    // shared-up-to-the-fork content reaches both branches
    expect(branchA).toContain("shared-before-fork");
    expect(branchB).toContain("shared-before-fork");

    // post-fork content is isolated: B never contains A's write
    expect(branchA).toContain("A-only-after-fork");
    expect(branchB).not.toContain("A-only-after-fork");
  });

  it("step 7 [shared-ancestor revocation cascade]: revoking Z flips allow(Z) to false on BOTH A and B", () => {
    // precondition: both currently resolve Z
    expect(w.s.allow({ nodeKey: w.A.key, permission: "Z" })).toBe(true);
    expect(w.s.allow({ nodeKey: w.B.key, permission: "Z" })).toBe(true);

    w.s.revoke({ grantId: w.grantZ.id });

    expect(w.s.allow({ nodeKey: w.A.key, permission: "Z" })).toBe(false);
    expect(w.s.allow({ nodeKey: w.B.key, permission: "Z" })).toBe(false);
    // the cascade reaches descendants too
    expect(w.s.allow({ nodeKey: w.A1.key, permission: "Z" })).toBe(false);
    expect(w.s.allow({ nodeKey: w.B1.key, permission: "Z" })).toBe(false);
  });

  it("guard: an authorizer cannot grant a permission outside its configured ceiling", () => {
    // branchAuthority may grant W, not Z
    expect(() => w.s.grant({ nodeKey: w.N.key, permission: "Z", authorizer: "branchAuthority" })).toThrow();
    // an unknown authorizer may grant nothing
    expect(() => w.s.grant({ nodeKey: w.N.key, permission: "Z", authorizer: "nobody" })).toThrow();
  });
});
