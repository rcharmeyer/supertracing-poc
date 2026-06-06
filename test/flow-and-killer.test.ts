import { describe, it, expect, beforeEach } from "bun:test";
import { InMemoryCoordinator } from "../src/coordinator";
import { runDeepResearch, type ResearchResult } from "../src/agent";

const AUTHORIZERS = {
  platform: [{ lxm: "app.research.search", aud: "*" }, { lxm: "app.research.fetch", aud: "*" }],
  entitlements: [{ lxm: "app.research.premiumdata", aud: "*" }],
};

/**
 * The whole deep-research flow on one trace, plus the killer assertion.
 * Steps 1-6, 8, 9 run inside the agent; steps 7 (config change) and 10 (auth
 * lens) are user actions driven here against the produced trace.
 */
describe("Deep-research flow end-to-end + the killer assertion", () => {
  let coord: InMemoryCoordinator;
  let res: ResearchResult;

  beforeEach(() => {
    coord = new InMemoryCoordinator({ authorizers: AUTHORIZERS });
    res = runDeepResearch(coord, {
      user: "did:example:alice",
      topic: "grid-scale energy storage",
      subQuestions: ["battery chemistries for grid storage", "economics of long-duration storage"],
    });
  });

  it("steps 1-3: kickoff config inherits to sub-questions; gather wrote gated findings + content", () => {
    const sq = res.subQuestionNodes[0]!;
    expect(coord.resolve(sq).config("depth").value).toBe(2); // inherited from the task root
    expect(coord.resolve(sq).config("model").value).toBe("stub-synth-v1");
    expect(coord.resolve(sq).records({ type: "finding" }).value.length).toBeGreaterThan(0);
    expect(coord.resolve(sq).content().value.length).toBeGreaterThan(0); // fetched bodies stored
  });

  it("step 4: hypothesis branches share gathered context but isolate their own findings", () => {
    const { A, B } = res.hypotheses;
    const titlesA = coord.resolve(A).records({ type: "finding" }).value.map((r) => (r.data as { title: string }).title);
    const titlesB = coord.resolve(B).records({ type: "finding" }).value.map((r) => (r.data as { title: string }).title);

    expect(titlesA.some((t) => t.includes("interpretation A"))).toBe(true);
    expect(titlesA.some((t) => t.includes("interpretation B"))).toBe(false); // isolation
    expect(titlesB.some((t) => t.includes("interpretation B"))).toBe(true);
    // both still see the shared sub-question corpus findings
    expect(titlesA.some((t) => t.includes("Lithium-ion"))).toBe(true);
    expect(titlesB.some((t) => t.includes("Lithium-ion"))).toBe(true);
  });

  it("steps 5,6,8: draft synthesized, revision supersedes via fork, brief sealed & content-addressed", () => {
    const taskContent = coord.getContent(res.task);
    expect((taskContent.at(-1) as { draft: string }).draft).toContain("## battery chemistries for grid storage");
    expect(res.revision.original.phase).toBe("sealed");
    expect(res.revision.revised.parentKey).toBe(res.revision.original.key); // supersede, not merge
    expect(res.brief.phase).toBe("sealed");
    expect(res.brief.sealHash).not.toBeNull();
  });

  it("step 7 (user bumps depth mid-run): config re-resolves on the subtree; missing key fails open", () => {
    coord.setConfig(res.task, "depth", 4);
    expect(coord.resolve(res.deepNode).config("depth").value).toBe(4);
    expect(coord.resolve(res.deepNode).config("ttl", { default: 30 }).value).toBe(30);
  });

  it("step 10 (auth lens): a premium source is denied, then allowed after an entitlement grant", () => {
    const sq = res.subQuestionNodes[1]!;
    expect(coord.resolve(sq).allows("app.research.premiumdata", "corpus").allowed).toBe(false);
    const seam = coord.fork(sq, { lexicon: "app.research.subquestion" });
    coord.grant({ trace: seam, scope: { lxm: "app.research.premiumdata", aud: "*" }, authorizer: "entitlements" });
    expect(coord.resolve(seam).allows("app.research.premiumdata", "corpus").allowed).toBe(true);
  });

  it("KILLER ASSERTION: config, telemetry, records, and auth all resolve along the IDENTICAL ancestor chain", () => {
    const r = coord.resolve(res.deepNode);

    // one tree walk, reused by every projection — proven by reference identity
    expect(r.config("depth").via).toBe(r.ancestry);
    expect(r.telemetry().via).toBe(r.ancestry);
    expect(r.records().via).toBe(r.ancestry);
    expect(r.allows("app.research.search", "corpus").via).toBe(r.ancestry);
    expect(r.content().via).toBe(r.ancestry);
    expect(r.fold((acc) => acc, 0).via).toBe(r.ancestry);

    // and that chain is exactly the node's real ancestry
    expect(r.ancestry).toEqual(coord.ancestry(res.deepNode));

    // every projection actually resolved SOMETHING along that one chain
    expect(r.config("depth").found).toBe(true); // config inherited from the task root
    expect(r.records().value.length).toBeGreaterThan(0); // record lineage
    expect(r.telemetry().value.length).toBeGreaterThan(0); // telemetry ancestry
    expect(r.allows("app.research.search", "corpus").allowed).toBe(true); // auth scope
  });

  it("the agent held no identifier but the supertrace: one handle indexes every projection", () => {
    const r = coord.resolve(res.deepNode);
    const ancestry = new Set(coord.ancestry(res.deepNode));
    // storage is keyed by the trace node itself, never a foreign PK/stream-id/trace-id
    expect(r.records().value.every((rec) => ancestry.has(rec.nodeKey))).toBe(true);
    expect(r.telemetry().value.every((s) => ancestry.has(s.nodeKey))).toBe(true);
    // every handle the agent produced is a resolvable trace:// address
    const handles = [res.task, ...res.subQuestionNodes, res.hypotheses.A, res.hypotheses.B, res.brief];
    for (const h of handles) {
      expect(h.uri.startsWith("trace://")).toBe(true);
      expect(coord.getNode(h.key)).toBeDefined();
    }
  });
});
