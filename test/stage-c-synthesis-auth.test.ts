import { describe, it, expect, beforeEach } from "bun:test";
import { InMemoryCoordinator, type Node } from "../src/coordinator";

const AUTHORIZERS = {
  platform: [{ lxm: "app.research.search", aud: "*" }, { lxm: "app.research.fetch", aud: "*" }],
  entitlements: [{ lxm: "app.research.premiumdata", aud: "*" }],
};

/**
 * Stage C — synthesis, config change, seal, and the auth lens
 * (flow steps 5, 7, 8, 10).
 */
describe("Stage C — fold/synthesis, config change, seal, auth lens", () => {
  let coord: InMemoryCoordinator;
  let task: Node;
  let deep: Node;

  beforeEach(() => {
    coord = new InMemoryCoordinator({ authorizers: AUTHORIZERS });
    task = coord.createSupertrace({ parent: null, method: "child", lexicon: "app.research.task", origin: "did:alice" });
    deep = coord.advance(coord.advance(task, { lexicon: "app.research.subquestion" }));
  });

  it("step 5 (synthesis): state is a deterministic fold over the record log", () => {
    coord.appendRecord(deep, "finding", { title: "f1" });
    coord.appendRecord(deep, "finding", { title: "f2" });
    coord.appendRecord(deep, "note", { title: "ignore-me" });
    const draft = coord.resolve(deep).fold<string[]>((acc, r) => {
      if (r.type === "finding") acc.push((r.data as { title: string }).title);
      return acc;
    }, []);
    expect(draft.value).toEqual(["f1", "f2"]);
  });

  it("step 7 (config change): re-set depth re-resolves on the subtree; missing config fails open", () => {
    coord.setConfig(task, "depth", 2);
    expect(coord.resolve(deep).config("depth").value).toBe(2);
    // user bumps depth mid-run — config is late-bound / mutable (unlike auth)
    coord.setConfig(task, "depth", 3);
    expect(coord.resolve(deep).config("depth").value).toBe(3);
    // a never-set key falls OPEN to the provided default
    const missing = coord.resolve(deep).config("nonexistent", { default: "fallback" });
    expect(missing.found).toBe(false);
    expect(missing.value).toBe("fallback");
  });

  it("step 8 (seal): a sealed artifact is immutable and content-addressed", () => {
    coord.putContent(deep, "final");
    const sealed = coord.seal(deep);
    expect(sealed.phase).toBe("sealed");
    expect(sealed.sealHash).not.toBeNull();
    expect(() => coord.appendRecord(deep, "late", {})).toThrow();
  });

  it("step 10 (auth lens): premium denied for a free user, allowed after an entitlement grant", () => {
    // free user: no premium grant anywhere on the path
    expect(coord.resolve(deep).allows("app.research.premiumdata", "corpus").allowed).toBe(false);

    // entitlement granted at a fresh child seam (child-only), bounded by the
    // entitlements authorizer's declared ceiling
    const seam = coord.fork(deep, { lexicon: "app.research.subquestion" });
    const ent = coord.grant({ trace: seam, scope: { lxm: "app.research.premiumdata", aud: "*" }, authorizer: "entitlements" });
    expect(coord.resolve(seam).allows("app.research.premiumdata", "corpus").allowed).toBe(true);
    // node-scoped: the parent above the seam still cannot
    expect(coord.resolve(deep).allows("app.research.premiumdata", "corpus").allowed).toBe(false);

    // revocation flips it back to deny (pull model)
    coord.revoke({ grantId: ent.id });
    expect(coord.resolve(seam).allows("app.research.premiumdata", "corpus").allowed).toBe(false);
  });

  it("the authorizer ceiling holds: out-of-ceiling and bare-wildcard grants are rejected", () => {
    expect(() => coord.grant({ trace: task, scope: { lxm: "app.research.premiumdata", aud: "*" }, authorizer: "platform" })).toThrow();
    expect(() => coord.grant({ trace: task, scope: { lxm: "app.research.search", aud: "*" }, authorizer: "nobody" })).toThrow();
    expect(() => coord.grant({ trace: task, scope: { lxm: "*", aud: "*" }, authorizer: "platform" })).toThrow();
  });
});
