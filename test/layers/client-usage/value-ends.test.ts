import { describe, expect, it } from "vitest";
import { findSentLiterals } from "../../../src/layers/client-usage/find-sent-literals.js";
import {
  readIdentifiers,
  readTypescriptClient,
} from "../../../src/layers/client-usage/read-typescript-client.js";
import { isCalled } from "../../../src/layers/client-usage/refine.js";

/** Whether every call of `createPet` in the source is proven to send the property at `path`. */
const isProven = (text: string, path = ["name"]) =>
  findSentLiterals({
    functionName: "createPet",
    bodyIndex: 0,
    memberPath: path,
    clientTypes: new Map(),
    clientLiteralTypes: new Set(),
    clientPath: "app/client.ts",
    sources: [{ path: "app/save.ts", text }],
  }).ok;

const SCHEMA = `const order = z.object({
  name: z.string(),
  pet: z.object({ name: z.string().optional() }),
  pets: z.array(z.object({ name: z.string().optional() })),
});`;

describe("types and expressions that only start like one the reader knows", () => {
  it.each([
    ["the schema's type", "z.infer<typeof order>;", true],
    ["the schema's type without a semicolon", "z.infer<typeof order>", true],
    [
      "the schema's type with more members",
      "z.infer<typeof order> & { note?: string } & Omit<Pet, 'name'>;",
      true,
    ],
    ["a member of it", 'z.infer<typeof order>["pet"];', false],
    ["an item of a member of it", 'z.infer<typeof order>["pets"][number];', false],
    ["an array of it", "z.infer<typeof order>[];", false],
    ["a union with undefined", "z.infer<typeof order> | undefined;", false],
    ["a union on the next line", "z.infer<typeof order>\n  | null;", false],
    ["a union behind added members", "z.infer<typeof order> & { a: string } | { b: string };", false],
    ["a conditional type", "z.infer<typeof order> extends infer T ? Partial<T> : never;", false],
  ])("reads the members of a zod alias of %s: %s", (_, type, expected) => {
    const text = `${SCHEMA}\ntype Form = ${type}\nexport const save = (form: Form) => createPet({ name: form.name });`;
    expect(isProven(text)).toBe(expected);
  });

  it("takes no zod alias that may be undefined for a value that is always there", () => {
    const save = "export const save = (pet: Form) => createPet({ pet: pet });";
    const text = (type: string) => `${SCHEMA}\ntype Form = ${type};\n${save}`;
    expect(isProven(text("z.infer<typeof order>"), ["pet"])).toBe(true);
    expect(isProven(text("z.infer<typeof order> | undefined"), ["pet"])).toBe(false);
  });

  it.each([
    ["an object schema", "", true],
    ["one checked against a type", " satisfies z.ZodType<Pet>", true],
    ["one taken for another type", " as unknown as z.ZodType<Pet>", false],
    ["an alternative", " ?? other", false],
    ["a member of its shape", '.shape["pet"]', false],
  ])("reads the members of %s", (_, rest, expected) => {
    const text = `const schema = z.object({ name: z.string() })${rest};
type Form = z.infer<typeof schema>;
export const save = (form: Form) => createPet({ name: form.name });`;
    expect(isProven(text)).toBe(expected);
  });

  const OPTIONAL = "v.name";
  it.each([
    ["a ternary at the end of the function", OPTIONAL, 'return v.other ? "a" : "b"', false],
    ["a fallback at the end of the function", OPTIONAL, 'return v.other ?? "none"', false],
    ["a type that ends with a bracket", `${OPTIONAL} as Maybe<string>`, 'return v.other ? "a" : "b"', false],
    ["its own fallback", `${OPTIONAL} ?? "x"`, "return v.other", true],
    ["its own fallback on the next line", `${OPTIONAL}\n    ?? "x"`, "return v.other", true],
    ["its own ternary over lines", 'v.other\n    ? "a"\n    : "b"', "return v.other", true],
    ["an operator at the end of the line", 'v.other ??\n    "b"', "return v.other", true],
  ])("reads a variable without semicolons up to its end: %s", (_, value, last, expected) => {
    const text = `type V = { name?: string; other?: string }
export async function save(v: V) {
  const name = ${value}
  await createPet({ name })
  ${last}
}`;
    expect(isProven(text)).toBe(expected);
  });

  it.each([
    ["with semicolons", ";"],
    ["without semicolons", ""],
  ])("does not take a call in a ternary for a function with the code behind it %s", (_, end) => {
    const text = `type V = { name: string }${end}
export function useSave(v: V, ok: boolean) {
  const label = ok ? format(v) : v.name${end}
  const onSave = async () => {
    await createPet({ name: v.name })${end}
  }${end}
  return { label, onSave }${end}
}`;
    expect(isProven(text)).toBe(true);
    expect(isProven(text.replace("name: string", "name?: string"))).toBe(false);
  });

  it.each([";", ""])("does not take a method an interface declares for a call, ended by '%s'", (end) => {
    const api = `interface Api {\n  createPet(body: P): Promise<void>${end}\n  other: string${end}\n}\n`;
    expect(isProven(`${api}export const go = () => { createPet({ name: "x" }) }`)).toBe(true);
    expect(isProven(`${api}export const go = () => { createPet({}) }`)).toBe(false);
  });

  it("does not take the statement behind a non-null assertion for a part of the value", () => {
    const text = `export async function save(v: V) {
  const name = v.name!
  await createPet({ name })
  return v.other ? "a" : "b"
}`;
    expect(isProven(text)).toBe(false);
  });

  it.each([
    ["as const", " as const;", true],
    ["nothing", ";", true],
    ["another type", " as Record<string, string | null>;", false],
    ["a call", ".valueOf();", false],
  ])("reads the values of a literal object of a client with %s behind it", (_, rest, expected) => {
    expect(
      readTypescriptClient(`
const KIND = { cat: "cat", dog: "dog" }${rest}
export type Kind = typeof KIND[keyof typeof KIND];
export const listPets = () => axios.get("/api/pets");`).typeValues.has("Kind"),
    ).toBe(expected);
  });

  it("reads an optional method of an interface as no use of the function", () => {
    const save = 'export const save = () => createPet({ name: "a" });';
    const optional = "interface Api { list(): void; createPet?(body: Pet): Promise<void> }";
    expect(isProven(`${optional}\n${save}`)).toBe(true);
    expect(isProven(`${save}\nexport const run = ok ? createPet : undefined;`)).toBe(false);
    expect(isProven(`${save}\nexport const run = () => createPet?.({});`)).toBe(false);
  });

  it.each([
    ["an object that writes out its members", "{ a: 1 };", false],
    ["what a function makes of a list", "[client].map(wrap)[0];", true],
  ])("looks for client functions called by a key of %s", (_, value, expected) => {
    const files = {
      "src/keyed.ts": `const table = ${value}\nexport const run = (key: string) => table[key]();`,
      "src/page.ts": 'export const name = "listPets";',
    };
    const model = readTypescriptClient('export const listPets = () => axios.get("/api/pets");');
    const usage = {
      client: "web",
      api: "shop",
      ref: "1.0.0",
      commit: "c".repeat(40),
      clientPath: "src/client.ts",
      model,
      sourceIdentifiers: new Set(Object.values(files).flatMap((text) => [...readIdentifiers(text)])),
      sources: Object.entries(files).map(([path, text]) => ({ path, text })),
    };
    expect(isCalled(usage, model.operations[0] as (typeof model.operations)[number])).toBe(expected);
  });
});
