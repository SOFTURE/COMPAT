import { z } from "zod";
import { ok, type Result } from "../result.js";
import { type GitHubContext, getRepoJson } from "./github.js";

const statusesSchema = z.array(z.object({ state: z.string() }));

/** Whether the newest status of a deployment is `success`; a superseded one is marked `inactive`. */
export async function isDeploymentLive(context: GitHubContext, id: number): Promise<Result<boolean>> {
  const statuses = await getRepoJson(context, `/deployments/${id}/statuses?per_page=1`, statusesSchema);
  return statuses.ok ? ok(statuses.value[0]?.state === "success") : statuses;
}

/**
 * How much an environment is named like production: 2 when `prod` or `production` is a word of the name, 1 when
 * the name only contains it (`myprod`), 0 when it does not or says it is another one (`preprod`, `non-production`).
 */
export function rankProductionName(name: string): number {
  if (/(?:pre|non|not)[^a-z]*prod/i.test(name)) return 0;
  if (/(?<![a-z])prod(?:uction)?(?![a-z])/i.test(name)) return 2;
  return /prod/i.test(name) ? 1 : 0;
}
