import { describe, expect, it } from "vitest";
import { readTypescriptClient } from "../../../src/layers/client-usage/read-typescript-client.js";

const SETUP =
  'import axios from "axios";\nconst api = axios.create({ baseURL: BASE });\nconst PETS = "pets";\n';
const read = (body: string) => {
  const model = readTypescriptClient(`${SETUP}export const load = (id: string, old: boolean) => ${body};`);
  return {
    paths: model.operations.map(({ path }) => path),
    unread: model.unreadUrls.map(({ text }) => text),
  };
};

/* biome-ignore-start lint/suspicious/noTemplateCurlyInString: sources with template literals. */
describe("a path that code puts together", () => {
  it.each([
    ["an array", 'fetch([BASE, "api", "pets", id].join("/"))', "/api/pets/{}"],
    ["an array with a path in it", 'axios.get([BASE, "api/pets"].join("/"))', "/api/pets"],
    ["an array of an HTTP client", 'api.get(["pets", id].join("/"))', "/pets/{}"],
    ["an array in options", 'request({ url: [BASE, "pets"].join("/") })', "/pets"],
    ["an array passed on", 'send([BASE, "pets"].join("/"))', "/pets"],
    ["a joined variable", '{ const to = [BASE, "pets"].join("/"); return fetch(to); }', "/pets"],
    [
      "an array in a variable",
      '{ const parts = [BASE, "pets", id]; return fetch(parts.join("/")); }',
      "/pets/{}",
    ],
    ["a constant in an array", 'fetch([BASE, PETS, id].join("/"))', "/pets/{}"],
    ["a filtered array", 'fetch(["pets", id].filter(Boolean).join("/"))', "/pets/{}"],
    ["a mapped array", 'fetch(["pets", id].map(encodeURIComponent).join("/"))', "/pets/{}"],
    ["added arrays", 'fetch([BASE].concat(["pets"], id).join("/"))', "/pets/{}"],
    ["a spread array", 'fetch([BASE, ...["pets", id]].join("/"))', "/pets/{}"],
    ["one of two names", 'fetch([BASE, old ? "cats" : "pets"].join("/"))', "/pets"],
    ["an array with more behind it", 'fetch([BASE, "pets"].join("/") + "/" + id)', "/pets/{}"],
    ["an array behind a base", 'send(BASE + ["", "pets", id].join("/"))', "/pets/{}"],
    ["an array in a template", 'fetch(`${[BASE, "api", "pets"].join("/")}?x=1`)', "/api/pets"],
    ["an array behind a path", 'fetch(`${BASE}/api/${["pets", id].join("/")}`)', "/api/pets/{}"],
    ["a name in a template", 'fetch(`${BASE}/${"pets"}`)', "/pets"],
    ["concat behind a base", 'fetch(BASE.concat("/", "api", "/", "pets"))', "/api/pets"],
    ["concat behind a path", 'fetch("/api/pets/".concat(id, "/tags"))', "/api/pets/{}/tags"],
    ["concat of a relative path", 'send(BASE.concat("api/pets"))', "/api/pets"],
    ["a URL below a base", 'fetch(new URL("api/pets", BASE))', "/api/pets"],
    ["a URL of a template", "send(new URL(`./pets/${id}`, BASE).href)", "/pets/{}"],
    ["a URL in a variable", '{ const url = new URL("pets", BASE); return fetch(url); }', "/pets"],
    [
      "a path name that is set",
      '{ const to = new URL(BASE); to.pathname = "api/pets"; return fetch(to); }',
      "/api/pets",
    ],
    ["path.join", 'fetch(path.posix.join(BASE, "api", "pets"))', "/api/pets"],
    ["a function that joins", 'send(urlJoin(BASE, "pets", id))', "/pets/{}"],
    ["a function that joins behind a path", 'send(joinURL(BASE, "/api/pets", id))', "/api/pets/{}"],
    ["a function that makes a URL", 'fetch(buildUrl("pets", id))', "/pets/{}"],
    ["a relative path of one segment", 'fetch(BASE + "pets")', "/pets"],
    ["a constant", "fetch(PETS)", "/pets"],
    ["a request by the client itself", 'api("pets")', "/pets"],
    ["options of the client itself", 'api({ url: "pets" })', "/pets"],
    ["a wrapped URL", 'fetch(encodeURI(BASE + "/" + "pets"))', "/pets"],
  ])("is read from %s", (_, body, path) => {
    const { paths, unread } = read(body);
    expect(paths).toContain(path);
    expect(unread).toEqual([]);
  });

  it.each([
    ["an array that changes", '{ const parts = [BASE]; parts.push("pets"); return fetch(parts.join("/")); }'],
    ["a constant nobody read", 'fetch([BASE, IMPORTED].join("/"))'],
    ["a relative path of a request", 'fetch(BASE + "/" + "pets")'],
  ])("fails the layer for %s", (_, body) => {
    expect(read(body).unread).toHaveLength(1);
  });

  it.each([
    'console.log([day, month].join("/"))',
    'keys.filter(Boolean).join("/")',
    'file.split("/").slice(1).join("/")',
    'names.concat("pets").length',
    'cache.get("pets")',
    "fetch(new URL(id, BASE))",
    "fetch([BASE, id].join('/'))",
    "fetch(`${BASE}/${id}`)",
    'fetch(getUrl({ page: "x" }))',
  ])("is no path and no failure: %s", (body) => {
    const { paths, unread } = read(body);
    expect(paths.filter((path) => /[a-z]/.test(path) && path !== "/pets")).toEqual([]);
    expect(unread).toEqual([]);
  });

  it("keeps the method and leaves a path that was read as it is", () => {
    const client = (url: string) => `
export const createPet = (body: Pet) => axios.post(${url}, body);`;
    expect(readTypescriptClient(client('[BASE, "api", "pets"].join("/")')).operations).toMatchObject([
      { method: "post", path: "/api/pets", functionName: "createPet" },
    ]);
    for (const url of [
      "`${BASE}/api/pets`",
      'BASE + "/api/pets"',

      'getUrl("/api/pets")',
    ]) {
      const { operations } = readTypescriptClient(client(url));
      expect(operations.filter(({ path }) => path.endsWith("pets"))).toHaveLength(1);
    }
  });
});
/* biome-ignore-end lint/suspicious/noTemplateCurlyInString: sources with template literals. */
