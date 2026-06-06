import { describe, it, expect, beforeEach } from "bun:test";
import { InMemoryCoordinator, type Node } from "../src/coordinator";

// stubbed authorizer ceilings (no real OAuth/DIDs)
const AUTHORIZERS = {
  platform: [{ lxm: "app.research.search", aud: "*" }, { lxm: "app.research.fetch", aud: "*" }],
  entitlements: [{ lxm: "app.research.premiumdata", aud: "*" }],
};

/**
 * Stage A — the spine (flow steps 1-3 + 9).
 * Create the trace; resolve config; store content; emit telemetry; write
 * records; gate one RPC. Proves every projection except fork/seal exists and
 * that they all share the one trace.
 */
describe("Stage A — the spine: six projections share one trace", () => {
  let coord: InMemoryCoordinator;
  let root: Node;
  let child: Node;
  let grandchild: Node;

  beforeEach(() => {
    coord = new InMemoryCoordinator({ authorizers: AUTHORIZERS });
    root = coord.createSupertrace({ parent: null, method: "child", lexicon: "app.research.task", origin: "did:alice" });
    child = coord.advance(root, { lexicon: "app.research.subquestion" });
    grandchild = coord.advance(child);
  });

  it("address: createSupertrace mints a fresh key and a trace:// uri (single-parent tree)", () => {
    expect(root.parentKey).toBeNull();
    expect(root.uri).toBe(`trace://did:alice/app.research.task/${root.key}`);
    expect(child.key).not.toBe(root.key);
    expect(coord.ancestry(grandchild)).toEqual([grandchild.key, child.key, root.key]);
  });

  it("projection 1 (config): a value set at the root inherits down the tree", () => {
    coord.setConfig(root, "depth", 2);
    const r = coord.resolve(grandchild).config("depth");
    expect(r.found).toBe(true);
    expect(r.value).toBe(2);
    expect(r.source).toBe(root.key); // resolved from the ancestor, not held by the leaf
  });

  it("projection 2 (content): stored at the address, read along the branch", () => {
    coord.putContent(root, "root-msg");
    coord.putContent(grandchild, "leaf-msg");
    expect(coord.resolve(grandchild).content().value).toEqual(["root-msg", "leaf-msg"]);
  });

  it("projection 3 (telemetry): the trace IS the telemetry — spans ride the tree", () => {
    coord.emitSpan(grandchild, "work", { step: 1 });
    const spans = coord.resolve(grandchild).telemetry().value;
    expect(spans.some((s) => s.name === "work")).toBe(true);
    const ancestry = coord.ancestry(grandchild);
    expect(spans.every((s) => ancestry.includes(s.nodeKey))).toBe(true);
  });

  it("projection 4 (records): immutable log; state is a fold over it", () => {
    coord.appendRecord(child, "finding", { n: 1 });
    coord.appendRecord(grandchild, "finding", { n: 2 });
    const folded = coord.resolve(grandchild).fold<number>(
      (acc, r) => acc + (r.type === "finding" ? (r.data as { n: number }).n : 0),
      0,
    );
    expect(folded.value).toBe(3); // 1 + 2 folded along the branch
  });

  it("projection 6 (one RPC gate): a grant at the root authorizes a call at a descendant", () => {
    expect(coord.resolve(grandchild).allows("app.research.search", "corpus").allowed).toBe(false);
    coord.grant({ trace: root, scope: { lxm: "app.research.search", aud: "*" }, authorizer: "platform" });
    expect(coord.resolve(grandchild).allows("app.research.search", "corpus").allowed).toBe(true);
    const out = coord.callRpc({ trace: grandchild, lxm: "app.research.search", aud: "corpus" }, () => "ran");
    expect(out).toBe("ran");
  });

  it("the spine: every read-projection shares the SAME ancestry walk (one resolve)", () => {
    coord.setConfig(root, "depth", 2);
    coord.grant({ trace: root, scope: { lxm: "app.research.search", aud: "*" }, authorizer: "platform" });
    const r = coord.resolve(grandchild);
    expect(r.config("depth").via).toBe(r.ancestry); // reference identity = one walk
    expect(r.content().via).toBe(r.ancestry);
    expect(r.telemetry().via).toBe(r.ancestry);
    expect(r.records().via).toBe(r.ancestry);
    expect(r.allows("app.research.search", "corpus").via).toBe(r.ancestry);
  });
});
