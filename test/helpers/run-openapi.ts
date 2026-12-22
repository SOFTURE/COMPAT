import { main } from "../../src/main.js";
import { createRepo, writeRepoFile } from "./git-repo.js";
import { createIo } from "./stub-layer.js";

type OpenapiRun = { findings: { id: string; class: string; message: string }[]; notes: string[] };

/** Runs the `openapi` layer of the CLI on one API whose spec differs between two commits. */
export async function compareOpenapiSpecs(
  base: object,
  revision: object,
  oasdiffPath: string,
): Promise<OpenapiRun> {
  const repo = createRepo([
    { files: { "api.json": JSON.stringify(base) }, tag: "2.2.4" },
    { files: { "api.json": JSON.stringify(revision) }, tag: "2.3.4" },
  ]);
  try {
    const api = { name: "api", source: { kind: "file", path: "api.json" } };
    const config = { layers: { openapi: { apis: [api], oasdiff: { path: oasdiffPath } } } };
    writeRepoFile(repo, "c.json", JSON.stringify(config));
    const run = createIo(repo.dir);
    const refs = ["--base", "2.2.4", "--revision", "2.3.4"];
    await main(["check", ...refs, "--config", "c.json", "--format", "json"], run.io);
    const [layer] = JSON.parse(run.stdout()).layers;
    if (layer.status !== "ran") throw new Error(`the openapi layer ${layer.status}: ${layer.error}`);
    return { findings: layer.findings, notes: layer.notes };
  } finally {
    repo.cleanup();
  }
}
