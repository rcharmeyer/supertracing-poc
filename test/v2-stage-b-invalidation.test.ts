import { describe, it, expect, beforeEach } from "bun:test";
import { buildScenario, grantCorpusRead, type Scenario } from "../src/scenario";

/**
 * Stage B — declared-dependency invalidation (reactivity), part (c).
 * The declared graph (plus the runtime selector index) drives invalidation, with
 * no runtime inference. Precision: only declared dependents recompute.
 */
describe("Stage B — declared-dependency invalidation", () => {
  let s: Scenario;
  beforeEach(() => {
    s = buildScenario();
    grantCorpusRead(s);
  });

  it("memoization: re-resolving without a change does not re-run the resolver", () => {
    const first = s.harnestry.resolve(s.research, "app.research.corpusSize");
    const runs = s.harnestry.resolveCountOf(s.research, "app.research.corpusSize");
    expect(s.harnestry.resolve(s.research, "app.research.corpusSize")).toBe(first);
    expect(s.harnestry.resolveCountOf(s.research, "app.research.corpusSize")).toBe(runs); // cached
  });

  it("(c) when B's feature changes, the declared dependents recompute — and nothing else", () => {
    // initial resolves populate the memo + dependency graph
    expect(s.harnestry.resolve(s.research, "app.research.corpusSize")).toBe(100);
    expect(s.harnestry.resolve(s.research, "app.research.plan")).toBe("depth=2;corpus=100");
    expect(s.harnestry.resolve(s.research, "app.research.title")).toBe("Research: grid storage");

    const titleRuns = s.harnestry.resolveCountOf(s.research, "app.research.title");
    const corpusRuns = s.harnestry.resolveCountOf(s.research, "app.research.corpusSize");
    const planRuns = s.harnestry.resolveCountOf(s.research, "app.research.plan");

    // B's depended-on feature changes (B's context value)
    s.harnestry.setConfig(s.corpus, "size", 200);

    // declared dependents recompute to the new value
    expect(s.harnestry.resolve(s.research, "app.research.corpusSize")).toBe(200);
    expect(s.harnestry.resolve(s.research, "app.research.plan")).toBe("depth=2;corpus=200");
    expect(s.harnestry.resolveCountOf(s.research, "app.research.corpusSize")).toBe(corpusRuns + 1);
    expect(s.harnestry.resolveCountOf(s.research, "app.research.plan")).toBe(planRuns + 1);

    // precision: the feature that did NOT depend on B never recomputed
    expect(s.harnestry.resolve(s.research, "app.research.title")).toBe("Research: grid storage");
    expect(s.harnestry.resolveCountOf(s.research, "app.research.title")).toBe(titleRuns);
  });

  it("(c) precision both ways: a context change invalidates only the context-dependent feature", () => {
    s.harnestry.resolve(s.research, "app.research.corpusSize");
    s.harnestry.resolve(s.research, "app.research.plan");
    const corpusRuns = s.harnestry.resolveCountOf(s.research, "app.research.corpusSize");
    const planRuns = s.harnestry.resolveCountOf(s.research, "app.research.plan");

    // A bumps its own depth; only `plan` reads depth, `corpusSize` does not
    s.harnestry.setConfig(s.research, "depth", 5);

    expect(s.harnestry.resolve(s.research, "app.research.plan")).toBe("depth=5;corpus=100");
    expect(s.harnestry.resolveCountOf(s.research, "app.research.plan")).toBe(planRuns + 1);
    // corpusSize did not depend on depth -> still cached, not recomputed
    expect(s.harnestry.resolve(s.research, "app.research.corpusSize")).toBe(100);
    expect(s.harnestry.resolveCountOf(s.research, "app.research.corpusSize")).toBe(corpusRuns);
  });

  it("re-pointing a selector invalidates the dependent and re-resolves to the new subject", () => {
    expect(s.harnestry.resolve(s.research, "app.research.corpusSize")).toBe(100);
    const corpus2 = s.coord.createSupertrace({ parent: null, method: "child", lexicon: "app.corpus", origin: "did:corpus2" });
    s.coord.setConfig(corpus2, "size", 555);
    grantCorpusRead(s, "did:corpus2"); // scoped grant for the new subject
    s.harnestry.bindSelector(s.research, "corpus", corpus2);
    expect(s.harnestry.resolve(s.research, "app.research.corpusSize")).toBe(555);
  });
});
