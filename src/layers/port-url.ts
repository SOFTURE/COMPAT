import { z } from "zod";

/** Stands for the free port picked for an app the check starts, in its command line and in the URLs polled. */
export const PORT_PLACEHOLDER = "{port}";

function isHttpUrl(value: string): boolean {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

/** An http(s) URL that may contain `{port}`. */
export const portUrl = z
  .string()
  .refine(
    (url) => isHttpUrl(url.replaceAll(PORT_PLACEHOLDER, "1")),
    "must be an http(s) URL; '{port}' is allowed",
  );
