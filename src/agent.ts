/**
 * The deep-research agent (the v1 anchor use case).
 *
 * An authenticated user asks the agent to research a topic and draft a brief.
 * The agent runs a multi-step workflow where EVERY step rides the same trace
 * tree. Critically, the agent holds no identity of its own: it is handed
 * `Supertrace` handles and reads/writes every projection through the
 * `Coordinator` interface. It never mints a key, never holds a config-id,
 * storage PK, trace-id, or stream-id.
 *
 * No AI: search is a fixed corpus, "synthesis" is a deterministic fold. The
 * proof is the trace shape and projection resolution, not output quality.
 */

import type { Coordinator, Node, Supertrace } from "./coordinator";
import { search, fetchDoc, type Doc } from "./corpus";

export interface ResearchOptions {
  user: string; // authenticated user = the root authority (origin)
  topic: string;
  subQuestions: string[];
}

export interface ResearchResult {
  task: Node; // workflow root
  subQuestionNodes: Node[]; // step 2 fan-out
  hypotheses: { context: Node; A: Node; B: Node }; // step 4 fork
  sections: Node[]; // step 5 synthesis
  revision: { original: Node; revised: Node }; // step 6 revise-via-fork
  brief: Node; // step 8 sealed artifact
  deepNode: Node; // deep sub-task node for the killer assertion
}

/** Runs steps 1-6, 8, 9. Steps 7 (config change) and 10 (auth lens) are user
 * actions, driven by the caller against the produced trace. */
export function runDeepResearch(coord: Coordinator, opts: ResearchOptions): ResearchResult {
  const { user, topic } = opts;

  // STEP 1 — Kickoff. The authed user starts a task; create the workflow root.
  // Config resolves here; identity comes from the authed user (the origin).
  const task = coord.createSupertrace({ parent: null, method: "child", lexicon: "app.research.task", origin: user });
  coord.setConfig(task, "depth", 2);
  coord.setConfig(task, "model", "stub-synth-v1");
  coord.setConfig(task, "sources", ["app.research.search", "app.research.fetch"]);
  coord.setConfig(task, "format", "brief");
  coord.putContent(task, { prompt: topic });
  coord.appendRecord(task, "task.created", { topic });
  coord.emitSpan(task, "kickoff", { topic, user });
  // The authed user's default entitlement: may search + fetch (platform authority).
  coord.grant({ trace: task, scope: { lxm: "app.research.search", aud: "*" }, authorizer: "platform" });
  coord.grant({ trace: task, scope: { lxm: "app.research.fetch", aud: "*" }, authorizer: "platform" });

  // STEP 2 — Plan / fan-out. Decompose into sub-question nodes (fork = fan-out);
  // each inherits the task config through the shared ancestry.
  const subQuestionNodes = opts.subQuestions.map((question) => {
    const sq = coord.fork(task, { lexicon: "app.research.subquestion" });
    coord.appendRecord(sq, "subquestion.opened", { question });
    coord.emitSpan(sq, "plan.subquestion", { question });
    return sq;
  });

  // STEP 3 — Gather. Each sub-question calls gated RPCs; each result an
  // immutable record + stored content + a telemetry span.
  subQuestionNodes.forEach((sq, i) => gather(coord, sq, opts.subQuestions[i]!));

  // STEP 4 — Branch a hypothesis. Fork ONE sub-question into two competing
  // interpretations: both share gathered context up to the fork; findings on A
  // do not pollute B. (The v0 differentiator, now in a research context.)
  const context = subQuestionNodes[0]!;
  const hypoA = coord.fork(context, { lexicon: "app.research.hypothesis" });
  const hypoB = coord.fork(context, { lexicon: "app.research.hypothesis" });
  coord.appendRecord(hypoA, "finding", { id: "hypoA", title: "interpretation A: cost-optimal chemistry wins" });
  coord.emitSpan(hypoA, "explore.hypothesis", { branch: "A" });
  coord.appendRecord(hypoB, "finding", { id: "hypoB", title: "interpretation B: duration-optimal chemistry wins" });
  coord.emitSpan(hypoB, "explore.hypothesis", { branch: "B" });

  // STEP 5 — Synthesize. Fold each sub-question's records into a section (state
  // = fold over findings); store the draft as content at the task node.
  const sections = subQuestionNodes.map((sq, i) => {
    const section = coord.advance(task, { lexicon: "app.research.section" });
    coord.putContent(section, synthesizeSection(coord, sq, opts.subQuestions[i]!));
    coord.appendRecord(section, "section.written", { question: opts.subQuestions[i]! });
    coord.emitSpan(section, "synthesize.section", { index: i });
    return section;
  });
  const draft = sections.map((s) => coord.getContent(s)[0] as string).join("\n\n");
  coord.putContent(task, { draft });
  coord.appendRecord(task, "draft.synthesized", { sections: sections.length });

  // STEP 6 — Revise a section. Seal the section as a checkpoint, then fork from
  // it and regenerate only that section; the revision supersedes (copy-on-write,
  // no merge). Sibling sections are untouched.
  const original = sections[0]!;
  coord.seal(original); // checkpoint: immutable, content-addressed
  const revised = coord.fork(original, { lexicon: "app.research.section" });
  coord.putContent(revised, `${coord.getContent(original)[0] as string}\n- (revised) tightened conclusion`);
  coord.appendRecord(revised, "section.revised", { supersedes: original.uri });
  coord.emitSpan(revised, "revise.section", { supersedes: original.key });

  // STEP 8 — Seal. The final brief seals: immutable, content-addressed, versioned.
  // (Step 9, telemetry, has been accumulating spans on this one trace throughout.)
  const brief = coord.advance(task, { lexicon: "app.research.brief" });
  coord.putContent(brief, { brief: draft, format: coord.resolve(task).config("format").value });
  coord.appendRecord(brief, "brief.finalized", {});
  coord.seal(brief);

  return {
    task,
    subQuestionNodes,
    hypotheses: { context, A: hypoA, B: hypoB },
    sections,
    revision: { original, revised },
    brief,
    deepNode: hypoA, // deepest node in branch A
  };
}

/** STEP 3 helper: gated search + fetch, each result an immutable record. */
function gather(coord: Coordinator, sq: Supertrace, query: string): void {
  const hits: Doc[] = coord.callRpc({ trace: sq, lxm: "app.research.search", aud: "corpus" }, () => search(query));
  for (const hit of hits) {
    coord.appendRecord(sq, "finding", { id: hit.id, title: hit.title, snippet: hit.snippet });
    const body = coord.callRpc({ trace: sq, lxm: "app.research.fetch", aud: "corpus" }, () => fetchDoc(hit.id));
    coord.putContent(sq, { id: hit.id, body });
  }
}

/** STEP 5 helper: event-sourcing fold — a section's state is a fold over its
 * branch's "finding" records. */
function synthesizeSection(coord: Coordinator, sq: Supertrace, question: string): string {
  const { value: titles } = coord.resolve(sq).fold<string[]>((acc, rec) => {
    if (rec.type === "finding") acc.push((rec.data as { title: string }).title);
    return acc;
  }, []);
  return `## ${question}\n` + titles.map((t) => `- ${t}`).join("\n");
}
