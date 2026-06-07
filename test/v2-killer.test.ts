import { describe, it, expect, beforeEach } from "bun:test";
import { buildScenario, grantCorpusRead, type Scenario } from "../src/scenario";

/**
 * The v2 verdict — the three-part killer assertion on one scenario:
 *   (a) context switch, (b) cross-subtree auth, (c) declared-dependency invalidation.
 *
 * Subject A (research, origin did:alice) reads subject B (corpus, origin
 * did:corpus) — a genuinely cross-subtree subject — through the `corpus` selector.
 */
describe("v2 killer assertion: cross-subject resolution, auth, and invalidation", () => {
  let s: Scenario;
  beforeEach(() => {
    s = buildScenario();
  });

  it("(a) context switch — A's selector into B resolves in B's context, not A's", () => {
    grantCorpusRead(s);
    // a feature whose value differs by context: 10 in A, 100 in B
    expect(s.harnestry.resolve(s.research, "app.corpus.size")).toBe(10); // A's own context
    expect(s.harnestry.resolve(s.corpus, "app.corpus.size")).toBe(100); // B's context
    // the selector gets B's value, proving the context switched
    expect(s.harnestry.resolve(s.research, "app.research.corpusSize")).toBe(100);
  });

  it("(b) cross-subtree auth — denied without a grant (fail closed), allowed and scoped with one", () => {
    // no grant: cross-subtree access is never ambient
    expect(() => s.harnestry.resolve(s.research, "app.research.corpusSize")).toThrow(/denied/);
    // explicit, scoped grant over B
    grantCorpusRead(s);
    expect(s.harnestry.resolve(s.research, "app.research.corpusSize")).toBe(100);
  });

  it("(c) declared-dependency invalidation — only B's dependents recompute, precisely", () => {
    grantCorpusRead(s);
    // resolve everything once
    expect(s.harnestry.resolve(s.research, "app.research.corpusSize")).toBe(100);
    expect(s.harnestry.resolve(s.research, "app.research.plan")).toBe("depth=2;corpus=100");
    expect(s.harnestry.resolve(s.research, "app.research.title")).toBe("Research: grid storage");
    const titleRuns = s.harnestry.resolveCountOf(s.research, "app.research.title");

    // change B's depended-on feature
    s.harnestry.setConfig(s.corpus, "size", 200);

    // dependents recompute to the new value...
    expect(s.harnestry.resolve(s.research, "app.research.corpusSize")).toBe(200);
    expect(s.harnestry.resolve(s.research, "app.research.plan")).toBe("depth=2;corpus=200");
    // ...and the non-dependent never recomputed, even when re-resolved (declared graph drives invalidation)
    expect(s.harnestry.resolve(s.research, "app.research.title")).toBe("Research: grid storage");
    expect(s.harnestry.resolveCountOf(s.research, "app.research.title")).toBe(titleRuns);
  });
});
