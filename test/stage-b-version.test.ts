import { describe, it, expect, beforeEach } from "bun:test";
import { InMemoryCoordinator, type Node } from "../src/coordinator";

const AUTHORIZERS = {
  platform: [{ lxm: "app.research.search", aud: "*" }, { lxm: "app.research.fetch", aud: "*" }],
  entitlements: [{ lxm: "app.research.premiumdata", aud: "*" }],
};

/**
 * Stage B — version control (flow steps 4 & 6).
 * Fork a hypothesis (shared-up-to / isolated-after), revise via
 * fork-from-checkpoint (copy-on-write, no merge), and seal as a commit.
 */
describe("Stage B — version control: fork isolation, revise-via-fork, seal", () => {
  let coord: InMemoryCoordinator;
  let task: Node;
  let ctx: Node; // a sub-question carrying shared gathered context

  beforeEach(() => {
    coord = new InMemoryCoordinator({ authorizers: AUTHORIZERS });
    task = coord.createSupertrace({ parent: null, method: "child", lexicon: "app.research.task", origin: "did:alice" });
    ctx = coord.advance(task, { lexicon: "app.research.subquestion" });
    coord.appendRecord(ctx, "finding", { title: "shared context finding" });
    coord.putContent(ctx, "shared-context-content");
  });

  it("step 4: forking a hypothesis shares context up to the fork, isolates after", () => {
    const A = coord.fork(ctx, { lexicon: "app.research.hypothesis" });
    const B = coord.fork(ctx, { lexicon: "app.research.hypothesis" });
    coord.appendRecord(A, "finding", { title: "A-only" });
    coord.putContent(A, "A-only-content");
    coord.appendRecord(B, "finding", { title: "B-only" });

    const titlesA = coord.resolve(A).records({ type: "finding" }).value.map((r) => (r.data as { title: string }).title);
    const titlesB = coord.resolve(B).records({ type: "finding" }).value.map((r) => (r.data as { title: string }).title);

    // shared up to the fork
    expect(titlesA).toContain("shared context finding");
    expect(titlesB).toContain("shared context finding");
    // isolated after the fork — the differentiator
    expect(titlesA).toContain("A-only");
    expect(titlesA).not.toContain("B-only");
    expect(titlesB).toContain("B-only");
    expect(titlesB).not.toContain("A-only");
    // content isolation too (the copy-on-write property)
    expect(coord.resolve(A).content().value).toContain("A-only-content");
    expect(coord.resolve(B).content().value).not.toContain("A-only-content");
  });

  it("step 6: revise via fork-from-checkpoint — original frozen, revision supersedes (no merge)", () => {
    const section = coord.advance(task, { lexicon: "app.research.section" });
    coord.putContent(section, "section v1");
    coord.seal(section); // checkpoint: a sealed node has no future writes to leak

    expect(() => coord.putContent(section, "mutate")).toThrow(); // sealed = immutable
    expect(section.sealHash).not.toBeNull();

    const revised = coord.fork(section, { lexicon: "app.research.section" });
    coord.putContent(revised, "section v2");

    expect(revised.parentKey).toBe(section.key); // single parent — supersede, not merge
    expect(coord.getContent(section)).toEqual(["section v1"]); // original untouched
    expect(coord.resolve(revised).content().value).toEqual(["section v1", "section v2"]);
  });

  it("seal = commit: identical frozen content yields the identical content address", () => {
    const a = coord.advance(task, { lexicon: "app.research.section" });
    const b = coord.advance(task, { lexicon: "app.research.section" });
    coord.putContent(a, "same");
    coord.putContent(b, "same");
    expect(coord.seal(a).sealHash).toBe(coord.seal(b).sealHash);
  });
});
