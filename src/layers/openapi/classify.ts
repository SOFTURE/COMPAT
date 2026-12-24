import { isAbsolute, relative, sep } from "node:path";
import type { RefTree } from "../../git/ref-tree.js";
import type { Evidence, Finding, FindingClass } from "../../model/finding.js";
import type { AcceptEntry } from "./config.js";
import type { OasdiffChange } from "./oasdiff.js";
import type { ResolvedSpec } from "./spec-source.js";

export const OPENAPI_LAYER = "openapi";

const LEVEL_TO_CLASS: Record<number, FindingClass> = { 3: "breaking", 2: "needs-action", 1: "safe" };

/**
 * Changes oasdiff calls info because the API owner announced or added them, although a client that is still out
 * there notices: its call is gone, or starts to need a token.
 */
const CLIENT_VISIBLE_INFO_IDS: ReadonlySet<string> = new Set([
  "api-path-removed-with-deprecation",
  "api-removed-with-deprecation",
  "request-parameter-removed-with-deprecation",
  "api-security-added",
  "api-global-security-added",
]);

/**
 * oasdiff reports a breaking change inside an `allOf` (inherited DTOs, wrapped references) as a warning, because
 * another branch could make up for it. `compareSpecs` says when none does.
 */
const LOWERED_IN_ALL_OF = "all-of-not-flattened";

/** The checks oasdiff 1.46 rates as a warning by themselves (`oasdiff checks changelog`). */
const WARNING_CHECK =
  /^(?:request|response)-(?:body|property)-prefix-items-(?:added|removed)$|-wrapped-in-one-of-original-preserved$|-pattern-changed$|^request-parameter-property-(?:type-changed|removed)$|^request-(?:parameter|property)-removed$|^response-media-type-name-changed$|^api-security-component-(?:oauth-(?:refresh-|token-)?|openid-connect-)url-changed$|^request-(?:optional|required)-property-became-read-only$/;

/** Whether oasdiff would call the change breaking if it were not inside an `allOf`. */
export function isLoweredBreaking(change: OasdiffChange): boolean {
  return (
    change.level === 2 &&
    change.disclaimers?.includes(LOWERED_IN_ALL_OF) === true &&
    !WARNING_CHECK.test(change.id)
  );
}

function getClass(change: OasdiffChange, isBreak: ClassifyOptions["isBreak"]): FindingClass {
  const settled = isBreak(change);
  if (settled !== undefined) return settled ? "breaking" : "needs-action";
  const byLevel = LEVEL_TO_CLASS[change.level] ?? "breaking";
  return byLevel === "safe" && CLIENT_VISIBLE_INFO_IDS.has(change.id) ? "needs-action" : byLevel;
}

type FoundSpec = Extract<ResolvedSpec, { status: "found" }>;

type ClassifyOptions = {
  apiName: string;
  changes: OasdiffChange[];
  base: RefTree;
  revision: RefTree;
  baseSpec: FoundSpec;
  revisionSpec: FoundSpec;
  /** Whether a change oasdiff cannot judge (`compareSpecs`) is a break; `undefined` when its level counts. */
  isBreak: (change: OasdiffChange) => boolean | undefined;
};

function getOperation(change: OasdiffChange): string | undefined {
  return change.operation && change.path ? `${change.operation} ${change.path}` : undefined;
}

function toEvidencePath(file: string, spec: FoundSpec): string {
  if (spec.root === null) return spec.displayPath;
  const fromRoot = relative(spec.root, file);
  if (fromRoot === "" || fromRoot.startsWith("..") || isAbsolute(fromRoot)) return spec.displayPath;
  return fromRoot.split(sep).join("/");
}

function buildEvidence(
  source: OasdiffChange["baseSource"],
  tree: RefTree,
  spec: FoundSpec,
): Evidence | undefined {
  if (!source) return undefined;
  const evidence: Evidence = {
    side: tree.side,
    ref: tree.ref,
    commit: tree.commit,
    path: toEvidencePath(source.file, spec),
  };
  if (source.line !== undefined && source.line > 0) evidence.line = source.line;
  return evidence;
}

export type ClassifiedChange = { finding: Finding; operation: string | undefined };

export function classifyChanges(options: ClassifyOptions): ClassifiedChange[] {
  return options.changes.map((change) => {
    const evidence = [
      buildEvidence(change.baseSource, options.base, options.baseSpec),
      buildEvidence(change.revisionSource, options.revision, options.revisionSpec),
    ].filter((item): item is Evidence => item !== undefined);
    if (evidence.length === 0) {
      evidence.push({
        side: "revision",
        ref: options.revision.ref,
        commit: options.revision.commit,
        path: options.revisionSpec.displayPath,
      });
    }
    const operation = getOperation(change);
    const finding: Finding = {
      layer: OPENAPI_LAYER,
      scope: options.apiName,
      id: change.id,
      subject: operation ?? change.section ?? "(spec)",
      class: getClass(change, options.isBreak),
      message: change.text,
      evidence,
    };
    return { finding, operation };
  });
}

type AcceptUsage = { entry: AcceptEntry; count: number };

/**
 * Marks findings covered by an accept entry. An entry with an operation matches only that
 * operation; an entry without one matches only changes that belong to no operation, so a
 * reviewed false positive on one endpoint never hides the same check on another.
 */
export function applyAccept(
  changes: ClassifiedChange[],
  accept: AcceptEntry[],
): { findings: Finding[]; usage: AcceptUsage[] } {
  const usage = accept.map((entry) => ({ entry, count: 0 }));
  const result = changes.map(({ finding, operation }) => {
    const match = usage.find(({ entry }) => entry.id === finding.id && entry.operation === operation);
    if (!match) return finding;
    match.count += 1;
    return { ...finding, accepted: { reason: match.entry.reason } };
  });
  return { findings: result, usage };
}
