import { expect, it } from "vitest";
import { locateOasdiff, OASDIFF_ENV_VAR } from "../../../src/layers/openapi/oasdiff.js";

it("takes an empty oasdiff variable for an unset one", async () => {
  const env = { PATH: "/nonexistent", [OASDIFF_ENV_VAR]: "" };
  expect(await locateOasdiff({ env, repoDir: "/" })).toEqual({ ok: true, value: { status: "not-found" } });
});
