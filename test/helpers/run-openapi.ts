import { main } from "../../src/main.js";
import { createRepo, writeRepoFile } from "./git-repo.js";
import { createIo } from "./stub-layer.js";

type OpenapiFinding = { id: string; class: string; message: string; evidence: { line?: number }[] };

type OpenapiRun = { findings: OpenapiFinding[]; notes: string[] };

const toText = (spec: object | string) => (typeof spec === "string" ? spec : JSON.stringify(spec));

/** Runs the `openapi` layer of the CLI on one API whose spec differs between two commits; a string is a YAML spec. */
export async function compareOpenapiSpecs(
  base: object | string,
  revision: object | string,
  oasdiffPath: string,
  args: string[] = [],
): Promise<OpenapiRun> {
  const repo = createRepo([
    { files: { "api.json": toText(base) }, tag: "2.2.4" },
    { files: { "api.json": toText(revision) }, tag: "2.3.4" },
  ]);
  try {
    const api = { name: "api", source: { kind: "file", path: "api.json" } };
    const config = { layers: { openapi: { apis: [api], oasdiff: { path: oasdiffPath, args } } } };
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
