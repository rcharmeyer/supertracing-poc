/**
 * Harnestry — the Orchestrator that resolves TraceDSL.
 *
 * It binds resolvers, walks the tree for inheritance (reusing v1's coordinator),
 * memoizes results, and adds the v2 capabilities:
 *   - selectors: resolve a feature in a FOREIGN subject's context (context switch)
 *   - cross-subtree auth: gate every selector read through the grant model (fail closed)
 *   - declared-dependency invalidation: when an input changes, recompute exactly
 *     the features that declared a dependency on it — nothing else (precision).
 *
 * Invalidation is driven purely by the declared graph plus a runtime index of
 * which subject each selector currently resolves to. No runtime inference of the
 * dependency graph (no Recon): a resolver may only `select` what its feature
 * declared, which the engine enforces.
 */

import type { Coordinator, Supertrace } from "./coordinator";
import type { ResolveApi, TraceDSL } from "./tracedsl";

export class Harnestry {
  private memo = new Map<string, unknown>(); // featureId -> resolved value
  private deps = new Map<string, Set<string>>(); // inputId -> featureIds that read it
  private inputsOf = new Map<string, Set<string>>(); // featureId -> inputIds it read
  private selectorIndex = new Map<string, string>(); // "subjectKey::selector" -> target node key
  private resolveCount = new Map<string, number>(); // featureId -> times the resolver body ran

  constructor(private coord: Coordinator, private dsl: TraceDSL) {}

  /** Point a subject's selector at a foreign subject (the runtime index). */
  bindSelector(subject: Supertrace, selector: string, target: Supertrace): void {
    this.selectorIndex.set(`${subject.key}::${selector}`, target.key);
    // re-pointing changes resolution: invalidate this subject's features that use it
    for (const feature of this.dsl.featuresUsingSelector(selector)) {
      this.invalidateFeature(`${subject.key}::${feature}`);
    }
  }

  /** Change a config input, then invalidate the features that read it. */
  setConfig(subject: Supertrace, key: string, value: unknown): void {
    this.coord.setConfig(subject, key, value);
    this.invalidateInput(`cfg:${subject.key}::${key}`);
  }

  /** How many times a feature's resolver body actually ran (for precision tests). */
  resolveCountOf(subject: Supertrace, feature: string): number {
    return this.resolveCount.get(`${subject.key}::${feature}`) ?? 0;
  }

  resolve<T = unknown>(subject: Supertrace, feature: string): T {
    const id = `${subject.key}::${feature}`;
    if (this.memo.has(id)) return this.memo.get(id) as T; // stickiness: memoized

    const def = this.dsl.get(feature);
    const read = new Set<string>();
    const coord = this.coord;
    const self = this;

    const api: ResolveApi = {
      subject,
      ctx<V>(key: string, opts?: { default?: V }): V {
        const r = coord.resolve(subject).config(key, opts);
        read.add(`cfg:${r.source ?? "∅"}::${key}`);
        return r.value as V;
      },
      feature<V>(name: string): V {
        read.add(`feat:${subject.key}::${name}`);
        return self.resolve<V>(subject, name);
      },
      select<V>(selector: string, foreignFeature: string): V {
        // Recon-free: a resolver may only select what the feature declared.
        if (!def.deps?.some((d) => d.selector === selector && d.feature === foreignFeature)) {
          throw new Error(`undeclared selector dependency: ${feature} -> ${selector}.${foreignFeature}`);
        }
        const targetKey = self.selectorIndex.get(`${subject.key}::${selector}`);
        if (!targetKey) throw new Error(`unbound selector: ${selector} on ${subject.key}`);
        const target = coord.getNode(targetKey);
        if (!target) throw new Error(`selector target missing: ${targetKey}`);
        // CROSS-SUBTREE AUTH GATE — never ambient, fail closed.
        if (!coord.resolve(subject).allows(foreignFeature, target.origin).allowed) {
          throw new Error(`cross-subject read denied: ${subject.key} -> ${foreignFeature}@${target.origin}`);
        }
        read.add(`feat:${targetKey}::${foreignFeature}`);
        return self.resolve<V>(target, foreignFeature); // CONTEXT SWITCH: resolve in target's context
      },
    };

    this.resolveCount.set(id, (this.resolveCount.get(id) ?? 0) + 1);
    const value = def.resolve(api);
    if (!def.schema(value)) throw new Error(`schema violation: ${feature} resolved to ${JSON.stringify(value)}`);

    // wire the dependency edges (replace any previous ones)
    this.clearEdges(id);
    this.inputsOf.set(id, read);
    for (const input of read) {
      let dependents = this.deps.get(input);
      if (!dependents) {
        dependents = new Set();
        this.deps.set(input, dependents);
      }
      dependents.add(id);
    }
    this.memo.set(id, value);
    coord.emitSpan(subject, "feature.resolved", { feature, value });
    return value as T;
  }

  private clearEdges(id: string): void {
    const inputs = this.inputsOf.get(id);
    if (inputs) for (const input of inputs) this.deps.get(input)?.delete(id);
    this.inputsOf.delete(id);
  }

  private invalidateInput(inputId: string): void {
    const dependents = this.deps.get(inputId);
    if (!dependents) return;
    for (const id of [...dependents]) this.invalidateFeature(id); // snapshot: invalidate mutates deps
  }

  private invalidateFeature(id: string): void {
    if (!this.memo.has(id)) return; // already invalid (also bottoms out cycles/diamonds)
    this.memo.delete(id);
    this.clearEdges(id);
    this.invalidateInput(`feat:${id}`); // cascade to features that read this one
  }
}
