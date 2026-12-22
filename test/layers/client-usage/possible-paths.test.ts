import { describe, expect, it } from "vitest";
import { readTypescriptClient } from "../../../src/layers/client-usage/read-typescript-client.js";
import { type ClientRefUsage, refineFindings } from "../../../src/layers/client-usage/refine.js";
import { createFinding } from "../../helpers/stub-layer.js";

const LIST = 'import axios from "axios";\nexport const listOwners = () => axios.get("/api/owners");\n';

const LISTS = 'const LISTS: Record<Kind, string> = { pets: "/api/pets" };\n';

/** The class of removed operations for a client; a client that fails the layer refines nothing. */
function refine(client: string, subjects: string[]): (string | undefined)[] {
  const model = readTypescriptClient(client);
  expect(model.unreadUrls).toEqual([]);
  const usage: ClientRefUsage = {
    client: "web",
    api: "api",
    ref: "1",
    commit: "c".repeat(40),
    clientPath: "client.ts",
    model,
  };
  const findings = subjects.map((subject) =>
    createFinding("breaking", {
      layer: "openapi",
      scope: "api",
      id: "api-removed",
      subject,
      message: "removed",
    }),
  );
  const { revisions } = refineFindings(findings, [usage]);
  return subjects.map((_, at) => revisions.find(({ index }) => index === at)?.finding.class);
}

const get = (url: string) => `export const getPet = (id: string) => axios.get(${url});`;
const load = (body: string) => `export const getPet = async (id: string) => { ${body} };`;

