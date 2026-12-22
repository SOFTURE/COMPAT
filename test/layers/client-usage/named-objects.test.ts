import { describe, expect, it } from "vitest";
import { clientUsageLayer } from "../../../src/layers/client-usage/client-usage-layer.js";
import type { ClientPackages } from "../../../src/layers/client-usage/module-names.js";
import { findObjectUses } from "../../../src/layers/client-usage/object-uses.js";
import {
  readIdentifiers,
  readMemberUses,
  readTypescriptClient,
  scanSource,
} from "../../../src/layers/client-usage/read-typescript-client.js";
import { refineFindings } from "../../../src/layers/client-usage/refine.js";
import { main } from "../../../src/main.js";
import { createRepo, writeRepoFile } from "../../helpers/git-repo.js";
import { createFinding, createIo, createStubLayer } from "../../helpers/stub-layer.js";

const CLIENT_PATH = "src/api/client.ts";

const removed = createFinding("breaking", { layer: "openapi", scope: "shop", subject: "POST /api/pets" });

/** The class that the removed operation keeps for a client and the files that use it. */
const refine = (
  client: string,
  files: Record<string, string>,
  packages?: ClientPackages,
): string | undefined => {
  const texts = Object.values(files);
  const usage = {
    client: "web",
    api: "shop",
    ref: "1.0.0",
    commit: "c".repeat(40),
    clientPath: CLIENT_PATH,
    model: readTypescriptClient(client),
    sourceIdentifiers: new Set(texts.flatMap((text) => [...readIdentifiers(text)])),
    memberUses: new Set(texts.flatMap((text) => [...readMemberUses(text)])),
    sources: Object.entries(files).map(([path, text]) => ({ path, text })),
    packages,
  };
  return refineFindings([removed], [usage]).revisions[0]?.finding.class;
};

const FUNCTIONS = `const listPets = () => axios.get("/api/pets");
const createPet = (pet: Pet) => axios.post("/api/pets", pet);
`;
const OBJECT = `${FUNCTIONS}export const petApi = { listPets, createPet };`;
const FACTORY = `export const getPetApi = () => {\n${FUNCTIONS}return {listPets,createPet}};
export type ListPetsResult = NonNullable<Awaited<ReturnType<ReturnType<typeof getPetApi>["listPets"]>>>;`;
const DEFAULT = `${FUNCTIONS}export default { listPets, createPet };`;
const NESTED = `${FUNCTIONS}export const api = { pets: { listPets, createPet } };`;
const IMPORT = 'import { petApi } from "./api/client";\n';
const IMPORT_FACTORY = 'import { getPetApi } from "./api/client";\n';
const IMPORT_DEFAULT = 'import pets from "./api/client";\n';
const IMPORT_NESTED = 'import { api } from "./api/client";\n';

