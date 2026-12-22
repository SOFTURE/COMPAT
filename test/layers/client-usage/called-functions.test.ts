import { describe, expect, it } from "vitest";
import {
  readIdentifiers,
  readMemberUses,
  readTypescriptClient,
} from "../../../src/layers/client-usage/read-typescript-client.js";
import { refineFindings } from "../../../src/layers/client-usage/refine.js";
import { createFinding } from "../../helpers/stub-layer.js";

/** The class a removed `POST /api/pets` keeps for a client and the code that uses it. */
function refine(client: string, sources: string): string | undefined {
  const finding = createFinding("breaking", {
    layer: "openapi",
    scope: "shop",
    id: "api-removed-without-deprecation",
    subject: "POST /api/pets",
  });
  const usage = {
    client: "web",
    api: "shop",
    ref: "1.0.0",
    commit: "c".repeat(40),
    clientPath: "src/api.ts",
    model: readTypescriptClient(client),
    sourceIdentifiers: readIdentifiers(sources),
    memberUses: readMemberUses(sources),
    sources: [{ path: "src/app.ts", text: sources }],
  };
  return refineFindings([finding], [usage]).revisions[0]?.finding.class;
}

const POST = 'axios.post("/api/pets", pet)';
const GET = 'axios.get("/api/pets")';

describe("functions whose callers do not write the name", () => {
  it.each([
    [
      "a method among the options of a hook",
      `export function useAddPet() {
  return useMutation({ async mutationFn(pet: Pet) { return (await ${POST}).data; } });
}`,
      "const add = useAddPet();\nadd.mutate(pet);",
    ],
    [
      "options in a variable of a hook",
      `export function useAddPet() {
  const options = { mutationFn: (pet: Pet) => ${POST} };
  return useMutation(options);
}`,
      "useAddPet().mutate(pet);",
    ],
    [
      "a method among the options of an endpoint",
      `export const api = createApi({ endpoints: (build) => ({
  addPet: build.mutation({ query(pet) { return { url: "/api/pets", method: "POST", body: pet }; } }),
}) });
export const { useAddPetMutation } = api;`,
      "const [add] = useAddPetMutation();",
    ],
    [
      "a function that takes the base query",
      `export const api = createApi({ endpoints: (build) => ({
  addPet: build.mutation({ async queryFn(pet, _api, _extra, send) { return send({ url: "/api/pets", method: "POST", body: pet }); } }),
}) });
export const { useAddPetMutation } = api;`,
      "const [add] = useAddPetMutation();",
    ],
    [
      "options that a function returns",
      `export const addPetOptions = () => ({ mutationKey: ["pets"], mutationFn: (pet: Pet) => ${POST} });`,
      "useMutation(addPetOptions());",
    ],
    [
      "options that an option returns",
      `export const addPetOptions = () => ({ select: () => ({ mutationFn: (pet: Pet) => ${POST} }) });`,
      "useMutation(addPetOptions());",
    ],
    [
      "options in an object of the client",
      `export const petQueries = { add: { mutationFn: (pet: Pet) => ${POST} }, list: () => ${GET} };`,
      "useMutation(petQueries.add); petQueries.list();",
    ],
    [
      "options next to another function the sources happen to name",
      `export const addPet = { mutationFn: (pet: Pet) => ${POST}, onSuccess: () => ${GET} };`,
      "useMutation(addPet); useQuery({ onSuccess: () => undefined });",
    ],
    [
      "a named function expression in a variable",
      `export const addPet = function send(pet: Pet) { return ${POST}; };`,
      "addPet(pet);",
    ],
    [
      "a named callback",
      `export const addPet = debounce(async function send(pet: Pet) { return ${POST}; }, 50);`,
      "addPet(pet);",
    ],
    ["a variable with a type", `export const addPet: Handler = (pet) => ${POST};`, "addPet(pet);"],
    [
      "a variable with a generic type",
      `export const addPet: Handler<Pet[], void> = async (pet) => ${POST};`,
      "addPet(pet);",
    ],
    [
      "a class field with a type",
      `export class Api { addPet: Handler = (pet) => ${POST}; }`,
      "api.addPet(pet);",
    ],
    [
      "a function given to a member",
      `export function init(api) { api.addPet = function send(pet) { return ${POST}; }; }`,
      "init(api);\napi.addPet(pet);",
    ],
    [
      "a default export",
      `export default function addPet(pet: Pet) { return ${POST}; }`,
      'import save from "./api";\nsave(pet);',
    ],
    [
      "an asynchronous default export",
      `export default async function addPet(pet) { return ${POST}; }`,
      "save(pet);",
    ],
    [
      "an object under another name",
      `const api = { addPet(pet: Pet) { return ${POST}; } };\nexport { api as pets };`,
      "run(pets);",
    ],
    [
      "an object exported as the default",
      `export default { mutationFn: (pet) => ${POST} };`,
      "useMutation(options);",
    ],
    [
      "a variable of the function before it",
      `export const cached = () => pets as Promise<Pet[]>\nexport const PETS = "/api/pets"`,
      "axios.post(PETS, pet);",
    ],
    ["a constructor", `export class AddPet { constructor(pet: Pet) { ${POST}; } }`, "new AddPet(pet);"],
  ])("counts a request as called when it stands in %s", (_, client, sources) => {
    expect(refine(client, sources)).toBe("breaking");
  });
});

