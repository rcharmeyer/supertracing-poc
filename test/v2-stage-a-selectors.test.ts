import { describe, it, expect, beforeEach } from "bun:test";
import { InMemoryCoordinator } from "../src/coordinator";
import { TraceDSL } from "../src/tracedsl";
import { Harnestry } from "../src/harnestry";
import { buildScenario, grantCorpusRead, AUTHORIZERS, type Scenario } from "../src/scenario";

/**
 * Stage A — selectors: cross-subject resolution (a) and cross-subtree auth (b).
 * Resolution = schema + resolver + validation; the selector is the context switch.
 */
describe("Stage A — selectors: cross-subject resolution + cross-subtree auth", () => {
  let s: Scenario;
  beforeEach(() => {
    s = buildScenario();
  });

  it("context: a feature resolves in the subject's OWN ancestor chain", () => {
    expect(s.harnestry.resolve(s.corpus, "app.corpus.size")).toBe(100); // B's context
    expect(s.harnestry.resolve(s.research, "app.corpus.size")).toBe(10); // A's context (differs)
  });

  it("(a) context switch: A's selector into B resolves in B's context, not A's", () => {
    grantCorpusRead(s);
    // A's own size is 10, but the selector resolves B's size = 100
    expect(s.harnestry.resolve(s.research, "app.research.corpusSize")).toBe(100);
    // the same feature in A's own context proves the two contexts genuinely differ
    expect(s.harnestry.resolve(s.research, "app.corpus.size")).toBe(10);
  });

  it("(b) cross-subtree auth: a selector read is denied without a grant (fail closed), allowed with one", () => {
    expect(() => s.harnestry.resolve(s.research, "app.research.corpusSize")).toThrow(/denied/);
    grantCorpusRead(s);
    expect(s.harnestry.resolve(s.research, "app.research.corpusSize")).toBe(100);
  });

  it("(b) auth is scoped: a grant over B does not authorize a different subject", () => {
    grantCorpusRead(s, "did:corpus"); // scoped to B's origin only
    expect(s.harnestry.resolve(s.research, "app.research.corpusSize")).toBe(100);
    // re-point the selector at a different corpus the grant does not cover
    const corpus2 = s.coord.createSupertrace({ parent: null, method: "child", lexicon: "app.corpus", origin: "did:corpus2" });
    s.coord.setConfig(corpus2, "size", 555);
    s.harnestry.bindSelector(s.research, "corpus", corpus2);
    expect(() => s.harnestry.resolve(s.research, "app.research.corpusSize")).toThrow(/denied/);
  });

  it("a resolver may only select a dependency its feature DECLARED (Recon-free)", () => {
    const coord = new InMemoryCoordinator({ authorizers: AUTHORIZERS });
    const dsl = new TraceDSL().feature({
      name: "bad",
      schema: () => true,
      // no deps declared, yet the resolver tries to select
      resolve: (api) => api.select("corpus", "app.corpus.size"),
    });
    const h = new Harnestry(coord, dsl);
    const a = coord.createSupertrace({ parent: null, method: "child", lexicon: "app.research.task", origin: "did:alice" });
    const b = coord.createSupertrace({ parent: null, method: "child", lexicon: "app.corpus", origin: "did:corpus" });
    h.bindSelector(a, "corpus", b);
    coord.grant({ trace: a, scope: { lxm: "app.corpus.size", aud: "did:corpus" }, authorizer: "corpus-owner" });
    expect(() => h.resolve(a, "bad")).toThrow(/undeclared/);
  });

  it("validation: a resolver that violates its schema is a resolution error, not a silent pass", () => {
    const coord = new InMemoryCoordinator();
    const dsl = new TraceDSL().feature({
      name: "num",
      schema: (v) => typeof v === "number",
      resolve: () => "not-a-number" as unknown as number,
    });
    const h = new Harnestry(coord, dsl);
    const a = coord.createSupertrace({ parent: null, method: "child", lexicon: "app.research.task", origin: "did:alice" });
    expect(() => h.resolve(a, "num")).toThrow(/schema/);
  });
});