describe("client functions that an object holds under their own name", () => {
  it.each([
    ["an object", OBJECT, `${IMPORT}petApi.listPets();`],
    [
      "keys that repeat the names",
      OBJECT.replace("{ listPets, createPet }", "{ listPets: listPets, createPet: createPet }"),
      `${IMPORT}petApi.listPets();`,
    ],
    ["an object with a type", OBJECT.replace("petApi =", "petApi: PetApi ="), `${IMPORT}petApi?.listPets();`],
    [
      "an object exported by a list",
      `${FUNCTIONS}const petApi = { listPets, createPet };\nexport { petApi };`,
      `${IMPORT}petApi.listPets();`,
    ],
    [
      "an object exported under another name",
      `${FUNCTIONS}const own = { listPets, createPet };\nexport { own as petApi };`,
      `${IMPORT}petApi.listPets();`,
    ],
    [
      "a name that is the default export",
      `${FUNCTIONS}const petApi = { listPets, createPet };\nexport default petApi;`,
      `${IMPORT_DEFAULT}pets.listPets();`,
    ],
    ["a default export", DEFAULT, `${IMPORT_DEFAULT}pets.listPets();`],
    [
      "a default export and a use of its import as a value elsewhere",
      DEFAULT,
      'import App from "./App";\nimport pets from "@/api/client";\nmount(App);\npets.listPets();',
    ],
    [
      "a class field",
      `${FUNCTIONS}export class Api { pets = { listPets, createPet }; }`,
      "const api = new Api();\napi.pets.listPets();",
    ],
    ["a nested object", NESTED, `${IMPORT_NESTED}api.pets.listPets();`],
    [
      "a default export of a whole module",
      DEFAULT,
      'import * as api from "./api/client";\napi.default.listPets();',
    ],
    [
      "a default export by require",
      DEFAULT,
      'const { default: pets } = require("./api/client");\npets.listPets();',
    ],
    [
      "a member of a whole module",
      OBJECT,
      'import * as api from "./api/client";\nconst own = api.petApi;\nown.listPets();',
    ],
    ["the callback of a promise", OBJECT, 'import("./api/client").then((m) => m.petApi.listPets());'],
    [
      "a pattern in the callback of a promise",
      DEFAULT,
      'import("./api/client").then(async ({ default: pets }) => pets.listPets());',
    ],
    ["another module that is loaded", DEFAULT, 'run(require("./api/server").default);\npets.listPets();'],
    [
      "a nested object taken out",
      NESTED,
      `${IMPORT_NESTED}const { pets } = api;\nconst own = api.pets;\npets.listPets();\nown.listPets();`,
    ],
    ["a pattern", OBJECT, `${IMPORT}const { listPets } = petApi;\nlistPets();`],
    ["a pattern with another name", OBJECT, `${IMPORT}const { listPets: load } = petApi;\nload();`],
    [
      "an import under another name",
      OBJECT,
      'import { petApi as pets } from "./api/client";\npets.listPets();',
    ],
    ["a member read by a string", OBJECT, `${IMPORT}petApi["listPets"]();`],
    ["a template hole", OBJECT, `${IMPORT}const text = \`\${petApi.listPets()}\`;`],
    ["a type", OBJECT, `${IMPORT}type Api = typeof petApi;\npetApi.listPets();`],
    ["a factory", FACTORY, `${IMPORT_FACTORY}const { listPets } = getPetApi();\nlistPets();`],
    [
      "a factory called in place",
      FACTORY,
      `${IMPORT_FACTORY}export const load = () => getPetApi().listPets();`,
    ],
    [
      "a factory in a variable",
      FACTORY,
      `${IMPORT_FACTORY}const api = getPetApi()\nexport const load = () => api.listPets()`,
    ],
    [
      "a factory in a field",
      FACTORY,
      `${IMPORT_FACTORY}class Pets { private api = getPetApi(); load() { return this.api.listPets(); } }`,
    ],
    [
      "a composable",
      `export function usePets() {\n${FUNCTIONS}return { listPets, createPet };\n}`,
      "const { listPets: load } = usePets();\nload();",
    ],
    [
      "a hook of the client that reads the member",
      `${OBJECT}\nexport const usePets = () => useQuery({ queryFn: () => petApi.listPets() });`,
      "usePets();",
    ],
  ])("counts one the sources never name as not called: %s", (_, client, source) => {
    expect(refine(client, { "src/app.ts": source })).toBe("safe");
    const named = `${source}\nconst { createPet } = other;`;
    expect(refine(client, { "src/app.ts": named })).toBe("breaking");
  });

  it("follows the object through a file that passes it on under another name", () => {
    const index = 'export { petApi as pets } from "./client";';
    const read = (use: string) =>
      refine(OBJECT, { "src/api/index.ts": index, "src/app.ts": `import { pets } from "./api";\n${use}` });
    expect(read("pets.listPets();")).toBe("safe");
    expect(read("run(pets);")).toBe("breaking");
    const passed = { "src/api/index.ts": 'export { default as pets } from "./client";' };
    expect(refine(DEFAULT, { ...passed, "src/app.ts": "pets.listPets();" })).toBe("safe");
    expect(refine(DEFAULT, { ...passed, "src/app.ts": "run(pets);" })).toBe("breaking");
  });

  it("knows the default export of a package of the repository that holds the client", () => {
    const read = (folder: string) =>
      refine(
        DEFAULT,
        { "app/a.ts": 'import pets from "@acme/pets";\nrun(pets);' },
        { installed: new Set(), local: new Map([["@acme/pets", folder]]) },
      );
    expect(read("src/api")).toBe("breaking");
    expect(read("src/other")).toBe("safe");
  });

  it("reads the words of a file once for all objects of a client", () => {
    const { s } = scanSource("petApi.listPets();\nrun(other);");
    let reads = 0;
    const tokens = new Proxy(s.tokens, {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) reads++;
        return Reflect.get(target, key, receiver);
      },
    });
    const files = [{ path: "a.ts", scans: [{ ...s, tokens }], unread: new Set<string>() }];
    const find = (name: string) => findObjectUses(files, [{ name, path: [] }], { isClient: false });
    expect(find("other").isHandedOn).toBe(true);
    reads = 0;
    expect(find("userApi").isHandedOn).toBe(false);
    expect(reads).toBe(0);
  });

  it.each([
    ["an argument", OBJECT, `${IMPORT}Object.values(petApi).forEach((send) => send());`],
    ["an argument beside a call by name", OBJECT, `${IMPORT}petApi.listPets();\ncreateProxy(petApi);`],
    ["an argument in an object", OBJECT, `${IMPORT}run({ petApi });`],
    ["an argument under another key", OBJECT, `${IMPORT}run({ api: petApi });`],
    ["a list", OBJECT, `${IMPORT}useEffect(load, [petApi]);`],
    ["a spread", OBJECT, `${IMPORT}run({ ...petApi });`],
    ["a key", OBJECT, `${IMPORT}petApi[name]();`],
    ["a property of JSX", OBJECT, `${IMPORT}const view = <Pets api={petApi} />;`],
    ["the rest of a pattern", OBJECT, `${IMPORT}const { listPets, ...others } = petApi;\nrun(others);`],
    ["a key of a pattern", OBJECT, `${IMPORT}const { [name]: send } = petApi;\nsend();`],
    ["a result", OBJECT, `${IMPORT}export const useApi = () => petApi;`],
    ["a cast", OBJECT, `${IMPORT}const api = petApi as Record<string, Send>;\napi[name]();`],
    ["another variable", OBJECT, `${IMPORT}const api = petApi;\nrun(api);`],
    ["another name of an import", OBJECT, 'import { petApi as pets } from "./api/client";\nrun(pets);'],
    ["a member of a member", OBJECT, `${IMPORT}this.api = petApi;\nrun(this.api);`],
    ["a branch", OBJECT, `${IMPORT}const api = isMock ? mocks : petApi;\napi[name]();`],
    ["a template hole", OBJECT, `${IMPORT}const text = \`\${run(petApi)}\`;`],
    ["a dynamic import", OBJECT, 'const { petApi: pets } = await import("./api/client");\nrun(pets);'],
    ["a default export", DEFAULT, `${IMPORT_DEFAULT}run(pets);`],
    ["a default export by an alias", DEFAULT, 'import pets from "@/api/client";\nrun(pets);'],
    ["a default export by require", DEFAULT, 'run(require("./api/client").default);'],
    ["a default export in a variable", DEFAULT, 'const pets = require("./api/client").default;\nrun(pets);'],
    [
      "a default export of a whole module",
      DEFAULT,
      'import * as api from "./api/client";\nrun(api.default);',
    ],
    ["a default export awaited", DEFAULT, 'run((await import("./api/client")).default);'],
    [
      "a default export in a pattern",
      DEFAULT,
      'const { default: pets } = await import("./api/client");\nrun(pets);',
    ],
    ["a default export in a promise", DEFAULT, 'import("./api/client").then((api) => run(api.default));'],
    ["a callback by its name", OBJECT, 'import("./api/client").then(run);'],
    ["the result of a callback", OBJECT, 'import("./api/client").then((m) => m.petApi).then(run);'],
    [
      "a pattern in a callback",
      OBJECT,
      'import("./api/client").then(({ petApi: pets }) => {\n  run(pets);\n});',
    ],
    ["the whole module", OBJECT, 'import * as api from "./api/client";\nrun(api);'],
    ["the whole module by require", OBJECT, 'const api = require("./api/client");\nrun(api);'],
    ["a nested object", NESTED, `${IMPORT_NESTED}run(api.pets);`],
    ["the object around it", NESTED, `${IMPORT_NESTED}run(api);`],
    ["a nested object taken out", NESTED, `${IMPORT_NESTED}const { pets: own } = api;\nrun(own);`],
    ["what a factory returns", FACTORY, `${IMPORT_FACTORY}run(getPetApi());`],
    ["what a factory gives a variable", FACTORY, `${IMPORT_FACTORY}const api = getPetApi();\nrun(api);`],
    ["a factory", FACTORY, `${IMPORT_FACTORY}useApi(getPetApi);`],
    ["a promise", FACTORY, `${IMPORT_FACTORY}getPetApi().then(run);`],
    ["a context", FACTORY, `${IMPORT_FACTORY}export const Api = createContext(getPetApi());`],
  ])("counts every member of an object that the sources hand on as called: %s", (_, client, source) => {
    expect(refine(client, { "src/app.ts": source })).toBe("breaking");
  });

  it.each([
    [
      "a call that gets the members",
      `${FUNCTIONS}export const petApi = createProxy({ listPets, createPet });`,
    ],
    ["a call that gets the object", `${OBJECT}\nexport const proxy = createProxy(petApi);`],
    ["a statement that calls", `${OBJECT}\nregister(petApi);`],
    ["a spread", `${OBJECT}\nexport const all = { ...petApi, version: 1 };`],
    ["a key", `${OBJECT}\nexport const send = (name: string) => petApi[name]();`],
    ["another variable", `${OBJECT}\nconst own = petApi;\nregister(own);`],
    ["another key", `${FUNCTIONS}export const petApi = { list: listPets, add: createPet };`],
    ["a list", `${FUNCTIONS}export const senders = [listPets, createPet];`],
    [
      "a variable of a function",
      `export function start() {\n${FUNCTIONS}const own = { listPets, createPet };\nrun(own); }`,
    ],
    ["what a member returns", `${FUNCTIONS}export const make = { pets: () => ({ listPets, createPet }) };`],
    [
      "an option of a call",
      `${FUNCTIONS}export const store = defineStore({ actions: { listPets, createPet } });`,
    ],
  ])("counts every member as called when the client hands it on: %s", (_, client) => {
    expect(refine(client, { "src/app.ts": `${IMPORT}petApi.listPets();` })).toBe("breaking");
  });

  it.each([
    [
      "reads the members by name",
      "const { listPets } = getPetApi();\nexport const load = () => listPets();",
      0,
    ],
    ["hands the object on", "export const views = createViews(getPetApi());", 1],
  ])("decides the gate for a removed endpoint of a client that %s", async (_, use, exitCode) => {
    const findings = [removed];
    const openapi = createStubLayer("openapi", () => ({
      layer: "openapi",
      status: "ran",
      findings,
      notes: [],
    }));
    const client = {
      name: "web",
      api: "shop",
      refs: ["1"],
      generatedClient: { kind: "typescript", path: CLIENT_PATH },
      sources: ["src/**/*.ts"],
    };
    const repo = createRepo([
      { files: { [CLIENT_PATH]: FACTORY, "src/app.ts": `${IMPORT_FACTORY}${use}` }, tag: "1" },
      { files: { "server.txt": "2" }, tag: "2" },
    ]);
    try {
      const layers = { openapi: {}, "client-usage": { clients: [client] } };
      writeRepoFile(repo, "c.json", JSON.stringify({ layers }));
      const run = createIo(repo.dir, [openapi, clientUsageLayer]);
      const args = ["check", "--base", "1", "--revision", "2", "--config", "c.json"];
      expect(await main(args, run.io)).toBe(exitCode);
      expect(run.stdout()).toContain(exitCode === 0 ? "not called by web@1" : "called by web@1");
    } finally {
      repo.cleanup();
    }
  });
});
