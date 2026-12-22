import { describe, expect, it } from "vitest";
import {
  readIdentifiers,
  readTypescriptClient,
} from "../../../src/layers/client-usage/read-typescript-client.js";
import { refineFindings } from "../../../src/layers/client-usage/refine.js";
import { createFinding } from "../../helpers/stub-layer.js";

const FUNCTIONS = `
export interface CreatePet { name?: string }
export const listPets = () => http<Pet[]>({ url: "/api/pets", method: "GET" });
export const listOwners = () => http<Owner[]>({ url: "/api/owners", method: "GET" });
export const createPet = (body: CreatePet) => http<void>({ url: "/api/pets", method: "POST", data: body });
`;
const CLASS = `
export class PetsClient {
  listPets() { return this.http.get("/api/pets"); }
  listOwners() { return this.http.get("/api/owners"); }
}`;
const OBJECT = `
export const petClient = {
  listPets() { return axios.get("/api/pets"); },
  listOwners() { return axios.get("/api/owners"); },
};`;

type Files = Record<string, string>;

function refine(client: string, files: Files, finding: { id: string; subject: string; message: string }) {
  const sourceIdentifiers = new Set(
    Object.entries(files).flatMap(([path, text]) => [...readIdentifiers(text, path)]),
  );
  const usage = {
    client: "web",
    api: "shop",
    ref: "1.0.0",
    commit: "c".repeat(40),
    clientPath: "src/api/client.ts",
    model: readTypescriptClient(client),
    sourceIdentifiers,
    sources: Object.entries(files).map(([path, text]) => ({ path, text })),
    packages: { installed: new Set(["react", "lucide-react", "lodash"]), local: new Map([["web", ""]]) },
  };
  const breaking = createFinding("breaking", { layer: "openapi", scope: "shop", ...finding });
  return refineFindings([breaking], [usage]).revisions[0]?.finding;
}

const removed = { id: "api-removed-without-deprecation", subject: "GET /api/pets", message: "removed" };
const isCalled = (client: string, files: Files) => refine(client, files, removed)?.class === "breaking";

const PAGE = 'import { useApi } from "../hooks/use-api";\nexport const Page = () => useApi("listPets").data;';
const page = (hook: string, text = PAGE) => ({ "src/hooks/use-api.ts": hook, "src/pages/page.tsx": text });

describe("a client function called by its name in a string of another file", () => {
  it.each<[string, string, string]>([
    [
      "a called member of the module",
      FUNCTIONS,
      'import * as api from "../api/client";\nexport const useApi = (name: keyof typeof api) => useQuery(() => api[name]());',
    ],
    [
      "a member called later",
      FUNCTIONS,
      'import * as api from "../api/client";\nexport const useApi = (name) => { const run = api[name]; return useQuery(() => run()); };',
    ],
    [
      "a member called with apply",
      FUNCTIONS,
      'import * as api from "../api/client";\nexport const useApi = (name, ...args) => (api as any)[name].apply(null, args);',
    ],
    [
      "an optional call",
      FUNCTIONS,
      'import * as api from "../api/client";\nexport const useApi = (name) => api[name]?.();',
    ],
    [
      "the module handed on whole",
      FUNCTIONS,
      'import * as api from "../api/client";\nexport const useApi = createHook(api);',
    ],
    [
      "a spread of the module",
      FUNCTIONS,
      'import * as api from "../api/client";\nexport default { actions: { ...api } };',
    ],
    [
      "the module through a barrel file nobody read",
      FUNCTIONS,
      'import * as api from "@/api";\nexport const useApi = (name) => { const run = api[name]; return run(); };',
    ],
    [
      "a member of a class client",
      CLASS,
      "const client = new PetsClient();\nexport const useApi = (name: keyof PetsClient) => client[name]();",
    ],
    [
      "a member of a class client called later",
      CLASS,
      "const client = new PetsClient();\nexport const useApi = (name) => { const run = client[name]; return run(); };",
    ],
    [
      "a member of a client that a call gives",
      CLASS,
      "export const useApi = (name) => { const client = useClient(); return client[name](); };",
    ],
    ["a member of a member", CLASS, "export class Api { call(name) { return this.client[name](); } }"],
    [
      "a member of an object client",
      OBJECT,
      'import { petClient } from "../api/client";\nexport const useApi = (name) => { const run = petClient[name]; return run(); };',
    ],
    [
      "an object client handed on whole",
      OBJECT,
      'import { petClient } from "../api/client";\npetClient.listOwners();\nexport const useApi = createHook(petClient);',
    ],
  ])("counts as called through %s", (_, client, hook) => {
    expect(isCalled(client, page(hook))).toBe(true);
  });

  it("counts through a namespace that a barrel file passes on", () => {
    const files = {
      ...page(
        'import { api } from "../api";\nexport const useApi = (name) => { const run = api[name]; return run(); };',
      ),
      "src/api/index.ts": 'export * as api from "./client";',
    };
    expect(isCalled(FUNCTIONS, files)).toBe(true);
  });

  it("keeps the class of a body sent by the name of the function", () => {
    const required = {
      id: "request-property-became-required",
      subject: "POST /api/pets",
      message: "the request property `name` became required",
    };
    const hook =
      'import * as api from "../api/client";\nexport const useApi = (name, body) => api[name](body);';
    const literal = { "src/seed.ts": 'import { createPet } from "./api/client";\ncreatePet({ name: "a" });' };
    expect(refine(FUNCTIONS, { ...literal, ...page(hook, 'useApi("listPets");') }, required)?.class).toBe(
      "safe",
    );
    const refined = refine(FUNCTIONS, { ...literal, ...page(hook, 'useApi("createPet", {});') }, required);
    expect(refined?.class).toBe("breaking");
    expect(refined?.message).toContain("createPet is used without a call at src/pages/page.tsx:1");
  });
});

