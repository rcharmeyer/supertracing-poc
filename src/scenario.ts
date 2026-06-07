/**
 * The v2 scenario (anchored to v1's research agent).
 *
 * Subject A (a research task) pulls a value from Subject B (a shared corpus owned
 * by a DIFFERENT subtree) via a selector. B is genuinely cross-subtree, not an
 * ancestor, so this is not inheritance. The application "describes itself" by
 * declaring its features in TraceDSL; Harnestry resolves them.
 */

import { InMemoryCoordinator, type Node } from "./coordinator";
import { TraceDSL } from "./tracedsl";
import { Harnestry } from "./harnestry";

// Each service-as-connector grants only within its owned namespace.
export const AUTHORIZERS = {
  "corpus-owner": [{ lxm: "app.corpus.size", aud: "*" }],
};

/** The app's declared features (schema + resolver + declared selector-deps). */
export function buildDSL(): TraceDSL {
  return new TraceDSL()
    .feature<number>({
      name: "app.corpus.size",
      schema: (v) => typeof v === "number",
      // resolves in the SUBJECT'S OWN context (its ancestor chain)
      resolve: (api) => api.ctx<number>("size", { default: 0 }),
    })
    .feature<number>({
      name: "app.research.corpusSize",
      schema: (v) => typeof v === "number",
      // DECLARED selector-dependency on a foreign subject's feature
      deps: [{ selector: "corpus", feature: "app.corpus.size" }],
      resolve: (api) => api.select<number>("corpus", "app.corpus.size"), // CONTEXT SWITCH into B
    })
    .feature<string>({
      name: "app.research.plan",
      schema: (v) => typeof v === "string",
      deps: [{ selector: "corpus", feature: "app.corpus.size" }],
      // depends on B's size (selector) AND on A's own depth (context)
      resolve: (api) => `depth=${api.ctx<number>("depth", { default: 1 })};corpus=${api.select<number>("corpus", "app.corpus.size")}`,
    })
    .feature<string>({
      name: "app.research.title",
      schema: (v) => typeof v === "string",
      // NO dependency on B — the precision control for invalidation
      resolve: (api) => `Research: ${api.ctx<string>("topic", { default: "untitled" })}`,
    });
}

export interface Scenario {
  coord: InMemoryCoordinator;
  harnestry: Harnestry;
  research: Node; // subject A
  corpus: Node; // subject B (cross-subtree)
}

export function buildScenario(): Scenario {
  const coord = new InMemoryCoordinator({ authorizers: AUTHORIZERS });
  const harnestry = new Harnestry(coord, buildDSL());

  // Subject B — a shared corpus owned by a DIFFERENT subtree (origin did:corpus).
  const corpus = coord.createSupertrace({ parent: null, method: "child", lexicon: "app.corpus", origin: "did:corpus" });
  coord.setConfig(corpus, "size", 100); // B's context: size = 100

  // Subject A — a research task in its own subtree (origin did:alice).
  const taskRoot = coord.createSupertrace({ parent: null, method: "child", lexicon: "app.research.task", origin: "did:alice" });
  const research = coord.advance(taskRoot, { lexicon: "app.research.subquestion" });
  coord.setConfig(research, "size", 10); // A's OWN context: size = 10 (differs from B)
  coord.setConfig(research, "topic", "grid storage");
  coord.setConfig(research, "depth", 2);

  // bind A's "corpus" selector to subject B (the runtime index)
  harnestry.bindSelector(research, "corpus", corpus);

  return { coord, harnestry, research, corpus };
}

/** Grant A the scoped right to read B's corpus.size (via the corpus-owner connector). */
export function grantCorpusRead(s: Scenario, aud = "did:corpus"): void {
  s.coord.grant({ trace: s.research, scope: { lxm: "app.corpus.size", aud }, authorizer: "corpus-owner" });
}
