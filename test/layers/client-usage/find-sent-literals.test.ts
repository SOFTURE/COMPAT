import { describe, expect, it } from "vitest";
import { findSentLiterals, type SourceFile } from "../../../src/layers/client-usage/find-sent-literals.js";
import { err, ok } from "../../../src/result.js";

const QUERY = {
  functionName: "postMedication",
  bodyIndex: 0,
  memberPath: ["daysOfWeek"],
  clientTypes: new Map(),
  clientLiteralTypes: new Set<string>(),
  clientPath: "app/client.ts",
};

const find = (...sources: SourceFile[]) => findSentLiterals({ ...QUERY, sources });

const source = (text: string, path = "app/medications.ts"): SourceFile => ({ path, text });

describe("findSentLiterals", () => {
  it("accepts a literal argument whose property is an array literal", () => {
    expect(find(source(`client.postMedication({ name: "a", daysOfWeek: [] }, petId);`))).toEqual(
      ok([{ path: "app/medications.ts", line: 1 }]),
    );
  });

  it("accepts a conditional whose branches are a typed parameter and a literal", () => {
    const text = `
function save(petId: string, weekdays: boolean, days: DayOfWeek[]) {
  return client.postMedication(
    { daysOfWeek: weekdays ? days : [] },
    petId,
  );
}`;
    expect(find(source(text))).toEqual(ok([{ path: "app/medications.ts", line: 4 }]));
  });

  it("accepts a local const initialised with a literal", () => {
    const text = `
async function save(petId: string) {
  const request = { daysOfWeek: [1, 2] as DayOfWeek[] };
  await client.postMedication(request, petId);
}`;
    expect(find(source(text))).toEqual(ok([{ path: "app/medications.ts", line: 3 }]));
  });

  it("follows a body forwarded through a named function", () => {
    const text = `
const send = (request: AddMedication, petId: string) => client.postMedication(request, petId);
send({ daysOfWeek: [] }, "1");
send({ daysOfWeek: ["monday"] }, "2");`;
    expect(find(source(text))).toEqual(
      ok([
        { path: "app/medications.ts", line: 3 },
        { path: "app/medications.ts", line: 4 },
      ]),
    );
  });

  it("follows a destructured mutationFn parameter to the hook's mutateAsync calls in another file", () => {
    const hook = source(
      `
export const useUpsertMedication = () =>
  useMutation({
    mutationFn: async ({ petId, request }: UpsertParams) => {
      await client.postMedication(request, petId);
    },
  });`,
      "hooks/useMedications.ts",
    );
    const screen = source(`
import { useUpsertMedication } from "../hooks/useMedications";
export function Screen({ petId }: Props) {
  const upsert = useUpsertMedication();
  const submit = (days: DayOfWeek[]) => upsert.mutateAsync({ petId, request: { daysOfWeek: days } });
}`);
    expect(find(hook, screen)).toEqual(ok([{ path: "app/medications.ts", line: 5 }]));
  });

  it("follows a destructured mutate function", () => {
    const hook = source(`
export function useUpsertMedication() {
  return useMutation({ mutationFn: (request: AddMedication) => client.postMedication(request) });
}
function Screen() {
  const { mutate: save } = useUpsertMedication();
  save({ daysOfWeek: [] });
}`);
    expect(find(hook)).toEqual(ok([{ path: "app/medications.ts", line: 7 }]));
  });

  const stop = (reason: string, line?: number) =>
    err(
      line === undefined
        ? { reason }
        : { reason: `${reason} at app/medications.ts:${line}`, site: { path: "app/medications.ts", line } },
    );

  it.each([
    [
      "a nullish fallback to undefined",
      `client.postMedication({ daysOfWeek: maybe ?? undefined });`,
      stop("cannot prove maybe ?? undefined non-null", 1),
    ],
    [
      "a spread",
      `client.postMedication({ ...defaults, daysOfWeek: [] });`,
      stop("cannot prove daysOfWeek is set", 1),
    ],
    [
      "a missing property",
      `client.postMedication({ name: "a" });`,
      stop("cannot prove daysOfWeek is set", 1),
    ],
    [
      "an optional parameter",
      `function f(days?: DayOfWeek[]) { client.postMedication({ daysOfWeek: days }); }`,
      stop("cannot prove days non-null", 1),
    ],
    [
      "a nullable parameter",
      `function f(days: DayOfWeek[] | null) { client.postMedication({ daysOfWeek: days }); }`,
      stop("cannot prove days non-null", 1),
    ],
    [
      "an untyped value",
      `client.postMedication({ daysOfWeek: form.values.days });`,
      stop("cannot prove form.values.days non-null", 1),
    ],
    [
      "an argument it cannot follow",
      `client.postMedication(buildRequest());`,
      stop("cannot follow the body argument", 1),
    ],
    [
      "a let variable",
      `let request = { daysOfWeek: [] }; client.postMedication(request);`,
      stop("cannot follow the body argument", 1),
    ],
    [
      "the function passed uncalled",
      `client.postMedication({ daysOfWeek: [] }); run(client.postMedication);`,
      stop("postMedication is used without a call", 1),
    ],
    ["no call at all", `const unused = 1;`, stop("no call of postMedication in sources")],
  ])("stops on %s and says where", (_, text, expected) => {
    expect(find(source(text))).toEqual(expected);
  });

  it("stops when one of several call sites cannot be proven", () => {
    const text = `
client.postMedication({ daysOfWeek: [] });
client.postMedication({ daysOfWeek: undefined });`;
    expect(find(source(text))).toEqual(stop("cannot prove undefined non-null", 3));
  });

  it("does not take an argument behind a spread for the body", () => {
    const find = (text: string) => findSentLiterals({ ...QUERY, bodyIndex: 1, sources: [source(text)] });
    expect(find("client.postMedication(...ids, { daysOfWeek: [] }, {});")).toEqual(
      stop("cannot follow the body argument", 1),
    );
    expect(find("client.postMedication(id, { daysOfWeek: [] }, ...rest);")).toMatchObject({ ok: true });
  });

  it("stops on a body forwarded twice and names the function", () => {
    const text = `
const send = (request: AddMedication) => client.postMedication(request);
const relay = (request: AddMedication) => send(request);
relay({ daysOfWeek: [] });`;
    expect(find(source(text))).toEqual(
      err({
        reason: "cannot follow request past relay (app/medications.ts:3)",
        site: { path: "app/medications.ts", line: 3 },
      }),
    );
  });

  describe("a generated client inside the sources (issue #82)", () => {
    const generated = source(
      `
export class MedicationsClient {
  constructor(private readonly axios: AxiosInstance) {}

  postMedication(addMedicationRequest: AddMedicationRequest, petId: PetId, $config?: AxiosRequestConfig): AxiosPromise<MedicationScheduleId> {
    return this.axios.request({ url: \`/api/pets/\${petId}/medications\`, method: "POST", data: addMedicationRequest, ...$config });
  }

  public async putMedication(body: UpdateMedicationRequest): Promise<void> {
    await this.axios.put("/api/medications", body);
  }
}`,
      "services/api/acme.client.ts",
    );

    it("does not read a method declared with a return type as a call", () => {
      const screen = source(`client.postMedication({ name: "a", daysOfWeek: [] }, petId);`);
      expect(find(generated, screen)).toEqual(ok([{ path: "app/medications.ts", line: 1 }]));
    });

    it("still stops on a real call whose argument it cannot follow", () => {
      const screen = source(`client.postMedication(buildRequest(), petId);`);
      expect(find(generated, screen)).toEqual(stop("cannot follow the body argument", 1));
    });

    it("keeps a call in a conditional branch followed by a colon", () => {
      const screen = source(`const run = flag ? client.postMedication(request) : undefined;`);
      expect(find(screen)).toEqual(stop("cannot follow the body argument", 1));
    });
  });

  it("reads member chains through declared types", () => {
    const text = `
interface Form { days: DayOfWeek[]; note?: string }
function save(form: Form) {
  client.postMedication({ daysOfWeek: form.days });
}`;
    expect(find(source(text))).toEqual(ok([{ path: "app/medications.ts", line: 4 }]));
    const optional = text.replace("form.days", "form.note");
    expect(find(source(optional))).toEqual(stop("cannot prove form.note non-null", 4));
  });

  describe("members typed by a zod schema (issue #83)", () => {
    const schema = (days: string, side = "output") =>
      source(
        `
import { z } from "zod";
export const medicationSchema = z.object({
  name: z.string().min(1),
  days: ${days},
}).superRefine((value, ctx) => {});
export type MedicationFormData = z.${side}<typeof medicationSchema>;`,
        "schemas/medication.schema.ts",
      );
    const screen = source(`import type { MedicationFormData } from "../schemas/medication.schema";
const onSubmit = async (data: MedicationFormData) => {
  await client.postMedication({ daysOfWeek: data.frequencyMode === "weekdays" ? data.days : [] });
};`);

    it.each([
      ["z.output and a default", "z.array(z.string()).default([])", "output"],
      ["z.infer and a required member", "z.array(z.nativeEnum(DayOfWeek))", "infer"],
      ["an optional member with a default", "z.array(z.string()).optional().default([])", "output"],
      ["z.output and a prefault", "z.array(z.string()).prefault([])", "output"],
    ])("proves a member read through %s", (_, days, side) => {
      expect(find(schema(days, side), screen)).toEqual(ok([{ path: "app/medications.ts", line: 3 }]));
    });

    it.each([
      ["z.input, where a default leaves the member optional", "z.array(z.string()).default([])", "input"],
      ["an optional member", "z.array(z.string()).optional()", "output"],
      ["a member that may be left out", "z.array(z.string()).exactOptional()", "output"],
      ["z.input, where a prefault leaves the member optional", "z.array(z.string()).prefault([])", "input"],
      ["a function applied to the member", "z.array(z.string()).apply((days) => days.optional())", "output"],
      ["a nullable member", "z.array(z.string()).nullable().default([])", "output"],
      ["a transformed member", 'z.string().transform((value) => value.split(","))', "output"],
      ["a union", "z.union([z.array(z.string()), z.null()])", "output"],
    ])("stops on %s", (_, days, side) => {
      expect(find(schema(days, side), screen)).toEqual(
        stop(`cannot prove data.frequencyMode === "weekdays" ? data.days : [] non-null`, 3),
      );
    });

    describe("derived from another schema const (issue #92)", () => {
      const derived = (chain: string, side = "output") =>
        source(
          `
import { z } from "zod";
export const medicationObjectSchema = z.object({
  days: z.array(z.string()).default([]),
});
${chain}
export type MedicationFormData = z.${side}<typeof medicationSchema>;`,
          "schemas/medication.schema.ts",
        );
      const stopped = stop(`cannot prove data.frequencyMode === "weekdays" ? data.days : [] non-null`, 3);

      it.each([
        [
          "one refinement",
          "export const medicationSchema = medicationObjectSchema.superRefine((data, ctx) => {});",
        ],
        [
          "two hops",
          `const refinedSchema = medicationObjectSchema.refine((data) => true);
export const medicationSchema = refinedSchema.superRefine((data, ctx) => {});`,
        ],
      ])("proves a member read through %s", (_, chain) => {
        expect(find(derived(chain), screen)).toEqual(ok([{ path: "app/medications.ts", line: 3 }]));
      });

      it.each([
        ["a partial schema", "export const medicationSchema = medicationObjectSchema.partial();", "output"],
        [
          "an extended schema",
          "export const medicationSchema = medicationObjectSchema.extend({});",
          "output",
        ],
        [
          "a call on the base",
          "export const medicationSchema = medicationObjectSchema.superRefine(check)(x);",
          "output",
        ],
        [
          "z.input and a default",
          "export const medicationSchema = medicationObjectSchema.superRefine(check);",
          "input",
        ],
        [
          "a cycle",
          `const medicationSchema = otherSchema.refine(check);
const otherSchema = medicationSchema.refine(check);`,
          "output",
        ],
      ])("stops on %s", (_, chain, side) => {
        expect(find(derived(chain, side), screen)).toEqual(stopped);
      });
    });

    it("stops when the schema spreads another shape", () => {
      const spread = schema("z.array(z.string()), ...base.shape");
      expect(find(spread, screen)).toEqual(
        stop(`cannot prove data.frequencyMode === "weekdays" ? data.days : [] non-null`, 3),
      );
    });
  });
  describe("a resolver miss never proves the property non-null", () => {
    const call = (value: string) => `client.postMedication({ daysOfWeek: ${value} });`;

    it.each([
      [
        "a destructured local next to a typed parameter of the same name",
        `
function describeDays(days: string) { return days.trim(); }
type FormValues = { days?: string };
const onSubmit = (values: FormValues) => {
  const { days } = values;
  return client.postMedication({ daysOfWeek: days });
};`,
        stop("cannot prove days non-null", 6),
      ],
      [
        "a destructured parameter next to a const of the same name",
        `
const days = "all";
type Props = { days?: string };
export const save = ({ days }: Props) => client.postMedication({ daysOfWeek: days });`,
        stop("cannot prove days non-null", 4),
      ],
      [
        "a renamed destructured local",
        `
function label(days: string) { return days; }
const onSubmit = (values: { weekdays?: string }) => {
  const { weekdays: days } = values;
  return client.postMedication({ daysOfWeek: days });
};`,
        stop("cannot prove days non-null", 5),
      ],
      [
        "a catch parameter next to a typed parameter of the same name",
        `
function label(days: string) { return days; }
try { run(); } catch (days) { client.postMedication({ daysOfWeek: days }); }`,
        stop("cannot prove days non-null", 3),
      ],
      [
        "an imported value next to a typed parameter of the same name",
        `
import { days } from "./defaults";
function label(days: string) { return days; }
client.postMedication({ daysOfWeek: days });`,
        stop("cannot prove days non-null", 4),
      ],
      [
        "a parameter typed any",
        `function f(days: any) { ${call("days")} }`,
        stop("cannot prove days non-null", 1),
      ],
      [
        "a parameter typed unknown",
        `function f(days: unknown) { ${call("days")} }`,
        stop("cannot prove days non-null", 1),
      ],
      [
        "a parameter typed by an alias that holds undefined",
        `type Maybe = string | undefined;\nfunction f(days: Maybe) { ${call("days")} }`,
        stop("cannot prove days non-null", 2),
      ],
      [
        "a parameter typed by a generic alias",
        `function f(days: Maybe<string>) { ${call("days")} }`,
        stop("cannot prove days non-null", 1),
      ],
      [
        "a parameter typed by a type parameter",
        `function f<T>(days: T) { ${call("days")} }`,
        stop("cannot prove days non-null", 1),
      ],
      [
        "a member typed by an alias that holds null",
        `type Maybe = string | null;\ntype Form = { days: Maybe };\nfunction f(form: Form) { ${call("form.days")} }`,
        stop("cannot prove form.days non-null", 3),
      ],
      [
        "a negation joined with a value",
        `function f(off: boolean, form: { days?: string }) { ${call("!off && form.days")} }`,
        stop("cannot prove ! off && form.days non-null", 1),
      ],
      [
        "a member of a constructed object",
        `function f(query: string) { ${call('new URLSearchParams(query).get("days")')} }`,
        stop('cannot prove new URLSearchParams (query).get ("days") non-null', 1),
      ],
    ])("stops on %s", (_, text, expected) => {
      expect(find(source(text))).toEqual(expected);
    });

    it("stops on a type name that two files declare differently", () => {
      const owner = source(`export type FormValues = { days: string };`, "app/owner-form.ts");
      const pet = source(
        `
type FormValues = { days?: string };
export const save = (values: FormValues) => client.postMedication({ daysOfWeek: values.days });`,
      );
      expect(find(owner, pet)).toEqual(stop("cannot prove values.days non-null", 3));
      expect(find(pet, owner)).toEqual(stop("cannot prove values.days non-null", 3));
    });

    it("stops on a schema type name that two files declare", () => {
      const schema = (name: string, days: string, path: string) =>
        source(
          `const ${name} = z.object({ days: ${days} });\nexport type FormValues = z.infer<typeof ${name}>;`,
          path,
        );
      const screen = source(
        `import { type FormValues } from "./owner.schema"; const save = (values: FormValues) => client.postMedication({ daysOfWeek: values.days });`,
      );
      const owner = schema("ownerSchema", "z.string()", "app/owner.schema.ts");
      const pet = schema("petSchema", "z.string().optional()", "app/pet.schema.ts");
      expect(find(owner, screen)).toEqual(ok([{ path: "app/medications.ts", line: 1 }]));
      expect(find(owner, pet, screen)).toEqual(stop("cannot prove values.days non-null", 1));
    });

    it("stops on a type name that the sources and the generated client both declare", () => {
      const text = `
type Form = { days?: string };
const save = (form: Form) => client.postMedication({ daysOfWeek: form.days });`;
      const days = { isOptional: false, isNullable: false, valueTypes: ["string"], line: 1 };
      const clientTypes = new Map([["Form", new Map([["days", days]])]]);
      expect(findSentLiterals({ ...QUERY, clientTypes, sources: [source(text)] })).toEqual(
        stop("cannot prove form.days non-null", 3),
      );
    });

    describe("a type of an installed package with the name of a client type", () => {
      const email = { isOptional: false, isNullable: false, valueTypes: ["string"], line: 1 };
      const clientTypes = new Map([["User", new Map([["email", email]])]]);
      const packages = {
        installed: new Set(["firebase", "@supabase/supabase-js", "@types/passport"]),
        local: new Map([["@acme/api-client", "app/api"]]),
      };
      const prove = (
        head: string,
        options: { clientPath?: string; others?: SourceFile[]; manifests?: undefined } = {},
      ) => {
        const { clientPath = QUERY.clientPath, others = [] } = options;
        const text = `${head}\nconst sync = (user: User) => client.postMedication({ daysOfWeek: user.email });`;
        const sources = [source(text), ...others];
        const known = "manifests" in options ? undefined : packages;
        return findSentLiterals({ ...QUERY, clientPath, clientTypes, sources, packages: known });
      };

      it.each([
        ['import { User } from "firebase/auth";'],
        ['import { type User, createClient } from "@supabase/supabase-js";'],
        ['import auth, { Account as User } from "firebase/auth";'],
        ['import type User from "passport";'],
      ])("stops after %s", (head) => {
        expect(prove(head)).toEqual(stop("cannot prove user.email non-null", 2));
      });

      it.each([
        ['import { User } from "./client";', "app/client.ts"],
        ['import { User } from "@/api/client";', "app/api/client.ts"],
        ['import { User } from "@acme/api-client";', "app/api/client.ts"],
        ['import { User } from "api/client";', "app/api/client.ts"],
        ['import { User as Account } from "firebase/auth";\nimport { User } from "../client";', "client.ts"],
      ])("still proves the client's own type after %s", (head, clientPath) => {
        expect(prove(head, { clientPath }).ok).toBe(true);
      });

      it("takes every bare import for a package when the manifests do not tell", () => {
        const ofPackage = 'import { User } from "@acme/api-client";';
        expect(prove(ofPackage, { clientPath: "app/api/client.ts", manifests: undefined }).ok).toBe(false);
        expect(prove('import { User } from "@/client";', { manifests: undefined }).ok).toBe(true);
      });

      it("stops when the type reaches the call through a type or an export of another file", () => {
        const props = source(
          'import { User } from "firebase/auth";\nexport interface Props { user: User; label: string }',
          "app/props.ts",
        );
        const save = (value: string) =>
          source(
            `import { Props } from "./props";\nconst save = (p: Props) => client.postMedication({ daysOfWeek: ${value} });`,
          );
        const query = { ...QUERY, clientTypes, packages };
        expect(findSentLiterals({ ...query, sources: [props, save("p.user.email")] }).ok).toBe(false);
        expect(findSentLiterals({ ...query, sources: [props, save("p.user")] }).ok).toBe(false);
        expect(findSentLiterals({ ...query, sources: [props, save("p.label")] }).ok).toBe(true);
        const passedOn = source('export type { User } from "firebase/auth";', "app/types.ts");
        expect(prove('import { User } from "./types";', { others: [passedOn] }).ok).toBe(false);
      });
    });

    it("stops on the client function imported under another name", () => {
      const direct = source(`client.postMedication({ daysOfWeek: [] });`);
      const renamed = source(
        `import { postMedication as send } from "./client";\nsend({ name: "a" });`,
        "app/other.ts",
      );
      expect(find(direct, renamed)).toEqual(
        err({
          reason: "postMedication is used without a call at app/other.ts:1",
          site: { path: "app/other.ts", line: 1 },
        }),
      );
    });

    it.each([
      ["a primitive", "function f(days: string) {", "days"],
      ["an array of an undeclared type", "function f(days: Unknown[]) {", "days"],
      ["an enum of the sources", "enum Day { Mon }\nfunction f(days: Day) {", "days"],
      ["a union of literals", 'type Day = "mon" | "tue";\nfunction f(days: Day) {', "days"],
      ["an object type of the sources", "interface Days { all: boolean }\nfunction f(days: Days) {", "days"],
      [
        "a member typed by an enum",
        "enum Day { Mon }\ntype Form = { day: Day };\nfunction f(form: Form) {",
        "form.day",
      ],
      ["a negation", "function f(off: boolean) {", "!off"],
      ["a typeof", "function f(days: unknown) {", "typeof days"],
      ["a constructed object", "function f() {", "new Date()"],
      ["a constructed object of a namespace", "function f() {", "new dates.Range(1, 2)"],
    ])("still proves %s", (_, head, value) => {
      const proved = find(source(`${head} ${call(value)} }`));
      expect(proved.ok).toBe(true);
    });

    it("proves a member typed by a literal type of the generated client", () => {
      const text = `import { Day } from "./client"; type Form = { day: Day };\nfunction f(form: Form) { ${call("form.day")} }`;
      const query = { ...QUERY, sources: [source(text)] };
      expect(findSentLiterals(query)).toEqual(stop("cannot prove form.day non-null", 2));
      expect(findSentLiterals({ ...query, clientLiteralTypes: new Set(["Day"]) }).ok).toBe(true);
    });
  });

  it("stops when a call may hide where the reader reads no code", () => {
    const proven = source("client.postMedication({ daysOfWeek: [] });");
    const inJsx = source(
      "<A>Didn't work? <B onPress={() => client.postMedication({})} /></A>",
      "app/retry.tsx",
    );
    const inHole = source("const text = `${client.postMedication({})}`;", "app/hole.ts");
    expect(find(proven, source('const key = ["postMedication"];', "app/keys.ts")).ok).toBe(true);
    for (const other of [inJsx, inHole]) {
      expect(find(proven, other)).toEqual(
        err({ reason: `postMedication also occurs in ${other.path} where the reader reads no code` }),
      );
    }
  });

  it.each([
    ["an indexed access", `type F = { days: AddMedication["daysOfWeek"] };`],
    ["a conditional type", "type F = { days: AddMedication extends object ? number[] : undefined };"],
    [
      "a conditional type ending in an array",
      "type F = { days: Maybe extends object ? undefined : number[] };",
    ],
    ["typeof", "type F = { days: typeof initialDays };"],
    [
      "an indexed access with a known name",
      `type Dto = { days?: number[] };\ntype F = { days: Dto["days"] };`,
    ],
    [
      "a union that starts with an object",
      "type Days = { list: number[] } | null;\ntype F = { days: Days };",
    ],
    ["a multi-line union", "type Days =\n  { list: number[] }\n  | null;\ntype F = { days: Days };"],
  ])("does not prove a member typed by %s", (_, types) => {
    const text = `${types}\nconst save = (values: F) => client.postMedication({ daysOfWeek: values.days });`;
    expect(find(source(text)).ok).toBe(false);
  });

  it.each([
    ["an array of a group", "(string | number)[]"],
    ["nested type arguments", "Array<Record<string, Array<number>>>"],
    ["a tuple", "[number, string]"],
    ["a readonly array", "readonly number[]"],
    ["an intersection of known types", "{ a: 1 } & { b: 2 }"],
    ["literals", '"daily" | "weekly"'],
  ])("proves a member typed by %s", (_, type) => {
    const text = `type F = { days: ${type} };\nconst save = (values: F) => client.postMedication({ daysOfWeek: values.days });`;
    expect(find(source(text)).ok).toBe(true);
  });

  it("does not read a schema whose name has a second, unreadable definition", () => {
    const form = (path: string, tail: string) =>
      source(`const schema = z.object({ days: z.array(z.string()) })${tail};`, path);
    const use = source(
      "import { schema } from './a';\ntype F = z.infer<typeof schema>;\nconst save = (values: F) => client.postMedication({ daysOfWeek: values.days });",
    );
    expect(find(form("app/a.tsx", ""), use).ok).toBe(true);
    expect(find(form("app/a.tsx", ""), form("app/b.tsx", ".partial()"), use).ok).toBe(false);
  });

  it.each([
    ["the parameter of an arrow without parentheses", "const send = body => client.postMedication(body);"],
    ["a member deleted from it", "delete body.daysOfWeek;\nclient.postMedication(body);"],
    ["a member written to it", "body.daysOfWeek = undefined;\nclient.postMedication(body);"],
    ["a computed member written to it", "body[key] = undefined;\nclient.postMedication(body);"],
    ["another object assigned to it", "Object.assign(body, patch);\nclient.postMedication(body);"],
  ])("does not take a const literal for a body with %s", (_, use) => {
    expect(find(source(`const body = { daysOfWeek: [] };\n${use}`)).ok).toBe(false);
    expect(find(source("const body = { daysOfWeek: [] };\nclient.postMedication(body);")).ok).toBe(true);
  });

  it.each([
    ["destructured later", "const { mutate } = create;\nmutate({});"],
    ["passed on", "useSubmit(create);"],
    ["the mutate function itself", "create({});", "useCreate().mutate"],
    ["collected by a rest element", "rest.mutate({});", "useCreate()", "{ isPending, ...rest }"],
  ])("stops when a hook's result is %s", (_, use, value = "useCreate()", name = "create") => {
    const hook = source(
      "const useCreate = () => useMutation({ mutationFn: (body: AddMedication) => client.postMedication(body) });",
      "app/hook.ts",
    );
    const proven = source("const create = useCreate();\ncreate.mutate({ daysOfWeek: [] });", "app/a.ts");
    expect(find(hook, proven).ok).toBe(true);
    expect(find(hook, proven, source(`const ${name} = ${value};\n${use}`, "app/b.ts")).ok).toBe(false);
  });

  describe("a file with JSX", () => {
    const screen = (jsx: string, props = "days", value = "days") =>
      source(
        `
const describeDays = (days: string[]) => days.join(", ");
export function Screen({ petId, ${props} }: Props) {
  const save = (weekdays: string[]) => client.postMedication({ daysOfWeek: ${value} });
  return (
    <View>
      ${jsx}
    </View>
  );
}`,
        "app/screen.tsx",
      );
    const stopAt = (reason: string, line: number) =>
      err({ reason: `${reason} at app/screen.tsx:${line}`, site: { path: "app/screen.tsx", line } });

    it.each([
      ["a list on one line", "{tags.map((tag) => <Tag key={tag.id} tag={tag} />)}"],
      ["a tag closed after an expression", "{isOpen ? <Tag tag={first} /> : null}"],
      ["a slash between expressions", "<Text>{price}/{unit} and {age} / {limit}</Text>"],
    ])("sees the props and the parameters around %s", (_, jsx) => {
      expect(find(screen(jsx))).toEqual(stopAt("cannot prove days non-null", 4));
      expect(find(screen(jsx, "tags", "weekdays")).ok).toBe(true);
    });

    it.each([
      ["an apostrophe", "<Text>You don't have any</Text>"],
      ["two apostrophes on a line", "<Text>It's {petId} that isn't</Text>"],
      ["an apostrophe after an expression", "<Text>{petId}'s days</Text>"],
      ["a quote nobody closes", "<Text>5 o 'clock</Text>"],
      ["a bracket", "<Text>Done :)</Text>"],
      ["an address", "<Text>See https://example.com/a</Text>"],
      ["a backtick", "<Text>a ` b</Text>"],
      ["a slash after a colon", "<Text>Days: / none"],
    ])("proves nothing when JSX text holds %s", (_, jsx) => {
      expect(find(screen(jsx, "tags", "weekdays"))).toMatchObject({
        error: { reason: expect.stringMatching(/^cannot read all of the code at app\/screen\.tsx:\d+$/) },
      });
    });

    it("takes no type and no hook result from a file it cannot read as a whole", () => {
      const lost = "\nconst Empty = () => <Text>You don't have any</Text>;";
      const types = "export type Form = { days: string[] };";
      const save = source(
        "import { Form } from './form';\nconst save = (form: Form) => client.postMedication({ daysOfWeek: form.days });",
      );
      expect(find(source(types, "app/form.tsx"), save).ok).toBe(true);
      expect(find(source(types + lost, "app/form.tsx"), save).ok).toBe(false);
      const hook = source(
        "const useSave = () => useMutation({ mutationFn: (body: AddMedication) => client.postMedication(body) });",
        "app/hook.ts",
      );
      const use = "const saving = useSave();\nsaving.mutate({ daysOfWeek: [] });";
      expect(find(hook, source(use, "app/a.tsx")).ok).toBe(true);
      expect(find(hook, source(use + lost, "app/a.tsx")).ok).toBe(false);
    });
  });

  describe("a body that may change on its way to the call", () => {
    const FORM = "type Form = { days: string[]; name: string };";
    const wrapper = (line: string) =>
      source(`${FORM}
export async function save(body: AddMedication) {
  ${line}
  return client.postMedication(body);
}
export const submit = (form: Form) => save({ name: form.name, daysOfWeek: form.days });`);
    const local = (line: string) =>
      source(`${FORM}
export const submit = async (form: Form) => {
  const body = { name: form.name, daysOfWeek: form.days };
  ${line}
  await client.postMedication(body);
};`);

    it.each([
      ["delete body.daysOfWeek;"],
      ["if (!body.daysOfWeek.length) delete (body as Partial<AddMedication>).daysOfWeek;"],
      ["(body as any).daysOfWeek = undefined;"],
      ["body.daysOfWeek ||= undefined;"],
      ["body[key] = undefined;"],
      ["({ daysOfWeek: body.daysOfWeek } = patch);"],
      ["Object.assign(body, patch);"],
      ["Reflect.deleteProperty(body, 'daysOfWeek');"],
      ["removeEmpty(body);"],
      ["const copy = body;"],
      ["queue.push({ body });"],
      ["log(`${(body.daysOfWeek = undefined)}`);"],
    ])("stops on %s", (line) => {
      for (const text of [wrapper(line), local(line)]) {
        expect(find(text)).toMatchObject({ error: { reason: expect.stringMatching(/^body (may|also)/) } });
      }
    });

    it.each([
      ["body = clean(body);"],
      ["const send = () => { const body = {}; return client.postMedication(body); };"],
    ])("stops when the parameter means another object after %s", (line) => {
      expect(find(wrapper(line)).ok).toBe(false);
    });

    it("says where the body may change", () => {
      expect(find(wrapper("\n  delete body.daysOfWeek;"))).toEqual(stop("body may be changed", 4));
    });

    it.each([
      [""],
      ["if (!body) return;"],
      ["if (!body.name) throw new Error('no name');"],
      ["console.log('saving', body, JSON.stringify(body));"],
      ["const name = body.name.trim();"],
      ["const copy = { ...body, name: 'a' };"],
      ["track(`saving ${body.name}`);"],
      ["await client.postMedication(body);"],
    ])("still proves a body next to %s", (line) => {
      expect(find(wrapper(line)).ok).toBe(true);
      expect(find(local(line)).ok).toBe(true);
    });

    it("reads a const in its own block only", () => {
      const other = "const other = () => { const body = { a: 1 }; delete body.a; send(body); };";
      expect(find(source(`${local("").text}\n${other}`)).ok).toBe(true);
      const elsewhere = "const f = () => { const body = { daysOfWeek: [] }; return body; };";
      expect(find(source(`${elsewhere}\nconst g = () => client.postMedication(body);`)).ok).toBe(false);
    });

    it("does not take an expression that starts with a literal for the literal", () => {
      expect(find(source("const body = { a: { daysOfWeek: [] } }.a;\nclient.postMedication(body);")).ok).toBe(
        false,
      );
    });

    it("follows an object inside the body down to the property", () => {
      const nested = (line: string) =>
        findSentLiterals({
          ...QUERY,
          memberPath: ["schedule", "times"],
          sources: [
            source(`const save = (times: string[]) => {
  const body = { schedule: { times } };
  ${line}
  return client.postMedication(body);
};`),
          ],
        }).ok;
      expect(nested("log(body.schedule.times);")).toBe(true);
      expect(nested("const { schedule } = body;")).toBe(false);
      expect(nested("clear(body.schedule);")).toBe(false);
      expect(nested("clear({ ...body });")).toBe(false);
    });
  });

  describe("a value that may change before the call", () => {
    const save = (line: string) =>
      source(`const save = (days: string[]) => {
  ${line}
  return client.postMedication({ daysOfWeek: days });
};`);

    it.each([
      ["days = undefined;"],
      ["days ??= fallback;"],
      ["days &&= other;"],
      ["({ days } = next);"],
      ["({ form: { days } } = next);"],
      ["[days] = next;"],
      ["for (days of weeks) {}"],
      ["log(`${(days = undefined)}`);"],
      ["const isShort = a < b\n  days = undefined"],
      ["if (/days/.test(text)) return;"],
    ])("stops on %s", (line) => {
      expect(find(save(line)).ok).toBe(false);
    });

    it.each([
      ["if (days === other || days !== last || days.length >= 3) return;"],
      ["labels[days] = 1;"],
      ["log(`${days.length} days`, 'Your days (optional)');"],
      ["const picker = <DayPicker isOpen {...rest} label='a' days={days} />;"],
    ])("still proves a value next to %s", (line) => {
      expect(find(save(line)).ok).toBe(true);
    });

    it.each([
      ["private", "days?: string[]", false],
      ["private readonly", "days: string[]", true],
      ["@Inject() private", "days?: string[]", false],
    ])("reads a constructor parameter with %s", (modifiers, parameter, isProven) => {
      const text = `class Service {
  constructor(${modifiers} ${parameter}) { client.postMedication({ daysOfWeek: days }); }
  format(days: string[]) { return days.join(); }
}`;
      expect(find(source(text)).ok).toBe(isProven);
    });

    it("stops when the name is also a function", () => {
      const text = "function days() {}\nconst format = (days: string[]) => days.join();";
      expect(find(source(`${text}\nclient.postMedication({ daysOfWeek: days });`)).ok).toBe(false);
    });

    it("reads a conversion as a part of the operand it stands in", () => {
      const send = (value: string) =>
        find(source(`const save = (days: string) => client.postMedication({ daysOfWeek: ${value} });`)).ok;
      expect(send("days as string | Day")).toBe(true);
      expect(send("days as string || undefined")).toBe(false);
      expect(send("days as string && other")).toBe(false);
    });
  });

  describe("a type counts only where its import leads", () => {
    const address = { isOptional: false, isNullable: false, valueTypes: ["string"], line: 1 };
    const clientTypes = new Map([["Address", new Map([["street", address]])]]);
    const packages = {
      installed: new Set(["react"]),
      local: new Map([
        ["@acme/web", "web"],
        ["@acme/domain", "packages/domain"],
      ]),
    };
    const prove = (head: string, ...others: SourceFile[]) =>
      findSentLiterals({
        ...QUERY,
        clientPath: "web/src/api/shop.client.ts",
        clientTypes,
        packages,
        sources: [
          source(
            `${head}\nexport const save = (a: Address) => client.postMedication({ daysOfWeek: a.street });`,
            "web/src/features/order/form.tsx",
          ),
          ...others,
        ],
      }).ok;

    it.each([
      ['import type { Address } from "@/types/address";'],
      ['import type { Address } from "../../types/address";'],
      ['import { Address } from "./address";'],
      ['import type { Address } from "@acme/domain";'],
      ['import type { Address } from "@acme/domain/address";'],
      ['import type { Address } from "types/address";'],
      ['import Address from "~/types/address";'],
      ['import { DomainAddress as Address } from "@/api/shop.client";'],
      ["type Unrelated = { a: 1 };"],
    ])("does not take an unread type for the client's after %s", (head) => {
      expect(prove(head)).toBe(false);
    });

    it.each([
      ['import type { Address } from "@/api/shop.client";'],
      ['import type { Address } from "../../api/shop.client.js";'],
      ['import { createClient, type Address } from "src/api/shop.client";'],
      ['import { Address } from "@app/api/shop.client";'],
      ['import type { Address } from "@acme/web/api/shop.client";'],
      ['import type { Address } from "@acme/web/src/api/shop.client";'],
    ])("proves the client's own type after %s", (head) => {
      expect(prove(head)).toBe(true);
    });

    it.each([
      ["a function", "export const save = <Address extends { street?: string }>(a: Address) =>", false],
      [
        "another function",
        "export const list = <Item,>(items: Item[]) => items;\nexport const save = (a: Address) =>",
        true,
      ],
      ["a call", "const [first] = useState<Address>(none);\nexport const save = (a: Address) =>", true],
    ])("does not take a type parameter of %s for the import it hides", (_, head, isProven) => {
      const text = `import { Address } from "@/api/shop.client";\n${head} client.postMedication({ daysOfWeek: a.street });`;
      const sources = [source(text, "web/src/form.tsx")];
      const clientPath = "web/src/api/shop.client.ts";
      expect(findSentLiterals({ ...QUERY, clientPath, clientTypes, sources }).ok).toBe(isProven);
    });

    it("does not take a file of another folder for the target of an alias", () => {
      const other = source("export type Address = { street: string };", "web/src/admin/types/address.ts");
      const own = source("export type Address = { street: string };", "web/src/types/address.ts");
      const query = { ...QUERY, packages };
      const form = source(
        'import { Address } from "@/types/address";\nexport const save = (a: Address) => client.postMedication({ daysOfWeek: a.street });',
        "web/src/features/form.ts",
      );
      expect(findSentLiterals({ ...query, sources: [form, other] }).ok).toBe(false);
      expect(findSentLiterals({ ...query, sources: [form, own] }).ok).toBe(true);
    });

    it.each([
      ["a star", 'export * from "./unread";\nexport * from "./shop.client";', true],
      ["a list", 'export type { Address } from "./shop.client";', true],
      ["an import and an export", 'import { Address } from "./shop.client";\nexport { type Address };', true],
      ["another name", 'export { Address as Street, Street as Address } from "./shop.client";', false],
      ["another module", 'export type { Address } from "./unread";\nexport * from "./shop.client";', false],
      ["a cycle", 'export * from "./index";', false],
    ])("follows a barrel that passes the type on by %s", (_, barrel, isProven) => {
      const index = source(barrel, "web/src/api/index.ts");
      expect(prove('import type { Address } from "@/api";', index)).toBe(isProven);
      expect(prove('import type { Address } from "@/api";')).toBe(false);
    });

    it("follows a default export under the name of its type", () => {
      const model = (text: string) => source(text, "web/src/models/user.ts");
      const form = source(
        'import User from "../models/user";\nexport const save = (user: User) => client.postMedication({ daysOfWeek: user.days });',
        "web/src/features/form.ts",
      );
      const isProven = (text: string) => findSentLiterals({ ...QUERY, sources: [form, model(text)] }).ok;
      expect(isProven("export default interface User { days: string[] }")).toBe(true);
      expect(isProven("interface User { days: string[] }\nexport default User;")).toBe(true);
      expect(
        isProven(
          "export interface User { days: string[] }\nexport default interface Row { days?: string[] }",
        ),
      ).toBe(false);
    });

    it("reads the types of a member where the member is declared", () => {
      const form = (head: string) =>
        source(`${head}\nexport interface Form { address: Address }`, "web/src/features/order/types.ts");
      const save = source(
        'import { Form } from "./types";\nexport const send = (form: Form) => client.postMedication({ daysOfWeek: form.address.street });',
        "web/src/features/order/send.ts",
      );
      const isProven = (head: string) =>
        findSentLiterals({
          ...QUERY,
          clientPath: "web/src/api/shop.client.ts",
          clientTypes,
          sources: [form(head), save],
        }).ok;
      expect(isProven('import { Address } from "@/api/shop.client";')).toBe(true);
      expect(isProven('import { Address } from "@/types/address";')).toBe(false);
      expect(isProven("")).toBe(false);
    });

    it("does not take a type of the sources for one the generated client imports", () => {
      const pet = { isOptional: false, isNullable: false, valueTypes: ["Kind"], line: 1 };
      const types = new Map([["Pet", new Map([["kind", pet]])]]);
      const save = source(
        'import { Pet } from "./client";\nexport const save = (pet: Pet) => client.postMedication({ daysOfWeek: pet.kind });',
      );
      const kind = source('export type Kind = "cat" | "dog";', "app/kind.ts");
      const query = { ...QUERY, clientTypes: types, sources: [save, kind] };
      expect(findSentLiterals(query).ok).toBe(false);
      expect(findSentLiterals({ ...query, clientLiteralTypes: new Set(["Kind"]), sources: [save] }).ok).toBe(
        true,
      );
    });

    it("reads a schema only where its import leads", () => {
      const schema = source("export const schema = z.object({ days: z.array(z.string()) });", "app/a.ts");
      const isProven = (from: string) =>
        find(
          schema,
          source(
            `import { schema } from "${from}";\ntype Form = z.infer<typeof schema>;\nexport const save = (form: Form) => client.postMedication({ daysOfWeek: form.days });`,
          ),
        ).ok;
      expect(isProven("./a")).toBe(true);
      expect(isProven("./unread")).toBe(false);
    });
  });

  it.each([
    ["imported under another name", 'import { useCreate as useSave } from "./hook";', false],
    ["given another name", 'import { useCreate } from "./hook";\nconst useSave = useCreate;', false],
    ["passed on under another name", 'export { useCreate as useSave } from "./hook";', false],
    ["imported under its name", 'import { useCreate } from "./hook";', true],
    ["passed on under its name", 'export { useCreate } from "./hook";', true],
    ["named in a type", "type Create = ReturnType<typeof useCreate>;", true],
  ])("follows a hook only while it keeps its name: %s", (_, text, isProven) => {
    const hook = source(
      "export const useCreate = () => useMutation({ mutationFn: (body: AddMedication) => client.postMedication(body) });",
      "app/hook.ts",
    );
    const proven = source("const create = useCreate();\ncreate.mutate({ daysOfWeek: [] });", "app/a.ts");
    const other = source(`${text}\nconst save = useSave();\nsave.mutate({});`, "app/b.ts");
    expect(find(hook, proven, other).ok).toBe(isProven);
  });

  it.each([
    ['import useSave from "./hook";', false],
    ['import useCreate from "./hook";', true],
  ])("follows a hook exported as the default by its name past %s", (text, isProven) => {
    const hook = source(
      "const useCreate = () => useMutation({ mutationFn: (body: AddMedication) => client.postMedication(body) });\nexport default useCreate;",
      "app/hook.ts",
    );
    const proven = source("const create = useCreate();\ncreate.mutate({ daysOfWeek: [] });", "app/a.ts");
    expect(find(hook, proven, source(text, "app/b.ts")).ok).toBe(isProven);
  });

  it("stops when the client function is also called by its name as a string", () => {
    const proven = source("client.postMedication({ daysOfWeek: [] });");
    const named = source('client["postMedication"]({});', "app/named.ts");
    expect(find(proven, named)).toEqual(
      err({
        reason: "postMedication is used without a call at app/named.ts:1",
        site: { path: "app/named.ts", line: 1 },
      }),
    );
  });

  it.each([
    ["a default import of another name", 'import submit from "./save";\nsubmit({});', false],
    ["a namespace import", 'import * as api from "@/app/save";\napi.default({});', false],
    ["a renamed default", 'import { default as submit } from "./save.js";\nsubmit({});', false],
    ["a dynamic import", 'const { default: submit } = await import("./save");\nsubmit({});', false],
    ["a default import of its own name", 'import save from "./save";', true],
    ["an import of another export", 'import { limits } from "./save";', true],
    ["an unrelated string", 'track("save");\nimport other from "./other";', true],
  ])("follows a default-exported wrapper only without %s", (_, text, isProven) => {
    const wrapper = source(
      "export default async function save(body: AddMedication) { await client.postMedication(body); }",
      "app/save.ts",
    );
    const caller = source('import save from "./save";\nsave({ daysOfWeek: [] });', "app/a.ts");
    expect(find(wrapper, caller, source(text, "app/b.ts")).ok).toBe(isProven);
  });

  it("does not follow two variables that lead to each other forever", () => {
    const text = `
function a() { const values = pet; return client.postMedication({ daysOfWeek: values }); }
function b() { const pet = values; return pet; }`;
    expect(find(source(text)).ok).toBe(false);
  });
});