describe("a wrapper called by its name in a string", () => {
  it.each([
    ["the module read by a key", "services[name](body)", "breaking"],
    ["the module read by names only", "services.other(body)", "safe"],
  ])("proves no body past %s", (_, call, expected) => {
    const files = {
      "src/services.ts":
        'import { createPet, type CreatePet } from "./api/client";\nexport const save = (body: CreatePet) => createPet(body);',
      "src/seed.ts": 'import { save } from "./services";\nsave({ name: "a" });',
      "src/run.ts": `import * as services from "./services";\nexport const run = (name, body) => ${call};`,
      "src/page.ts": 'run("save", {});',
    };
    const required = { subject: "POST /api/pets", message: "the request property `name` became required" };
    const id = "request-property-became-required";
    expect(refine(FUNCTIONS, files, { id, ...required })?.class).toBe(expected);
  });
});

describe("a string with the name of a client function that calls nothing", () => {
  it.each<[string, string]>([
    ["no member read by a key", "export const useApi = (name) => track(name);"],
    ["a label read by a key", "const labels = load();\nexport const useApi = (name) => labels[name];"],
    [
      "a handler of an object in the file",
      "const run = { a: () => 1 };\nexport const useApi = (name) => run[name]();",
    ],
    ["a handler of an array in the file", "const run = [first];\nexport const useApi = (at) => run[at]();"],
    ["a method of the platform", "export const useApi = (name) => console[name]('x');"],
    [
      "a member of an installed package",
      'import * as Icons from "lucide-react";\nimport _ from "lodash";\nexport const useApi = (name) => _[name](Icons[name]);',
    ],
    [
      "a handler of an object of another file",
      'import { handlers } from "../handlers";\nexport const useApi = (name) => handlers[name]();',
    ],
    ["a type read by a key", "export type Reads<K extends keyof typeof api> = Parameters<(typeof api)[K]>;"],
    [
      "the module read by names only",
      'import * as api from "../api/client";\nexport const useApi = () => api.listOwners();',
    ],
    [
      "the types of the client",
      'import type { CreatePet } from "../api/client";\nexport const useApi = (pet: CreatePet, key) => pet[key];',
    ],
    [
      "a class client given to a provider",
      "const client = new PetsClient();\nexport const useApi = () => provide(client);",
    ],
  ])("does not count as a call beside %s", (_, hook) => {
    const files = { ...page(hook), "src/handlers.ts": "export const handlers = { a: () => 1 };" };
    expect(isCalled(FUNCTIONS, files)).toBe(false);
  });
});

describe("a function named in an attribute of a template", () => {
  it.each([
    ['<button @click="listPets" />', "app.vue", true],
    ['<Table :load="listPets" />', "app.vue", true],
    ['<Table v-on:open.once="listPets" />', "app.vue", true],
    ["<Table @open='listPets' />", "app.vue", true],
    ['<app-table [load]="api.listPets" />', "app.component.html", true],
    ['<app-table (open)="listPets" />', "app.component.html", true],
    ['<p *ngIf="api.listPets | async" />', "app.component.html", true],
    ['<button onclick="listPets" />', "index.html", true],
    ['<Table name="listPets" type="listPets" />', "app.vue", false],
    ['const a = <Table name="listPets" />;', "app.tsx", false],
  ])("%s in %s", (template, file, expected) => {
    expect(isCalled(FUNCTIONS, { [`src/${file}`]: template })).toBe(expected);
  });

  const required = {
    id: "request-property-became-required",
    subject: "POST /api/pets",
    message: "the request property `name` became required",
  };
  const component = (script: string, template: string) => ({
    "src/pets.vue": `<script setup lang="ts">
import { createPet, type CreatePet } from "./api/client";
${script}
</script>
<template>${template}</template>`,
  });
  const SAVE = 'const save = (body: CreatePet) => createPet(body);\nconst add = () => save({ name: "a" });';
  const MUTATION =
    'const useSave = () => useMutation({ mutationFn: (body: CreatePet) => createPet(body) });\nconst save = useSave();\nconst add = () => save.mutate({ name: "a" });';

  it.each([
    ["the function handed on", SAVE, '<PetForm @submit="save" />', "breaking"],
    [
      "the client function handed on",
      'createPet({ name: "a" });',
      '<PetForm @submit="createPet" />',
      "breaking",
    ],
    ["another function of the script", SAVE, '<PetForm @submit="add" kind="save" />', "safe"],
    ["the mutate function handed on", MUTATION, '<PetForm @submit="save.mutate" />', "breaking"],
    ["the mutation handed on", MUTATION, '<PetForm :mutation="save" />', "breaking"],
    ["the state of the mutation", MUTATION, '<PetForm :busy="save.isPending" @submit="add" />', "safe"],
  ])("reads %s", (_, script, template, expected) => {
    expect(refine(FUNCTIONS, component(script, template), required)?.class).toBe(expected);
  });
});