describe("functions whose name every caller writes", () => {
  const LIST = `listPets() { return ${GET}; }`;
  it.each([
    ["a function", `export async function addPet(pet: Pet) { return ${POST}; }\nexport function ${LIST}`],
    [
      "a function without semicolons around it",
      `const base = "x"\nfunction addPet(pet: Pet) { return ${POST} }\nexport function ${LIST}`,
    ],
    [
      "a variable",
      `export const addPet = async <T = Pet>(pet: Pet): Promise<T> => ${POST};\nexport const listPets = () => ${GET};`,
    ],
    [
      "a variable with a type",
      `export const addPet: (pet: Pet) => Promise<void> = (pet) => ${POST};\nexport function ${LIST}`,
    ],
    [
      "an anonymous function in a variable",
      `export const addPet = function (pet: Pet) { return ${POST}; };\nexport function ${LIST}`,
    ],
    [
      "a class",
      `export class Api extends Base<Options> { public async addPet(pet: Pet): Promise<void> { return ${POST}; }\n  ${LIST} }`,
    ],
    [
      "a class with fields",
      `class Api { addPet = async (pet: Pet) => ${POST};\n  listPets = () => ${GET}; }`,
    ],
    ["an object", `export const client = { addPet(pet: Pet) { return ${POST}; }, ${LIST} };`],
    [
      "an object with arrows and a type",
      `export const client: Client = { addPet: async (pet: Pet) => ${POST}, listPets: () => ${GET} };`,
    ],
    [
      "nested objects",
      `export const client = { pets: { addPet: (pet: Pet) => ${POST}, listPets: () => ${GET} } };`,
    ],
    [
      "an object of a class",
      `export class Api { client = { addPet: (pet: Pet) => ${POST}, listPets: () => ${GET} }; }`,
    ],
    [
      "an object that a function returns",
      `export const createClient = (http: Http) => ({ addPet: (pet: Pet) => ${POST}, ${LIST} });`,
    ],
    [
      "a function that returns an object",
      `export function createClient() { return { addPet: (pet: Pet) => ${POST}, ${LIST} }; }`,
    ],
  ])("does not count a request in %s as called when the sources name another one", (_, client) => {
    expect(refine(client, "const client = createClient();\nclient.listPets();")).toBe("safe");
    expect(refine(client, "client.listPets();\nclient.addPet(pet);")).toBe("breaking");
  });

  it.each([
    [
      "a call",
      "export const addPet = (pet: Pet) => api.post<unknown, Pet>(`/api/pets`, pet);\nexport const listPets = () => api.get<any, Array<Pet>>(`/api/pets`);",
    ],
    [
      "a request of a class, in an object",
      `export class Api extends HttpClient { pets = {
  addPet: (pet: Pet, params: RequestParams = {}) => this.request<Record<string, Pet>, Problem | { code: number }>({ path: \`/api/pets\`, method: "POST", body: pet, ...params }),
  listPets: (params: RequestParams = {}) => this.request<Pet[], any>({ path: \`/api/pets\`, method: "GET", ...params }),
}; }`,
    ],
  ])("reads an arrow function to its end past the type arguments of %s", (_, client) => {
    expect(refine(client, "api.pets.listPets();")).toBe("safe");
    expect(refine(client, "api.pets.addPet(pet);")).toBe("breaking");
    expect(readTypescriptClient(client).operations[0]).toMatchObject({
      functionName: "addPet",
      body: { typeName: "Pet", index: 0 },
    });
  });

  it("ends an arrow function at the comma behind a comparison", () => {
    const client = `export const limits = [(a: number) => a < max, "/api/pets"];`;
    expect(readTypescriptClient(client).operations[0]?.functionName).toBeUndefined();
  });

  it("does not count the requests of an object the sources never reach", () => {
    const client = `export class Api { pets = { addPet: (pet: Pet) => ${POST} }; owners = { list: () => axios.get("/api/owners") }; }`;
    expect(refine(client, "const api = new Api();\napi.owners.list();")).toBe("safe");
    expect(refine(client, "const api = new Api();\nrun(api.pets);")).toBe("breaking");
  });

  it("counts an object that other code of the client hands on", () => {
    const object = `const pets = { save: (pet: Pet) => ${POST} };`;
    expect(refine(`${object}\nexport const usePets = () => useStore(pets);`, "usePets();")).toBe("breaking");
    expect(refine(`${object}\nexport { pets };`, "usePets();")).toBe("safe");
  });
});

