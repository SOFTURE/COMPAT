export type Redact = (text: string) => string;

/** A shorter value is not taken for a secret: replacing it would garble ordinary text. */
const MIN_SECRET_CHARS = 8;
const REDACTED = "***";

/**
 * Returns a function that replaces every occurrence of the given secret values with `***`. Command output reaches
 * reports and log files, which nothing else masks; values shorter than 8 characters and unset ones are ignored.
 */
export function createRedactor(values: readonly (string | undefined)[]): Redact {
  const secrets = [...new Set(values)]
    .filter((value): value is string => value !== undefined && value.length >= MIN_SECRET_CHARS)
    // The longest first, so a secret that contains another one is replaced whole.
    .sort((a, b) => b.length - a.length);
  if (secrets.length === 0) return (text) => text;
  return (text) => secrets.reduce((redacted, secret) => redacted.replaceAll(secret, REDACTED), text);
}

/** Applies `redact` to every string of a JSON-like value (keys are left as they are) and returns the copy. */
export function redactDeep<T>(value: T, redact: Redact): T {
  if (typeof value === "string") return redact(value) as T;
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, redact)) as T;
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactDeep(item, redact)]),
    ) as T;
  }
  return value;
}
