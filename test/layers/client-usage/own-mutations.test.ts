import { describe, expect, it } from "vitest";
import { findSentLiterals } from "../../../src/layers/client-usage/find-sent-literals.js";

/** Whether the body of `createPet` is proven to hold `name`, with a page that sends it through the hook. */
function isProven(hook: string, page = PAGE): boolean {
  return findSentLiterals({
    functionName: "createPet",
    bodyIndex: 0,
    memberPath: ["name"],
    clientTypes: new Map(),
    clientLiteralTypes: new Set<string>(),
    clientPath: "app/client.ts",
    sources: [
      { path: "app/hook.ts", text: `export function useSavePet() {\n${hook}\n}` },
      { path: "app/page.tsx", text: page },
    ],
  }).ok;
}

const PAGE = 'const save = useSavePet();\nconst add = () => save.mutate({ name: "Rex" });';
const PAGE_PATTERN = 'const { mutate } = useSavePet();\nconst add = () => mutate({ name: "Rex" });';
const CREATE = "useMutation({ mutationFn: (body: CreatePet) => createPet(body) })";

describe("a hook that sends bodies through its own mutation", () => {
  it.each([
    [
      "a function it returns",
      `const m = ${CREATE};\nconst draft = () => m.mutate({ status: "draft" });\nreturn { ...m, draft };`,
    ],
    [
      "an effect",
      `const m = ${CREATE};\nuseEffect(() => { m.mutateAsync({ status: "draft" }); }, []);\nreturn m;`,
    ],
    [
      "an optional chain",
      `const m = ${CREATE};\nconst draft = () => m?.mutate({});\nreturn { ...m, draft };`,
    ],
    [
      "a destructured function",
      `const { mutate, isPending } = ${CREATE};\nconst draft = () => mutate({});\nreturn { mutate, isPending, draft };`,
    ],
    [
      "a renamed function",
      `const { mutate: save } = ${CREATE};\nconst draft = () => save({});\nreturn { mutate: save, draft };`,
    ],
    [
      "the rest of a pattern",
      `const { isPending, ...m } = ${CREATE};\nconst draft = () => m.mutate({});\nreturn { ...m, draft };`,
    ],
    [
      "options in a variable",
      `const options = { mutationFn: (body: CreatePet) => createPet(body) };\nconst m = useMutation(options);\nm.mutate({});\nreturn m;`,
    ],
    [
      "options spread into others",
      `const base = { mutationFn: (body: CreatePet) => createPet(body) };\nconst m = useMutation({ ...base, retry: 1 });\nm.mutate({});\nreturn m;`,
    ],
    [
      "its own callback",
      `const m = ${CREATE.replace(" })", ", onError: () => m.mutate({}) })")};\nreturn m;`,
    ],
  ])("reads the body sent by %s", (_, hook) => {
    expect(isProven(hook)).toBe(false);
    expect(isProven(hook.replaceAll(/\{ status: "draft" \}|(?<=\()\{\}/g, '{ name: "draft" }'))).toBe(true);
  });

  it.each([
    ["passed on", `const m = ${CREATE};\nuseAutosave(m);\nreturn m;`],
    ["given to another variable", `const m = ${CREATE};\nconst other = m;\nreturn m;`],
    ["kept in a reference", `const m = ${CREATE};\nref.current = m;\nreturn m;`],
    ["whose function is passed on", `const m = ${CREATE};\nuseAutosave(m.mutate);\nreturn m;`],
    [
      "whose function is returned under another name",
      `const m = ${CREATE};\nreturn { mutate: m.mutate, save: m.mutateAsync };`,
    ],
    [
      "whose destructured function is passed on",
      `const { mutate } = ${CREATE};\nuseAutosave(mutate);\nreturn { mutate };`,
    ],
    ["wrapped by a call", `return withToast(${CREATE});`],
    ["assigned to a variable of another scope", `shared = ${CREATE};\nreturn shared;`],
    ["read by a key", `const m = ${CREATE};\nm[action]({});\nreturn m;`],
    ["made inside a callback", `const make = () => ${CREATE};\nreturn make();`],
    [
      "whose options are used twice",
      `const options = { mutationFn: (body: CreatePet) => createPet(body) };\nrun(options);\nreturn useMutation(options);`,
    ],
  ])("proves nothing for a mutation %s", (_, hook) => {
    expect(isProven(hook)).toBe(false);
    expect(isProven(hook, PAGE_PATTERN)).toBe(false);
  });

  it.each([
    ["returned", `return ${CREATE};`],
    ["returned with a type", `return ${CREATE} as SavePet;`],
    ["returned from a variable", `const m = ${CREATE};\nif (m.isError) report(m.error);\nreturn m;`],
    ["spread into the result", `const m = ${CREATE};\nreturn { ...m, isBusy: m.isPending };`],
    [
      "returned by its functions",
      `const m = ${CREATE};\nreturn { mutate: m.mutate, mutateAsync: m.mutateAsync, error: m.error };`,
    ],
    ["returned from a pattern", `const { mutate, ...rest } = ${CREATE};\nreturn { mutate, ...rest };`],
    [
      "returned through useMemo",
      `const m = ${CREATE};\nreturn useMemo(() => ({ ...m, isBusy: m.isPending }), [m]);`,
    ],
    [
      "returned through a variable",
      `const m = ${CREATE};\nconst result = { ...m, isBusy: m.isPending };\nreturn result;`,
    ],
    [
      "named among the dependencies of an effect",
      `const m = ${CREATE};\nuseEffect(() => { log(m.status); }, [m.status, m]);\nreturn m;`,
    ],
    [
      "of a wrapper hook with options in a variable",
      `const options = { mutationFn: (body: CreatePet) => createPet(body) };\nreturn useAppMutation<Pet, CreatePet>(options);`,
    ],
  ])("still proves the bodies of a mutation %s", (_, hook) => {
    expect(isProven(hook)).toBe(true);
    expect(isProven(hook, PAGE_PATTERN)).toBe(true);
  });
});
