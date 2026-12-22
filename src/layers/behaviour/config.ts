import { z } from "zod";
import { globSchema } from "../../git/glob.js";
import { portUrl } from "../port-url.js";
import { escapeRegExp } from "../text.js";

export const RESULTS_KINDS = ["junit", "trx"] as const;

export type ResultsKind = (typeof RESULTS_KINDS)[number];

export const BEHAVIOUR_FINDING_IDS = ["base-test-failed"] as const;

const DEFAULT_START_TIMEOUT_SECONDS = 1800;
const DEFAULT_TEST_TIMEOUT_SECONDS = 3600;
const DEFAULT_STOP_TIMEOUT_SECONDS = 600;
const DEFAULT_COLLECT_TIMEOUT_SECONDS = 300;
const DEFAULT_VERIFY_RUN_TIMEOUT_SECONDS = 120;
const DEFAULT_VERIFY_URL_TIMEOUT_SECONDS = 30;
/** Stand for the resolved commit and the ref of the side whose stack `verify` probes. */
export const COMMIT_PLACEHOLDER = "{commit}";
export const REF_PLACEHOLDER = "{ref}";
const MAX_TIMEOUT_SECONDS = 86_400;
const MAX_RETRIES = 5;

const side = z.enum(["base", "revision"]);
const timeoutSeconds = z.number().int().positive().max(MAX_TIMEOUT_SECONDS);
const globs = z.union([globSchema, z.array(globSchema).min(1)]);

const startCommandSchema = z
  .strictObject({
    side: side.default("revision"),
    run: z.string().min(1),
    /** A long-running app the layer keeps alive during the tests and stops afterwards. */
    background: z.boolean().default(false),
    /** A URL polled until it answers 2xx before the tests start; needs `background`. */
    ready: portUrl.optional(),
    timeoutSeconds: timeoutSeconds.default(DEFAULT_START_TIMEOUT_SECONDS),
  })
  .refine((start) => start.ready === undefined || start.background, {
    path: ["ready"],
    message: "needs background: true (a script that exits is done when it exits)",
  });

const testCommandSchema = z.strictObject({
  side: side.default("base"),
  run: z.string().min(1),
  results: z.strictObject({
    kind: z.enum(RESULTS_KINDS),
    /** Result files, relative to the root of the test side's tree. */
    path: globs,
  }),
  timeoutSeconds: timeoutSeconds.default(DEFAULT_TEST_TIMEOUT_SECONDS),
});

const stopCommandSchema = z.strictObject({
  side: side.default("revision"),
  run: z.string().min(1),
  timeoutSeconds: timeoutSeconds.default(DEFAULT_STOP_TIMEOUT_SECONDS),
});

/**
 * Runs after a failed `start` or `test` and before `stop`, so what only the running stack holds (container logs)
 * survives the teardown; its output is saved next to the other command logs.
 */
const collectCommandSchema = z.strictObject({
  /** Defaults to the side `stop` runs at in that cycle. */
  side: side.optional(),
  run: z.string().min(1),
  timeoutSeconds: timeoutSeconds.default(DEFAULT_COLLECT_TIMEOUT_SECONDS),
});

/** The value the stack must report; `{commit}` and `{ref}` expand to the stack side's commit and ref. */
const expectedIdentity = z.string().min(1).default(COMMIT_PLACEHOLDER);

/**
 * An identity probe that runs after `start` and before the tests: it proves the started stack runs the code of the
 * side it was started at (and not an image built from another tree under a fixed tag). Either a shell command whose
 * stdout must match `expect`, or a URL whose 2xx body must match it.
 */
const verifyCommandSchema = z.union([
  z.strictObject({
    run: z.string().min(1),
    expect: expectedIdentity,
    timeoutSeconds: timeoutSeconds.default(DEFAULT_VERIFY_RUN_TIMEOUT_SECONDS),
  }),
  z.strictObject({
    url: portUrl,
    expect: expectedIdentity,
    timeoutSeconds: timeoutSeconds.default(DEFAULT_VERIFY_URL_TIMEOUT_SECONDS),
  }),
]);

export const acceptEntrySchema = z.strictObject({
  /** The full test name; `*` matches any run of characters. */
  test: z.string().min(1),
  reason: z.string().min(1),
});

export type AcceptEntry = z.infer<typeof acceptEntrySchema>;

export const behaviourConfigSchema = z
  .strictObject({
    start: startCommandSchema.optional(),
    test: testCommandSchema,
    stop: stopCommandSchema.optional(),
    verify: verifyCommandSchema.optional(),
    collect: collectCommandSchema.optional(),
    /** How many times the test command reruns while tests fail. */
    retries: z.number().int().min(0).max(MAX_RETRIES).default(0),
    /** Runs the tests against the test side's own stack first and drops tests that fail there. */
    baseline: z.boolean().default(false),
    accept: z.array(acceptEntrySchema).optional(),
  })
  .refine((config) => !config.baseline || config.start !== undefined, {
    path: ["baseline"],
    message:
      "needs start: without it both cycles run against the same stack, so every failing test would count as already failing",
  });

export type BehaviourConfig = z.infer<typeof behaviourConfigSchema>;

/** Whether a full test name matches an accept pattern, where `*` matches any run of characters. */
export function matchesTestPattern(name: string, pattern: string): boolean {
  const source = pattern.split("*").map(escapeRegExp).join("[^]*");
  return new RegExp(`^${source}$`).test(name);
}