/* biome-ignore-start lint/suspicious/noTemplateCurlyInString: sources with template literals. */
describe("a request that does not show its path plainly", () => {
  const PET = "GET /api/pets/{petId}";

  it.each([
    ["a constant", `const PETS = "/api/pets";\n${get("`${PETS}/${id}`")}`],
    ["a constant and +", `const PETS = "/api/pets";\n${get('PETS + "/" + id')}`],
    ["a constant with a slash", `const PETS = "/api/pets/";\n${get("PETS + id")}`],
    [
      "a constant and an encoded id",
      `const PETS = "/api/pets";\n${get('PETS + "/" + encodeURIComponent(id)')}`,
    ],
    ["a constant or more", `const PETS = "/api/pets";\n${get('id ? PETS + "/" + id : PETS')}`],
    [
      "a constant and an optional part",
      `const PETS = "/api/pets";\n${get('`${PETS}${id ? `/${id}` : ""}`')}`,
    ],
    [
      "a constant of a constant",
      `const API = "/api";\nconst PETS = \`\${API}/pets\`;\n${get("`${PETS}/${id}`")}`,
    ],
    ["a name of a resource", `const PETS = "pets";\n${get("`${API_URL}/${PETS}/${id}`")}`],
    ["a name of a resource and +", `const PETS = "pets";\n${get('API_URL + "/" + PETS + "/" + id')}`],
    ["a member of an object", `const URLS = { pets: "/api/pets" };\n${get("`${URLS.pets}/${id}`")}`],
    ["a member read by a key", `const URLS = { pets: "/api/pets" };\n${get("`${URLS[kind]}/${id}`")}`],
    ["a member of an enum", `enum Url { Pets = "/api/pets" }\n${get("`${Url.Pets}/${id}`")}`],
    ["a variable of the function", load('const url = "/api/pets"; return axios.get(`${url}/${id}`);')],
    ["a variable that grows", load('let url = "/api/pets"; url += "/" + id; return axios.get(url);')],
    [
      "a variable that may grow",
      load('let url = "/api/pets"; if (id) url += `/${id}`; return axios.get(url);'),
    ],
    ["a variable given anew", load('let url = API + "/pets"; url = url + "/" + id; return axios.get(url);')],
    [
      "a field of a class",
      'class Pets { url = "/api/pets"; get(id: string) { return this.http.get(`${this.url}/${id}`); } }',
    ],
    [
      "a field of a class and +",
      "class Pets { url = `${env.api}/api/pets/`; get(id: string) { return this.http.get(this.url + id); } }",
    ],
    [
      "a field that a constructor sets",
      'class Pets { constructor(api: string) { this.url = api + "/api/pets"; } get(id: string) { return this.http.get(`${this.url}/${id}`); } }',
    ],
    [
      "a base class",
      'class Crud { constructor(private path: string) {} get(id: string) { return http.get(`${this.path}/${id}`); } }\nclass Pets extends Crud { constructor() { super("/api/pets"); } }',
    ],
    [
      "a factory",
      'const crud = (path: string) => ({ get: (id: string) => axios.get(`${path}/${id}`) });\nexport const pets = crud("/api/pets");',
    ],
    [
      "a helper that adds the id",
      'const getOne = (kind: string, id: string) => axios.get(`${BASE}/${kind}/${id}`);\nexport const getPet = (id: string) => getOne("pets", id);',
    ],
    [
      "a base URL with a path",
      'const api = axios.create({ baseURL: "https://api.test/api/pets" });\nexport const getPet = (id: string) => api.get(`/${id}`);',
    ],
    [
      "a bare id below a base URL",
      'const api = axios.create({ baseURL: "/api/pets" });\nexport const getPet = (id: string) => api.get(id);',
    ],
    ["a relative path", get("`api/pets/${id}`")],
    ["a relative path behind a base", get('BASE + "api/pets/" + id')],
    ["an array", get('[BASE, "api", "pets", id].join("/")')],
    ["an array that is filtered", get('["", "api", "pets", id].filter(Boolean).join("/")')],
    [
      "an array that grows",
      load('const parts = [BASE]; parts.push("pets", id); return axios.get(parts.join("/"));'),
    ],
    ["an array behind a path", get('`${BASE}/api/${["pets", id].join("/")}`')],
    [
      "an array for a function of another file",
      `export const getPet = (id: string) => send([BASE, "pets", id].join("/"));`,
    ],
    ["concat", get('BASE.concat("/api/", "pets/", id)')],
    ["a function that joins", get('urlJoin(BASE, "pets", id)')],
    ["a function that makes a URL", get('buildUrl("pets", id)')],
    [
      "a function of the file",
      `const petUrl = (id: string) => PETS + "/" + id;\nconst PETS = "/api/pets";\n${get("petUrl(id)")}`,
    ],
    ["a URL below a base", get("new URL(`pets/${id}`, BASE)")],
    [
      "a path name that is set",
      load("const to = new URL(BASE); to.pathname = `api/pets/${id}`; return fetch(to);"),
    ],
    ["a wrapped URL", get('encodeURI(BASE + "/" + "pets" + "/" + id)')],
    [
      "options",
      `const PETS = "/api/pets";\nexport const getPet = (id: string) => request({ url: PETS + "/" + id, method: "GET" });`,
    ],
  ])("keeps the class of what it may call by %s", (_, code) => {
    expect(refine(LIST + code, [PET, "GET /api/stores/{id}", "GET /api/pets/{petId}/photos"])).toEqual([
      "breaking",
      "safe",
      "safe",
    ]);
  });

  const CRUD = (get: string) =>
    `class Crud<T> { constructor(protected http: HttpClient, private path: string) {} getOne(id: string) { return this.http.get<T>(${get}); } }`;
  const rtk = (endpoints: string) =>
    `const api = createApi({ reducerPath: "stores", baseQuery: fetchBaseQuery({ baseUrl: API }), tagTypes: ["Stores"], endpoints: (build) => ({ ${endpoints} }) });`;
  const FETCHER = "const fetcher = (path: string) => http.get(path).then((r) => r.data);\n";

  it.each([
    [
      "a base class",
      `${CRUD("`${env.api}/${this.path}/${id}`")}\nclass Pets extends Crud<Pet> { constructor(http: HttpClient) { super(http, "pets"); } }`,
    ],
    [
      "a base class and a base in front",
      `${CRUD("`${env.api}/${this.path}/${id}`")}\nclass Pets extends Crud<Pet> { constructor(http: HttpClient) { super(http, env.api + "pets"); } }`,
    ],
    [
      "a base class and +",
      `${CRUD('this.path + "/" + id')}\nclass Pets extends Crud<Pet> { constructor(http: HttpClient) { super(http, "api/pets"); } }`,
    ],
    [
      "a factory",
      'const crud = (kind: string) => ({ get: (id: string) => http.get(`/${kind}/${id}`) });\nexport const pets = crud("pets");',
    ],
    [
      "a factory with a prefix",
      'const crud = (kind: string) => ({ get: (id: string) => http.get(`/api/${kind}/${id}`) });\nexport const pets = crud("pets");',
    ],
    [
      "a factory with options",
      'const crud = ({ kind }: Options) => ({ get: (id: string) => http.get(`/${kind}/${id}`) });\nexport const pets = crud({ kind: "pets" });',
    ],
    [
      "a factory of hooks",
      'function crud(kind: string) { return { useOne: (id: string) => useQuery({ queryKey: [kind, id], queryFn: () => http.get(`/${kind}/${id}`) }) }; }\nexport const pets = crud("pets");',
    ],
    [
      "a helper that gets the name last",
      'const getOne = (id: string, kind: string) => http.get(`/${kind}/${id}`);\nexport const getPet = (id: string) => getOne(id, "pets");',
    ],
    [
      "a hook that gets the function",
      `${FETCHER}export const usePet = (id: string) => useSWR(\`pets/\${id}\`, fetcher);`,
    ],
    ["RTK Query", rtk("getPet: build.query({ query: (id) => `pets/${id}` })")],
    ["RTK Query and a block", rtk("getPet: build.query({ query(id) { return `pets/${id}`; } })")],
    [
      "RTK Query beside a mutation",
      rtk(
        'getPet: build.query({ query: (id) => `pets/${id}`, providesTags: ["Stores"] }), add: build.mutation({ query: (body) => ({ url: "pets", method: "POST", body }) })',
      ),
    ],
    [
      "RTK Query and a constant",
      `const PETS = "pets";\n${rtk('getPet: build.query({ query: (id) => PETS + "/" + id })')}`,
    ],
    [
      "RTK Query of another file",
      "baseApi.injectEndpoints({ endpoints: (build) => ({ getPet: build.query({ query: (id) => `pets/${id}` }) }) });",
    ],
    ["a client that is called", "export const getPet = (id: string) => ky(`pets/${id}`).json();"],
    [
      "a client of another file that is called",
      'import { api } from "./http";\nexport const getPet = (id: string) => api(`pets/${id}`).json();',
    ],
  ])("keeps the class of what it may get from elsewhere through %s", (_, code) => {
    expect(
      refine(LIST + code, [PET, "GET /api/stores", "GET /api/stores/{id}", "GET /api/pets/{petId}/photos"]),
    ).toEqual(["breaking", "safe", "safe", "safe"]);
  });

  it.each([
    ["a hook that gets the function", `${FETCHER}export const usePets = () => useSWR("pets", fetcher);`],
    ["RTK Query", rtk('getPets: build.query({ query: () => "pets" })')],
    ["a client that is called", 'import { api } from "./http";\nexport const listPets = () => api("pets");'],
  ])("takes a whole text for no more than it says: %s", (_, code) => {
    expect(refine(LIST + code, ["GET /api/pets", PET])).toEqual(["breaking", "safe"]);
  });

  it("adds what an open request puts behind the text, with its method", () => {
    const client = `${CRUD("`/${this.path}/${id}/photos`")}\nclass Pets extends Crud<Pet> { constructor(http: HttpClient) { super(http, "pets"); } }`;
    const subjects = ["GET /api/pets/{petId}/photos", "PUT /api/pets/{petId}/photos", PET];
    expect(refine(LIST + client, subjects)).toEqual(["breaking", "safe", "safe"]);
  });

  it("may call any path by a name of another file", () => {
    const client = 'import { URLS } from "./urls";\nexport const getPet = () => axios.get(URLS.pet);\n';
    expect(refine(client + LIST, ["GET /api/pets", "DELETE /api/pets/{petId}"])).toEqual([
      "breaking",
      "safe",
    ]);
  });

  it.each([
    [
      "a cache key",
      'export const useStores = () => useQuery({ queryKey: ["stores"], queryFn: () => fetcher("pets") });',
    ],
    ["keys", 'export const storeKeys = { all: ["stores"] as const };'],
    [
      "a tag",
      'export const store = { providesTags: (found) => (found ? [{ type: "stores" }] : ["stores"]) };',
    ],
    ["a module", 'import stores from "./stores";'],
    ["the key of an object", 'export const titles = { "stores": 1 };'],
    ["the key of a member", 'export const title = titles["stores"];'],
    ["a type", 'export const show = (kind: "stores" | "owners") => kind;\nexport type Kind = "stores";'],
    ["a comparison", 'export const isStore = (kind: string) => kind === "stores";'],
    [
      "a store of values",
      'export const save = (form: FormData) => { form.append("stores", "1"); localStorage.setItem("stores", "1"); };',
    ],
    ["a cookie", 'export const store = () => cookies().get("stores");'],
    ["a request sent again", "http.interceptors.response.use(null, (error) => http(error.config));"],
  ])("takes no path from %s beside an open request", (_, code) => {
    expect(refine(`${LIST}${FETCHER}export { fetcher };\n${code}`, ["GET /api/stores"])).toEqual(["safe"]);
  });

  it("takes texts for paths only when some request is open", () => {
    const wrapper = `const request = (path: string) => fetch(BASE + path);
export const listOwners = () => request("/api/owners");
export const listTags = () => { track("stores"); return request("/api/tags"); };`;
    expect(refine(wrapper, ["GET /api/stores", "GET /api/tags"])).toEqual(["safe", "breaking"]);
  });

  it("knows the method and the names that lead to the path", () => {
    const client = `${LIST}
const URLS = { pets: "/api/pets", stores: "/api/stores" };
export const getPet = (id: string) => axios.get(\`\${URLS.pets}/\${id}\`);
export const listStores = () => { const url = "/api/stores"; return axios.get(url); };
export const getTag = (id: string) => { const url = "/api/tags"; return axios.get(url + "/" + id); };`;
    expect(
      refine(client, [PET, "DELETE /api/pets/{petId}", "GET /api/stores/{id}", "GET /api/tags/{id}"]),
    ).toEqual(["breaking", "safe", "safe", "breaking"]);
  });

  it("counts only where the sources name the function or the client calls it", () => {
    const client = `${LIST}
export class Pets {
  private url = "/api/pets";
  get(id: string) { return this.http.get(\`\${this.url}/\${id}\`); }
  remove(id: string) { return this.http.delete(\`\${this.url}/\${id}\`); }
  drop(id: string) { return this.http.patch(\`\${this.url}/\${id}\`); }
  dropAll(ids: string[]) { return ids.map((id) => this.drop(id)); }
}`;
    const model = readTypescriptClient(client);
    const called = (method: string, names: string[]) => {
      const usage = { client: "web", api: "api", ref: "1", commit: "c", clientPath: "client.ts", model };
      const finding = createFinding("breaking", {
        layer: "openapi",
        scope: "api",
        subject: `${method} /api/pets/{petId}`,
      });
      return refineFindings([finding], [{ ...usage, sourceIdentifiers: new Set(names) }]).revisions[0]
        ?.finding.class;
    };
    expect(called("GET", ["get"])).toBe("breaking");
    expect(called("DELETE", ["get"])).toBe("safe");
    expect(called("PATCH", ["dropAll"])).toBe("breaking");
  });

  it.each([
    [
      "a query that is collected",
      'const q = ["a=1"]; q.push(`b=${id}`); return axios.get(`/api/pets?${q.join("&")}`);',
    ],
    [
      "a query behind +",
      'const q = ["a=1"]; q.push("b=" + id); return axios.get("/api/pets?" + q.join("&"));',
    ],
    [
      "seven filters",
      'return axios.get(`/api/pets?a=${f.a ?? ""}&b=${f.b ?? ""}&c=${f.c ?? ""}&d=${f.d ?? ""}&e=${f.e ?? ""}&f=${f.f ?? ""}&g=${f.g ?? "x"}`);',
    ],
    [
      "a filter of OData",
      'const all = ["x eq 1"]; all.push(id); return axios.get(`/api/pets?$filter=${all.join(" and ")}`);',
    ],
    [
      "a message",
      'const errors = ["x"]; errors.push(id); log(`GET /api failed: ${errors.join(", ")}`); return axios.get("/api/pets");',
    ],
    [
      "GraphQL",
      'const fields = ["id"]; fields.push(id); axios.post("/graphql", { query: `{ pets { ${fields.join(" ")} } }` }); return axios.get("/api/pets");',
    ],
    ["class names", 'const c = `a/${f.a ? "x" : ""} ${f.b ? "stores" : ""}`; return axios.get("/api/pets");'],
    ["a constant that is joined", "return axios.get(joinUrl(BASE, LISTS.pets));"],
    ["a constant with a query", 'return axios.get(withQuery(LISTS.pets, { kind: "stores" }));'],
    ["a typed table", "return axios.get(LISTS[id]);"],
    ["a cache key", 'cache.delete(["stores", id].join("/")); return axios.get("/api/pets");'],
  ])("reads no other path and no failure from %s", (_, body) => {
    expect(
      refine(LIST + LISTS + load(body), ["GET /api/pets", PET, "GET /api/stores", "DELETE /api/stores"]),
    ).toEqual(["breaking", "safe", "safe", "safe"]);
  });

  it("leaves the proof of a body that is sent with a plain path", () => {
    const model = readTypescriptClient(`${LIST}
export interface NewPet { name: string }
export const createPet = (body: NewPet) => {
  const url = new URL("/api/pets", BASE);
  return fetch(url.toString(), { method: "POST", body: JSON.stringify(body) });
};
const urls = { pets: "/api/pets" };
export const getPet = (id: string) => axios.get(\`\${urls.pets}/\${id}\`);`);
    const creates = model.operations.filter(({ method, path }) => method === "post" && path === "/api/pets");
    expect(creates).toMatchObject([{ body: { typeName: "NewPet" } }]);
  });

  it.each([
    ["a constant of another file", get('PETS + "/" + id')],
    ["an array of such constants", get('[BASE, PETS].join("/")')],
    ["a part that nobody declares", get('BASE + "/" + PETS')],
  ])("fails the layer for %s", (_, code) => {
    expect(readTypescriptClient(LIST + code).unreadUrls).toEqual([{ text: "/", line: 3 }]);
  });

  it("reads a client of many functions in time", () => {
    // Looking through the whole file for every request takes longer than the test timeout.
    const methods = Array.from(
      { length: 6000 },
      (_, at) =>
        `  op${at}(id: string) { let url_ = this.baseUrl + "/api/r${at}/{id}"; url_ = url_.replace("{id}", encodeURIComponent("" + id)); return this.http.fetch(url_, { method: "GET" }); }\n`,
    );
    const { operations } = readTypescriptClient(`export class Client {\n${methods.join("")}}`);
    expect(operations).toHaveLength(6000);
  });
});
/* biome-ignore-end lint/suspicious/noTemplateCurlyInString: sources with template literals. */
