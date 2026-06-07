/**
 * TraceDSL — the declarative surface (the GraphQL-analog).
 *
 * An application declares its features: each a (schema, resolver) pair, and now
 * optionally a set of SELECTOR-DEPENDENCIES — "this feature depends on `feature`
 * of a FOREIGN subject named by `selector`". Dependencies are declared here, at
 * the feature level, never discovered inside resolver bodies. That is what keeps
 * invalidation declarative (and Recon-free): the dependency graph is explicit by
 * construction.
 *
 * Resolution = schema + resolver + validation:
 *   - schema declares the feature's domain (used to validate the resolved value)
 *   - resolver produces a candidate; it may read context and foreign subjects
 *   - validation checks the value against the schema (a violation is an error)
 */

import type { Supertrace } from "./coordinator";

/** The API a resolver is given. Three ways to read, each tracked for invalidation. */
export interface ResolveApi {
  /** the subject being resolved; its context is its ancestor chain */
  subject: Supertrace;
  /** read an inherited config value in THIS subject's context: getX(this) */
  ctx<T = unknown>(key: string, opts?: { default?: T }): T;
  /** read another feature of THIS subject (same-subject dependency, the DAG) */
  feature<T = unknown>(name: string): T;
  /** CONTEXT SWITCH: resolve `feature` in the subject the selector points at */
  select<T = unknown>(selector: string, feature: string): T;
}

/** "this feature depends on `feature` of the subject named by `selector`". */
export interface SelectorDep {
  selector: string;
  feature: string;
}

export interface FeatureDef<T = unknown> {
  name: string; // feature NSID
  schema: (value: unknown) => boolean; // domain check for validation
  deps?: SelectorDep[]; // declared selector-dependencies (feature-level)
  resolve: (api: ResolveApi) => T;
}

export class TraceDSL {
  private features = new Map<string, FeatureDef>();

  feature<T>(def: FeatureDef<T>): this {
    this.features.set(def.name, def as FeatureDef);
    return this;
  }

  get(name: string): FeatureDef {
    const def = this.features.get(name);
    if (!def) throw new Error(`unknown feature: ${name}`);
    return def;
  }

  has(name: string): boolean {
    return this.features.has(name);
  }

  /** feature names that declared a dependency through the given selector. */
  featuresUsingSelector(selector: string): string[] {
    const out: string[] = [];
    for (const def of this.features.values()) {
      if (def.deps?.some((d) => d.selector === selector)) out.push(def.name);
    }
    return out;
  }
}