describe("every place of a request in every kind of function", () => {
  /** The bodies of a function that end in the request, each a block. */
  const PLACES: Record<string, (request: string) => string> = {
    "in a statement": (request) => `{ return ${request}; }`,
    "without semicolons": (request) => `{\n  return ${request}\n}`,
    "in a try": (request) => `{ try { return await ${request}; } catch (error) { throw wrap(error); } }`,
    "in a case": (request) =>
      `{ switch (kind) { case read(kind): { return ${request}; } default: return old; } }`,
    "in a callback": (request) => `{ return getToken().then((token) => ${request}); }`,
    "in a named callback": (request) => `{ return retry(async function run() { return ${request}; }); }`,
    "in a promise": (request) => `{ return new Promise((resolve) => { ${request}.then(resolve); }); }`,
    "in a helper": (request) => `{ const send = () => ${request}; return send(); }`,
    "in an option": (request) => `{ return useMutation({ mutationFn: () => ${request} }); }`,
    "in a method of the options": (request) =>
      `{ return useMutation({ retry(n) { return n < 3; }, async mutationFn() { return ${request}; } }); }`,
    "in options of a variable": (request) =>
      `{ const o = { run() { return ${request}; } }; return start(o); }`,
    "in options it returns": (request) => `{ return { key: ["pets"], mutationFn: () => ${request} }; }`,
    "in a list it returns": (request) => `{ return [{ run: () => ${request} }]; }`,
  };
  const REQUESTS = [
    'axios.post("/api/pets", pet)',
    "api.post<unknown, Pet>(`/api/pets`, pet)",
    'fetch(`${base}/api/pets`, { method: "POST", body: JSON.stringify(pet) })',
    'request<Pet, any>({ path: "/api/pets", method: "POST", body: pet, ...options })',
  ];
  it.each<[string, (body: string) => string, string]>([
    [
      "a function",
      (body) => `export async function addPet(pet: Pet): Promise<{ id: string }> ${body}`,
      "addPet(pet)",
    ],
    [
      "an arrow",
      (body) => `export const addPet = async <T,>(pet: Pet): Promise<T> => ${body}`,
      "addPet(pet)",
    ],
    [
      "a typed variable",
      (body) => `export const addPet: Handler<Pet, void> = (pet) => ${body}`,
      "addPet(pet)",
    ],
    [
      "a function expression",
      (body) => `export const addPet = async function run(pet: Pet) ${body}`,
      "addPet(pet)",
    ],
    [
      "a wrapped function",
      (body) => `export const addPet = memo(function run(pet: Pet) ${body});`,
      "addPet(pet)",
    ],
    [
      "a renamed function",
      (body) => `const add = (pet: Pet) => ${body};\nexport { add as addPet };`,
      "addPet(pet)",
    ],
    ["a default export", (body) => `export default function add(pet: Pet) ${body}`, "addPet(pet)"],
    [
      "a decorated method",
      (body) =>
        `@Injectable({ root: true })\nclass Api extends Base<{ a: string }> { @Log("x") addPet(pet: Pet) ${body} }`,
      "api.addPet(pet)",
    ],
    [
      "a private method",
      (body) => `class Api { #add(pet: Pet) ${body}\n  addPet(pet) { return this.#add(pet); } }`,
      "api.addPet(pet)",
    ],
    [
      "a class field",
      (body) => `class Api { readonly addPet: Handler = async (pet) => ${body}; }`,
      "api.addPet(pet)",
    ],
    [
      "an object",
      (body) => `export const api = { async addPet(pet: Pet) ${body}, "x-y": 1 } as const;`,
      "api.addPet(pet)",
    ],
    ["a quoted key", (body) => `export const api = { "addPet": (pet: Pet) => ${body} };`, "api.addPet(pet)"],
    [
      "a factory",
      (body) => `export const createApi = () => ({ addPet: (pet: Pet) => ${body} });`,
      "createApi().addPet(pet)",
    ],
    [
      "a store",
      (body) => `export const useApi = defineStore("x", { actions: { addPet(pet: Pet) ${body} } });`,
      "useApi().addPet(pet)",
    ],
    [
      "an option factory",
      (body) => `export const addPet = () => ({ mutationFn: (pet: Pet) => ${body} });`,
      "useMutation(addPet())",
    ],
    [
      "an option object",
      (body) => `export const pets = { add: { mutationFn: (pet: Pet) => ${body} } };`,
      "useMutation(pets.add)",
    ],
  ])("counts the request of %s that the sources call", (_, declare, use) => {
    const missed = Object.entries(PLACES).flatMap(([place, write]) =>
      REQUESTS.filter((request) => refine(declare(write(request)), `${use};`) !== "breaking").map(
        (request) => `${place}: ${request}`,
      ),
    );
    expect(missed).toEqual([]);
  });
});
