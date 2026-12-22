import { readEnvironmentEntries } from "./compose-environment.js";
import { getIndent, isBlank, maskYamlComments } from "./yaml-text.js";

/**
 * A key a compose service sets in its `environment`, with the 1-based line of the entry and the value as
 * written (`${SHOP_BASE_URL}`), or `null` for a pass-through entry (`- KEY`, `KEY:`).
 */
type ServiceVariable = { key: string; line: number; value: string | null };

// A key and a value each end at their last character that is no blank, so a long run of blanks is read once.
const KEY_LINE =
  /^( *)(?:"([^"]*)"|'([^']*)'|([^\s#'"-](?:[^:#]*[^ \t:#])?))[ \t]*:(?:[ \t]+((?:[^\n]*[^ \t\r])?))?[ \t\r]*$/;

/**
 * Reads the `environment` of one service under the top-level `services` of a compose file:
 * `- KEY=value`, `- KEY`, `KEY: value`, a flow list or mapping, an alias (`*env`) and merge keys (`<<: *env`), the
 * entries of the service itself first. Returns `null` when the file has no such service. A whole service merged
 * with `<<`, `extends` and `env_file` are not followed.
 */
export function readServiceEnvironment(text: string, service: string): ServiceVariable[] | null {
  const masked = maskYamlComments(text);
  const lines = masked.text.split("\n");
  const structural = (index: number): boolean =>
    !masked.scalarLines.has(index) && !isBlank(lines[index] as string);
  const services = findChild(lines, structural, { from: 0, parentIndent: -1, name: "services" });
  if (services === null) return null;
  const node = findChild(lines, structural, { from: services + 1, parentIndent: 0, name: service });
  if (node === null) return null;
  const nodeIndent = getIndent(lines[node] as string);
  const environment = findChild(lines, structural, {
    from: node + 1,
    parentIndent: nodeIndent,
    name: "environment",
  });
  if (environment === null) return [];
  const line = lines[environment] as string;
  const rest = (KEY_LINE.exec(line)?.[5] ?? "").trim();
  return readEnvironmentEntries(masked, { line: environment, indent: getIndent(line), rest }).map(
    ({ key, line, value }) => ({ key, line: line + 1, value }),
  );
}

type ChildSearch = { from: number; parentIndent: number; name: string };

/** The line of the direct child `name:` of the node indented by `parentIndent`, or `null`. */
function findChild(
  lines: string[],
  structural: (index: number) => boolean,
  { from, parentIndent, name }: ChildSearch,
): number | null {
  let childIndent: number | null = null;
  for (let index = from; index < lines.length; index += 1) {
    if (!structural(index)) continue;
    const line = lines[index] as string;
    const indent = getIndent(line);
    if (indent <= parentIndent) return null;
    childIndent ??= indent;
    if (indent !== childIndent) continue;
    const match = KEY_LINE.exec(line);
    if (match !== null && (match[2] ?? match[3] ?? match[4] ?? "").trim() === name) return index;
  }
  return null;
}
