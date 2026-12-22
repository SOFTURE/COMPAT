import { describe, expect, it } from "vitest";
import { isSamePath, normalizePath } from "../../../src/layers/client-usage/paths.js";
import {
  readIdentifiers,
  readTypescriptClient,
} from "../../../src/layers/client-usage/read-typescript-client.js";
import {
  type ClientRefUsage,
  readPropertyPath,
  refineFindings,
} from "../../../src/layers/client-usage/refine.js";
import type { Finding } from "../../../src/model/finding.js";
import { createFinding } from "../../helpers/stub-layer.js";

const CLIENT = `
export const client = {
  addMedication(petId: string, body: AddMedication): Promise<void> {
    return fetch(\`/api/pets/\${petId}/medications\`, { method: "POST", body: JSON.stringify(body) });
  },
  updateMedication(petId: string, body?: AddMedication): Promise<void> {
    return fetch(\`/api/pets/\${petId}/medications\`, { method: "PUT", body: JSON.stringify(body) });
  },
};
export interface AddMedication {
  daysOfWeek: number[];
  notes: string | null;
  schedule: Schedule;
}
export interface Schedule {
  times: string[];
  zone?: string;
}
`;

function usage(overrides: Partial<ClientRefUsage> = {}): ClientRefUsage {
  return {
    client: "mobile",
    api: "b2c",
    ref: "2.2.4",
    commit: "c".repeat(40),
    clientPath: "app/client.ts",
    model: readTypescriptClient(CLIENT),
    ...overrides,
  };
}

const finding = (overrides: Partial<Finding>): Finding =>
  createFinding("breaking", { layer: "openapi", scope: "b2c", ...overrides });

const notNullable = (property: string, subject = "POST /api/pets/{PetId}/medications") =>
  finding({
    id: "request-property-became-not-nullable",
    subject,
    message: `the request property \`${property}\` became not nullable`,
  });

describe("refineFindings", () => {
  it("drops a not-nullable finding to safe when the typed body never allows null", () => {
    const { revisions, toSafe } = refineFindings([notNullable("daysOfWeek")], [usage()]);
    expect(toSafe).toBe(1);
    expect(revisions[0]?.finding).toMatchObject({
      class: "safe",
      reclassified: {
        from: "breaking",
        by: "client-usage",
        reason: "`daysOfWeek` is always sent non-null by mobile@2.2.4",
      },
    });
    expect(revisions[0]?.finding.evidence.at(-1)).toEqual({
      side: "client",
      ref: "2.2.4",
      commit: "c".repeat(40),
      path: "app/client.ts",
      line: 11,
    });
  });

  it("keeps a not-nullable finding when the property type allows null", () => {
    const { revisions, withEvidence } = refineFindings([notNullable("notes")], [usage()]);
    expect(withEvidence).toBe(1);
    expect(revisions[0]?.finding.class).toBe("breaking");
    expect(revisions[0]?.finding.message).toBe(
      "the request property `notes` became not nullable; mobile@2.2.4 may send it without `notes` or with null (client-usage)",
    );
  });

  it("walks nested properties through named types", () => {
    const required = (property: string) =>
      finding({
        id: "request-property-became-required",
        subject: "POST /api/pets/{petId}/medications",
        message: `the request property \`${property}\` became required`,
      });
    const [times, zone] = refineFindings(
      [required("schedule/times"), required("schedule/zone")],
      [usage()],
    ).revisions;
    expect(times?.finding.class).toBe("safe");
    expect(zone?.finding.class).toBe("breaking");
  });

  it("keeps a property finding when the body parameter is optional", () => {
    const { revisions } = refineFindings(
      [notNullable("daysOfWeek", "PUT /api/pets/{petId}/medications")],
      [usage()],
    );
    expect(revisions[0]?.finding.class).toBe("breaking");
  });

  it("needs every calling ref of every client of the API to send the property", () => {
    const old = usage({
      ref: "2.0.1",
      model: readTypescriptClient(CLIENT.replace("daysOfWeek:", "daysOfWeek?:")),
    });
    const { revisions } = refineFindings(
      [
        finding({
          id: "request-property-became-required",
          subject: "POST /api/pets/{petId}/medications",
          message: "the request property `daysOfWeek` became required",
        }),
      ],
      [old, usage(), usage({ client: "admin", ref: "1.0.0" })],
    );
    expect(revisions[0]?.finding.class).toBe("breaking");
    expect(revisions[0]?.finding.message).toContain(
      "; mobile@2.0.1 may send it without `daysOfWeek` (client-usage)",
    );
  });

  describe("a property under allOf (issue #70)", () => {
    const allOf = notNullable("allOf[subschema #2]/daysOfWeek");
    const intersection = (daysOfWeek: string) => `
export const addMedication = (petId: string, body: AddMedication) =>
  fetch(\`/api/pets/\${petId}/medications\`, { method: "POST", body: JSON.stringify(body) });
export type AddMedication = MedicationBase & { ${daysOfWeek} };
export interface MedicationBase { name: string }
`;

    it("drops the finding to safe when the flattened body always sends the property", () => {
      const { revisions } = refineFindings([allOf], [usage()]);
      expect(revisions[0]?.finding).toMatchObject({
        class: "safe",
        reclassified: { reason: "`allOf[subschema #2]/daysOfWeek` is always sent non-null by mobile@2.2.4" },
      });
    });

    it("drops the finding to safe when an intersection body always sends the property", () => {
      const model = readTypescriptClient(intersection("daysOfWeek: DayOfWeek[]"));
      expect(refineFindings([allOf], [usage({ model })]).revisions[0]?.finding.class).toBe("safe");
    });

    it("keeps the class and names the refs when the property is optional", () => {
      const model = readTypescriptClient(intersection("daysOfWeek?: DayOfWeek[]"));
      const { revisions } = refineFindings([allOf], [usage({ model })]);
      expect(revisions[0]?.finding.class).toBe("breaking");
      expect(revisions[0]?.finding.message).toBe(
        "the request property `allOf[subschema #2]/daysOfWeek` became not nullable; mobile@2.2.4 may send it without `allOf[subschema #2]/daysOfWeek` or with null (client-usage)",
      );
    });

    it("keeps the class under oneOf or anyOf, which cannot be proven always sent", () => {
      const findings = [
        notNullable("oneOf[subschema #1]/daysOfWeek"),
        notNullable("anyOf[subschema #1]/daysOfWeek"),
      ];
      const { revisions } = refineFindings(findings, [usage()]);
      expect(revisions.map((revision) => revision.finding.class)).toEqual(["breaking", "breaking"]);
    });
  });

  describe("a declared type whose every part must be accounted for", () => {
    /** The class of a finding on `value` of `POST /api/pets`, whose generated type is `type`. */
    const refine = (type: string, id: string, declarations = "", path = "value") => {
      const model = readTypescriptClient(`
${declarations}
export interface CreatePet { value: ${type}; }
export const createPet = (createPet: CreatePet, options?: Options) => {
  return customInstance<void>({ url: \`/api/pets\`, method: 'POST', data: createPet }, options);
};
`);
      const changed = finding({
        id,
        subject: "POST /api/pets",
        message: `the request property \`${path}\` changed`,
      });
      return refineFindings([changed], [usage({ model })]).revisions[0]?.finding.class;
    };
    const OBJECT = "export const Status = { Active: 'Active', Sold: 'Sold' } as const;";
    const VALUES = "typeof Status[keyof typeof Status]";

    it.each([
      ["an orval enum that may be null", "Status", `export type Status = ${VALUES} | null;\n${OBJECT}`],
      ["a union of literals with null", "Status", 'export type Status = "Active" | "Sold" | null;'],
      ["an alias of a nullable type", "Nick", "export type Nick = string | null;"],
      [
        "an alias of a nullable alias",
        "Name",
        "export type Nick = string | null\nexport type Name =\n  | Nick\n  | number\n",
      ],
      ["a utility type of a nullable alias", "Partial<Nick>", "export type Nick = { a: string } | null;"],
      ["parentheses around a nullable alias", "(Nick)", "export type Nick = string | null;"],
    ])("keeps a not-nullable finding for %s, but not a required one", (_, type, declarations) => {
      expect(refine(type, "request-property-became-not-nullable", declarations)).toBe("breaking");
      expect(refine(type, "request-property-became-required", declarations)).toBe("safe");
    });

    it.each([
      ["an alias that may be undefined", "Nick", "export type Nick = string | undefined;"],
      ["a generic alias that adds null", "Nullable<string>", "export type Nullable<T> = T | null;"],
      ["any", "any", ""],
      ["unknown", "unknown", ""],
      ["an indexed access", 'Pet["name"]', "export interface Pet { name?: string }"],
      ["an imported type", "Status", 'import type { Status } from "./status";'],
      ["an imported type named like a global one", "Date", 'import { Date } from "./dates";'],
      ["a type nobody declares", "Status", ""],
      ["an alias of an imported type", "Name", 'import { Nick } from "./nick";\ntype Name = Nick;'],
      ["a conditional type", "Name", "type Name = Flags extends string ? string : null;"],
      ["a type declared twice", "Name", "type Name = string;\nnamespace B { type Name = string; }"],
      ["an alias of itself", "Name", "type Name = Name;"],
      [
        "values of an object that are no literals",
        "Status",
        `type Status = ${VALUES};\nconst Status = { a: A };`,
      ],
    ])("keeps both findings for %s", (_, type, declarations) => {
      expect(refine(type, "request-property-became-not-nullable", declarations)).toBe("breaking");
      expect(refine(type, "request-property-became-required", declarations)).toBe("breaking");
    });

    it("reads a type parameter as unknown, even with a type of its name", () => {
      const declarations = "export interface T { a: string }\nexport interface Page<T> { item: T }";
      expect(refine("Page", "request-property-became-required", declarations, "value/item")).toBe("breaking");
    });

    it.each([
      ["an alias of a primitive", "PetId", "export type PetId = string;"],
      ["an alias chain without semicolons", "PetId", "export type Id = string\nexport type PetId = Id\n"],
      ["an interface", "Pet", "export interface Pet { name?: string }"],
      ["a class", "Pet", "export class Pet { name?: string; }"],
      ["an object type", "Pet", "export type Pet = { name?: string | null };"],
      ["an intersection", "Pet", "interface Base { a: string }\nexport type Pet = Base & { name?: string };"],
      ["a union of object types", "Pet", "interface Cat {}\ninterface Dog {}\ntype Pet = (Cat & Dog) | Dog;"],
      ["an enum", "Status", "export enum Status { Active = 0, Sold = 1 }"],
      ["a union of string literals", "Status", 'export type Status = "Active" | "Sold";'],
      ["a union of numbers", "Status", "export type Status = 0 | 1 | -1;"],
      ["an orval enum", "Status", `export type Status = ${VALUES};\n\n${OBJECT}`],
      [
        "an orval enum with parentheses",
        "Status",
        `export type Status = (typeof Status)[keyof typeof Status];\n${OBJECT}`,
      ],
      ["an alias of an array of nullable items", "Tags", "type Tag = string | null;\ntype Tags = Tag[];"],
      ["a file, a date and a record", "Blob | Date | Record<string, unknown>", ""],
      ["a moment of the date library", "moment.Moment", "import * as moment from 'moment';"],
      ["a luxon date", "DateTime", 'import { DateTime, Duration } from "luxon";'],
      ["an array of dictionaries", "{ [key: string]: string | null | undefined; }[]", ""],
    ])("still proves %s", (_, type, declarations) => {
      expect(refine(type, "request-property-became-not-nullable", declarations)).toBe("safe");
      expect(refine(type, "request-property-became-required", declarations)).toBe("safe");
    });
  });

  describe("call sites that always send the property (issue #75)", () => {
    const allOf = notNullable("allOf[subschema #2]/daysOfWeek");
    const GENERATED = `
export const petsClient = {
  postMedicationEndpoint(body: AddMedicationRequest, petId: string): Promise<void> {
    return fetch(\`/api/pets/\${petId}/medications\`, { method: "POST", body: JSON.stringify(body) });
  },
};
export interface AddMedicationRequest { name: string; daysOfWeek?: DayOfWeek[] }
`;
    const model = readTypescriptClient(GENERATED);
    const withSources = (...texts: string[]) =>
      usage({
        model,
        sourceIdentifiers: new Set(["postMedicationEndpoint"]),
        sources: texts.map((text, index) => ({ path: `app/screen${index}.tsx`, text })),
      });

    it("drops the finding to safe when the only literal always sets the property", () => {
      const screen = `
function save(petId: string, weekdays: boolean, days: DayOfWeek[]) {
  return petsClient.postMedicationEndpoint({ name: "a", daysOfWeek: weekdays ? days : [] }, petId);
}`;
      const { revisions } = refineFindings([allOf], [withSources(screen)]);
      expect(revisions[0]?.finding).toMatchObject({
        class: "safe",
        reclassified: {
          reason:
            "`allOf[subschema #2]/daysOfWeek` is always sent non-null by the call sites of mobile@2.2.4",
        },
      });
      expect(revisions[0]?.finding.evidence.at(-1)).toEqual({
        side: "client",
        ref: "2.2.4",
        commit: "c".repeat(40),
        path: "app/screen0.tsx",
        line: 3,
      });
    });

    it("drops the finding to safe when the body is forwarded through mutationFn", () => {
      const hook = `
export const useUpsertMedication = () =>
  useMutation({
    mutationFn: async ({ petId, request }: UpsertParams) => {
      await petsClient.postMedicationEndpoint(request, petId);
    },
  });`;
      const screen = `
function Screen({ petId }: Props) {
  const upsert = useUpsertMedication();
  const submit = (weekdays: boolean, days: DayOfWeek[]) =>
    upsert.mutateAsync({ petId, request: { name: "a", daysOfWeek: weekdays ? days : [] } });
}`;
      const { revisions } = refineFindings([allOf], [withSources(hook, screen)]);
      expect(revisions[0]?.finding.class).toBe("safe");
      expect(revisions[0]?.finding.evidence.at(-1)).toMatchObject({ path: "app/screen1.tsx", line: 5 });
    });

    it.each([
      ["may be undefined", "{ name: 'a', daysOfWeek: maybe ?? undefined }"],
      ["spreads another object", "{ ...defaults, daysOfWeek: [] }"],
      ["passes a value it cannot follow", "buildRequest()"],
    ])("keeps the class and names the ref when the call site %s", (_, body) => {
      const screen = `petsClient.postMedicationEndpoint(${body}, petId);`;
      const { revisions } = refineFindings([allOf], [withSources(screen)]);
      expect(revisions[0]?.finding.class).toBe("breaking");
      expect(revisions[0]?.finding.message).toContain("; mobile@2.2.4 may send it without");
    });

    it("drops the finding to safe when the sources also hold a swaggie client (issue #82)", () => {
      const swaggie = `
export class PetsClient {
  postMedicationEndpoint(addMedicationRequest: AddMedicationRequest, petId: PetId, $config?: AxiosRequestConfig): AxiosPromise<MedicationScheduleId> {
    return this.axios.request({ url: \`/api/pets/\${petId}/medications\`, method: "POST", data: addMedicationRequest, ...$config });
  }
}`;
      const screen = `petsClient.postMedicationEndpoint({ name: "a", daysOfWeek: [] }, petId);`;
      const { revisions } = refineFindings([allOf], [withSources(swaggie, screen)]);
      expect(revisions[0]?.finding.class).toBe("safe");
      expect(revisions[0]?.finding.evidence.at(-1)).toMatchObject({ path: "app/screen1.tsx", line: 1 });
    });

    describe("a client function that the generated client also calls itself", () => {
      const ORVAL = `
export interface CreatePetBody { name: string; tag?: string }
export const createPet = (createPetBody: CreatePetBody, options?: SecondParameter<typeof customInstance>) => {
  return customInstance<Pet>({ url: \`/api/pets\`, method: 'POST', data: createPetBody }, options);
};
export type CreatePetMutationResult = NonNullable<Awaited<ReturnType<typeof createPet>>>;
export const getCreatePetMutationOptions = <TContext = unknown>(options?: { mutation?: Options<typeof createPet, TContext> }): Options<typeof createPet, TContext> => {
  const mutationFn: MutationFunction<Awaited<ReturnType<typeof createPet>>, { data: CreatePetBody }> = (props) => {
    const { data } = props ?? {};
    return createPet(data, requestOptions);
  };
  return { mutationFn, ...mutationOptions };
};
export const useCreatePet = <TContext = unknown>(options?: { mutation?: Options<typeof createPet, TContext> }) => {
  return useMutation(getCreatePetMutationOptions(options));
};
`;
      const DIRECT = `export const seed = () => createPet({ name: "a", tag: "x" });`;
      const refine = (client: string, ...texts: string[]) =>
        refineFindings(
          [finding({ ...notNullable("tag", "POST /api/pets"), id: "request-property-became-required" })],
          [
            usage({
              model: readTypescriptClient(client),
              sourceIdentifiers: new Set(texts.flatMap((text) => [...readIdentifiers(text)])),
              sources: texts.map((text, index) => ({ path: `app/screen${index}.tsx`, text })),
            }),
          ],
        ).revisions[0]?.finding;

      it("keeps the class when the sources also send bodies through the hook", () => {
        const refined = refine(
          ORVAL,
          DIRECT,
          `const m = useCreatePet();\nm.mutate({ data: { name: "b" } });`,
        );
        expect(refined?.class).toBe("breaking");
        expect(refined?.message).toContain(
          "(client-usage: createPet is also called by useCreatePet of the generated client)",
        );
      });

      it("still proves the direct calls when the sources do not use the hook", () => {
        expect(refine(ORVAL, DIRECT)?.class).toBe("safe");
      });

      it.each([
        [
          "a helper inside the hook",
          "const useAdd = () => { const run = (b) => createPet(b); return useM({ run }); };",
        ],
        ["a member of an object under another name", "export const useAdd = () => ({ add: createPet });"],
        ["an alias", "export const add = createPet;"],
        ["an object passed on", "export const useAdd = () => useRunner({ createPet });"],
      ])("keeps the class when the function is reached through %s", (_, wrapper) => {
        const client = `${ORVAL.slice(0, ORVAL.indexOf("export type CreatePetMutationResult"))}${wrapper}`;
        expect(refine(client, DIRECT, "useAdd(); add({});")?.class).toBe("breaking");
      });

      it("still proves the calls of a function that a factory returns by its name", () => {
        const client = `
export interface CreatePetBody { name: string; tag?: string }
export interface Shop { createPet: string; owner?: string }
export const getPetApi = () => {
  const createPet = (createPetBody: CreatePetBody) => axios.post(\`/api/pets\`, createPetBody, { data: createPetBody });
  const listPets = () => axios.get(\`/api/pets\`);
  return { listPets, createPet };
};
export const petApi = { createPet };`;
        expect(refine(client, `getPetApi().createPet({ name: "a", tag: "x" });`)?.class).toBe("safe");
      });
    });

    describe("says where the proof stopped (issue #84)", () => {
      const keep = (...texts: string[]) =>
        refineFindings([allOf], [withSources(...texts)]).revisions[0]?.finding;
      const prefix =
        "the request property `allOf[subschema #2]/daysOfWeek` became not nullable; mobile@2.2.4 may send it without `allOf[subschema #2]/daysOfWeek` or with null";
      const at = (line: number, path = "app/screen0.tsx") => ({
        side: "client",
        ref: "2.2.4",
        commit: "c".repeat(40),
        path,
        line,
      });

      it.each([
        [
          "the function is not referenced",
          "const unused = 1;",
          "no call of postMedicationEndpoint in sources",
          undefined,
        ],
        [
          "the function is used without a call",
          "\nrun(petsClient.postMedicationEndpoint);",
          "postMedicationEndpoint is used without a call at app/screen0.tsx:2",
          at(2),
        ],
        [
          "the argument cannot be resolved",
          "\n\npetsClient.postMedicationEndpoint(buildRequest(), petId);",
          "cannot follow the body argument at app/screen0.tsx:3",
          at(3),
        ],
        [
          "the body is forwarded too far",
          [
            "const send = (request: AddMedicationRequest) => petsClient.postMedicationEndpoint(request, petId);",
            "const relay = (request: AddMedicationRequest) => send(request);",
            "relay({ name: 'a', daysOfWeek: [] });",
          ].join("\n"),
          "cannot follow request past relay (app/screen0.tsx:2)",
          at(2),
        ],
        [
          "the value may be nullish",
          "function save(data: Form) {\n  petsClient.postMedicationEndpoint({ name: 'a', daysOfWeek: data.daysOfWeek }, petId);\n}",
          "cannot prove data.daysOfWeek non-null at app/screen0.tsx:2",
          at(2),
        ],
      ])("when %s", (_, screen, reason, stoppedAt) => {
        const refined = keep(screen);
        expect(refined?.class).toBe("breaking");
        expect(refined?.message).toBe(`${prefix} (client-usage: ${reason})`);
        expect(refined?.reclassifyAttempt).toEqual(
          stoppedAt === undefined ? { reason } : { reason, stoppedAt },
        );
        if (stoppedAt !== undefined) expect(refined?.evidence).toContainEqual(stoppedAt);
      });

      it("leaves a proof that succeeds unchanged", () => {
        const refined = keep("petsClient.postMedicationEndpoint({ name: 'a', daysOfWeek: [] }, petId);");
        expect(refined?.class).toBe("safe");
        expect(refined?.reclassifyAttempt).toBeUndefined();
      });
    });
  });

  describe("a client that sends a member of its parameter", () => {
    const call = (body: string) => `
export type UpdateUserData = { id: string; requestBody: UpdateUser };
export type UpdateUser = { id?: string; name: string };
export class UsersService {
  public static updateUser(data: UpdateUserData): CancelablePromise<void> {
    return __request(OpenAPI, { method: 'PUT', url: '/api/users/{id}', path: { id: data.id }, ${body} });
  }
}`;
    const refine = (client: string, sources?: string) => {
      const reads = sources && {
        sourceIdentifiers: readIdentifiers(sources),
        sources: [{ path: "app/user.ts", text: sources }],
      };
      const changed = finding({
        id: "request-property-became-required",
        subject: "PUT /api/users/{id}",
        message: "the request property `id` became required",
      });
      return refineFindings([changed], [usage({ model: readTypescriptClient(client), ...reads })])
        .revisions[0]?.finding.class;
    };

    it("does not take its path parameter for a property of the body", () => {
      const member = call("body: data.requestBody, mediaType: 'application/json'");
      expect(refine(member)).toBe("breaking");
      expect(refine(member, "UsersService.updateUser({ id: 'a', requestBody: { name: 'x' } });")).toBe(
        "breaking",
      );
      expect(refine(call("body: data"))).toBe("safe");
    });

    it("proves nothing when the parameter may be wrapped in another object", () => {
      const client = "export interface Pet { id: string }\nexport const save = (id: string, pet: Pet) =>";
      expect(refine(`${client} http.put(\`/api/users/\${id}\`, { data: pet });`)).toBe("breaking");
      expect(refine(`${client} http.put(\`/api/users/\${id}\`, pet);`)).toBe("safe");
    });
  });

  it("drops an operation no client ref calls to safe and lists every ref", () => {
    const { revisions } = refineFindings(
      [finding({ id: "api-path-removed-without-deprecation", subject: "DELETE /api/pets/{petId}" })],
      [usage({ ref: "2.0.1" }), usage(), usage({ client: "admin", ref: "1.0.0" })],
    );
    expect(revisions[0]?.finding.reclassified?.reason).toBe("not called by mobile@2.0.1, 2.2.4; admin@1.0.0");
    expect(revisions[0]?.finding.evidence.filter((item) => item.side === "client")).toHaveLength(3);
  });

  it("marks a finding called only by clients deployed with the server as a stale bundle gap", () => {
    const removed = finding({
      id: "api-path-removed-without-deprecation",
      subject: "POST /api/pets/{petId}/medications",
    });
    const coDeployed = refineFindings([removed], [usage({ deployedWith: "revision" })]).revisions[0]?.finding;
    expect(coDeployed?.class).toBe("breaking");
    expect(coDeployed?.message).toBe(
      `${removed.message}; called by mobile@2.2.4 (client-usage); stale bundle only: the client deploys with the server, so only tabs opened before the deploy run these builds`,
    );
    const mixed = refineFindings(
      [removed],
      [usage({ deployedWith: "revision" }), usage({ client: "admin", ref: "1.0.0" })],
    ).revisions[0]?.finding;
    expect(mixed?.message).not.toContain("stale bundle only");
  });

  it("counts a path without a readable method as called with every method", () => {
    const model = readTypescriptClient('export const ROUTE = "/api/pets/{id}";');
    const { revisions } = refineFindings(
      [finding({ id: "api-path-removed-without-deprecation", subject: "DELETE /api/pets/{petId}" })],
      [usage({ model })],
    );
    expect(revisions[0]?.finding.class).toBe("breaking");
    expect(revisions[0]?.finding.message).toContain("called by mobile@2.2.4");
  });

  it("counts an operation as called when the client writes its path parameters with a colon", () => {
    const model = readTypescriptClient(`
const endpoints = makeApi([
  { method: "delete", path: "/api/pets/:petId", alias: "deletePet", requestFormat: "json", response: z.void() },
  { method: "get", path: "/api/pets/:petId/files/:file-name", alias: "getFile", response: File },
  { method: "get", path: "/api/pets", alias: "listPets", response: z.array(Pet) },
]);`);
    const refine = (subject: string) =>
      refineFindings([finding({ id: "api-path-removed-without-deprecation", subject })], [usage({ model })])
        .revisions[0]?.finding.class;
    expect(refine("DELETE /api/pets/{petId}")).toBe("breaking");
    expect(refine("GET /api/pets/{petId}/files/{fileName}")).toBe("breaking");
    expect(refine("GET /api/pets/{petId}")).toBe("safe");
    expect(refine("POST /api/pets/{petId}:archive")).toBe("safe");
  });

  it.each([
    ["a template hole", "fetch(`/api/pets${toQuery(params)}`, { method: 'GET' })", "GET /api/pets"],
    ["a concatenation", 'fetch("/api/pets" + query, { method: "GET" })', "GET /api/pets"],
    [
      "a hole after a parameter",
      "fetch(`/api/pets/${petId}${query}`, { method: 'GET' })",
      "GET /api/pets/{petId}",
    ],
    [
      "a hole after a mixed-case segment and no method",
      "fetchJson<Pet[]>(`/pet/findByStatus${QS.query(QS.explode({ status }))}`, { ...options })",
      "GET /pet/findByStatus",
    ],
  ])("counts an operation as called when the client appends its query string by %s", (_, call, subject) => {
    const model = readTypescriptClient(`export const listPets = (params: Params) => ${call};`);
    const refine = (called: string) =>
      refineFindings([finding({ id: "response-property-removed", subject: called })], [usage({ model })])
        .revisions[0]?.finding.class;
    expect(refine(subject)).toBe("breaking");
    expect(refine("GET /api/owners")).toBe("safe");
    expect(refine(`${subject}/photos`)).toBe("safe");
  });

  it.each([
    ["an axios call", "export const getProduct = (key: number) => axios.get(`/odata/Products(${key})`);"],
    [
      "a key of paths",
      'export interface paths { "/odata/Products({key})": { get: operations["GetProduct"] } }',
    ],
  ])("counts an operation on an OData entity as called by %s", (_, client) => {
    const model = readTypescriptClient(`${client}\nexport const ping = () => axios.get("/api/ping");`);
    const refine = (subject: string) =>
      refineFindings([finding({ id: "response-property-removed", subject })], [usage({ model })]).revisions[0]
        ?.finding.class;
    expect(refine("GET /odata/Products({key})")).toBe("breaking");
    expect(refine("GET /odata/Orders({key})")).toBe("safe");
  });

  it.each([
    ["a constant", 'const V = "v1";\nexport const load = (id: string) => axios.get(`/api/${V}/pets/${id}`);'],
    [
      "a joined constant",
      'export const load = (id: string) => axios.get("/api/" + VERSION + "/pets/" + id);',
    ],
    ["a field", "class A { load(id: string) { return this.http.get(`/api/${this.version}/pets/${id}`); } }"],
    [
      "a variable of the function",
      "export const load = (id: string) => { const v = getVersion(); return axios.get(`/api/${v}/pets/${id}`); };",
    ],
  ])("counts a literal segment of the spec as called where the client writes %s", (_, client) => {
    const model = readTypescriptClient(client);
    const refine = (subject: string) =>
      refineFindings([finding({ id: "response-property-removed", subject })], [usage({ model })]).revisions[0]
        ?.finding.class;
    expect(model.operations.map(({ path }) => path)).toEqual(["/api/{}/pets/{}"]);
    expect(refine("GET /api/v1/pets/{petId}")).toBe("breaking");
    expect(refine("GET /api/v1/pets/mine")).toBe("safe");
    expect(refine("GET /api/v1/owners/{id}")).toBe("safe");
  });

  it.each([
    [
      "a parameter",
      "export const load = (id: string) => axios.get(`/api/pets/${encodeURIComponent(String(id))}`);",
    ],
    ["a member of a parameter", "export const load = (props: Props) => axios.get(`/api/pets/${props.id}`);"],
    ["a destructured parameter", "export const load = ({ id }: Props) => axios.get(`/api/pets/${id}`);"],
    [
      "a destructured variable",
      "export function load(props: Props) { const { id } = props; return axios.get(`/api/pets/${id}`); }",
    ],
    [
      "a parameter of an option",
      "export const useLoad = () => useQuery({ queryFn: ({ id }) => axios.get(`/api/pets/${id}`) });",
    ],
    ["a parameter without parentheses", "export const load = id => axios.get(`/api/pets/${id}`);"],
    [
      "a parameter of the function around",
      "const api = (id: string) => ({ load: () => axios.get(`/api/pets/${id}`) });",
    ],
    [
      "a loop",
      "async function load(ids: string[]) { for (const id of ids) await axios.get(`/api/pets/${id}`); }",
    ],
  ])("does not take %s for a literal segment of the spec", (_, client) => {
    const model = readTypescriptClient(client);
    const refine = (subject: string) =>
      refineFindings([finding({ id: "response-property-removed", subject })], [usage({ model })]).revisions[0]
        ?.finding.class;
    expect(refine("GET /api/pets/{petId}")).toBe("breaking");
    expect(refine("GET /api/pets/mine")).toBe("safe");
  });

  it.each([
    ["a value for a parameter", "/api/settings/theme", "GET /api/settings/{key}", "breaking"],
    [
      "a value behind a prefix the spec lacks",
      "/gateway/api/settings/theme",
      "GET /api/settings/{key}",
      "breaking",
    ],
    ["a version", "/api/v1/pets", "GET /api/v{version}/pets", "breaking"],
    ["another literal", "/api/settings/theme", "GET /api/users/{id}", "safe"],
    ["a longer path", "/api/settings/theme", "GET /api/settings/{key}/history", "safe"],
    ["nothing the spec writes out", "/pets", "GET /{id}", "safe"],
  ])("compares %s that the client writes with the parameters of the spec", (_, path, subject, expected) => {
    const refine = (client: string) =>
      refineFindings(
        [finding({ id: "response-property-removed", subject })],
        [usage({ model: readTypescriptClient(client) })],
      ).revisions[0]?.finding.class;
    expect(refine(`export const load = () => axios.get("${path}");`)).toBe(expected);
  });

  it("keeps a literal path apart from the one with a parameter when the client has both", () => {
    const model = readTypescriptClient(`
export const findPets = () => axios.get("/api/pets/search");
export const getPet = (id: string) => axios.get(\`/api/pets/\${id}\`);`);
    const refine = (called: string) =>
      refineFindings(
        [finding({ id: "response-property-removed", subject: "GET /api/pets/{petId}" })],
        [usage({ model, sourceIdentifiers: new Set([called]) })],
      ).revisions[0]?.finding.class;
    expect(refine("findPets")).toBe("safe");
    expect(refine("getPet")).toBe("breaking");
  });

  it("proves a property that the type of the body inherits", () => {
    const client = (animal: string) => `
export interface Animal { ${animal}; tag?: string }
export interface Dog extends Animal, Named { breed?: string; tag: string }
export const addDog = (dog: Dog) => axios.post("/api/dogs", dog);`;
    const refine = (animal: string, property: string) => {
      const message = `the request property \`${property}\` became required`;
      const changed = finding({ id: "request-property-became-required", subject: "POST /api/dogs", message });
      return refineFindings([changed], [usage({ model: readTypescriptClient(client(animal)) })]).revisions[0]
        ?.finding.class;
    };
    expect(refine("name: string", "name")).toBe("safe");
    expect(refine("name: string", "allOf[#/components/schemas/Animal]/name")).toBe("safe");
    expect(refine("name?: string", "name")).toBe("breaking");
    expect(refine("name: string", "tag")).toBe("safe");
    expect(refine("name: string } namespace B { export interface Animal { name?: string }", "name")).toBe(
      "breaking",
    );
  });

  it("keeps the class of an operation whose name a helper of the client gets", () => {
    const removed = (subject: string) => finding({ id: "api-removed-without-deprecation", subject });
    const refine = (helper: string, call: string, subject = "GET /api/pets") => {
      const model = readTypescriptClient(`${helper}\nexport const load = () => ${call};`);
      expect(model.operations.every(({ isPossible }) => isPossible)).toBe(true);
      expect(model.unreadUrls).toEqual([]);
      const sourceIdentifiers = new Set(["load"]);
      return refineFindings([removed(subject)], [usage({ model, sourceIdentifiers })]).revisions[0]?.finding
        .class;
    };
    const send = "const send = (path: string) => { const url = BASE + path; return fetch(url); };";
    expect(refine(send, 'send("pets")')).toBe("breaking");
    expect(refine(send, 'send("pets")', "POST /api/pets")).toBe("breaking");
    expect(refine(send, 'send("pets")', "GET /api/cats")).toBe("safe");
    expect(refine(send, 'send("api/pets")')).toBe("breaking");
    expect(refine(send, "send(`pets/${id}`)", "DELETE /api/pets/{petId}")).toBe("breaking");
    expect(refine(send, "send(`pets/${id}`)")).toBe("safe");
    expect(refine(send, 'show("pets")')).toBe("safe");
    expect(refine("const show = (name: string) => console.log(name);", 'show("pets")')).toBe("safe");
    const method =
      'class Client { send(path: string) { return axios.request({ url: BASE + path, method: "PUT" }); } }';
    expect(refine(method, 'client.send("pets", { page: 1 })')).toBe("breaking");
  });

  it("proves nothing from a name that a helper gets", () => {
    const model = readTypescriptClient(`
export interface Pet { name: string }
const send = (path: string, init?: RequestInit) => fetch(BASE + path, init);
export const load = () => send("pets");
export const createPet = (body: Pet) => fetch("/api/pets", { method: "POST", body: JSON.stringify(body) });`);
    const [revision] = refineFindings([notNullable("name", "POST /api/pets")], [usage({ model })]).revisions;
    expect(revision?.finding.class).toBe("breaking");
  });

  it("counts the root path of the API as called", () => {
    const refine = (client: string) =>
      refineFindings(
        [finding({ id: "response-property-removed", subject: "GET /" })],
        [usage({ model: readTypescriptClient(client) })],
      ).revisions[0]?.finding.class;
    for (const call of ['axios.get("/")', "fetch(`${base}/`)", 'send({ url: base + "/", method: "GET" })']) {
      expect(refine(`export const root = () => ${call};`)).toBe("breaking");
    }
    expect(refine('export interface paths { "/": { get: operations["Root"] } }')).toBe("breaking");
    const separators =
      'const key = [a, b].join("/");\nconst first = path.split("/")[0];\nexport const load = () => axios.get("/api");';
    expect(refine(separators)).toBe("safe");
  });

  it("uses sources to tell called functions from generated ones", () => {
    const subject = "POST /api/pets/{petId}/medications";
    const removed = finding({ id: "api-path-removed-without-deprecation", subject });
    expect(
      refineFindings([removed], [usage({ sourceIdentifiers: new Set(["other"]) })]).revisions[0]?.finding
        .class,
    ).toBe("safe");
    expect(
      refineFindings([removed], [usage({ sourceIdentifiers: new Set(["addMedication"]) })]).revisions[0]
        ?.finding.class,
    ).toBe("breaking");
  });

  it("counts an operation as called when only a hook of the generated client calls its function", () => {
    const model = readTypescriptClient(`
export const addMedication = (petId: string, body: AddMedication) =>
  axios.post(\`/api/pets/\${petId}/medications\`, body);
export const useAddMedication = () => useMutation({ mutationFn: (v: Variables) => addMedication(v.petId, v.body) });
export const listMedications = (petId: string) => axios.get(\`/api/pets/\${petId}/medications\`);
`);
    const sourceIdentifiers = new Set(["useAddMedication"]);
    const refine = (subject: string) =>
      refineFindings(
        [finding({ id: "api-path-removed-without-deprecation", subject })],
        [usage({ model, sourceIdentifiers })],
      ).revisions[0]?.finding;
    expect(refine("POST /api/pets/{petId}/medications")).toMatchObject({ class: "breaking" });
    expect(refine("POST /api/pets/{petId}/medications")?.message).toContain("called by mobile@2.2.4");
    expect(refine("GET /api/pets/{petId}/medications")).toMatchObject({
      class: "safe",
      reclassified: { reason: "not called by mobile@2.2.4" },
    });
  });

  describe("a client whose functions take their URL from a function that returns it", () => {
    const FETCH = `
export interface CreatePet { name: string }
export const getListPetsUrl = () => { return \`/api/pets\` }
export const listPets = (options?: RequestInit) => customFetch<Pet[]>(getListPetsUrl(), { ...options, method: 'GET' });
export const getCreatePetUrl = () => { return \`/api/pets\` }
export const createPet = (createPetBody: CreatePet) =>
  customFetch<Pet>(getCreatePetUrl(), { method: 'POST', body: JSON.stringify(createPetBody) });
`;
    const refine = (id: string, sourceIdentifiers?: string[]) =>
      refineFindings(
        [finding({ id, subject: "POST /api/pets", message: "the request property `name` changed" })],
        [
          usage({
            model: readTypescriptClient(FETCH),
            ...(sourceIdentifiers === undefined ? {} : { sourceIdentifiers: new Set(sourceIdentifiers) }),
          }),
        ],
      ).revisions[0]?.finding.class;

    it("calls only the operations whose function the sources name", () => {
      expect(refine("api-removed-without-deprecation", ["listPets"])).toBe("safe");
      expect(refine("api-removed-without-deprecation", ["createPet"])).toBe("breaking");
      expect(refine("api-removed-without-deprecation")).toBe("breaking");
    });

    it("counts a URL the sources take themselves as called with every method", () => {
      expect(refine("api-removed-without-deprecation", ["listPets", "getListPetsUrl"])).toBe("breaking");
      expect(refine("request-property-became-required", ["createPet", "getCreatePetUrl"])).toBe("breaking");
    });

    it("proves a property from the type of the request's body", () => {
      expect(refine("request-property-became-required", ["createPet"])).toBe("safe");
      expect(refine("request-property-became-required")).toBe("safe");
    });
  });

  it("leaves accepted, safe, other-API, other-layer and non-operation findings alone", () => {
    const findings = [
      finding({ subject: "DELETE /x", accepted: { reason: "reviewed" } }),
      finding({ subject: "DELETE /x", class: "safe" }),
      finding({ subject: "DELETE /x", scope: "admin" }),
      finding({ subject: "DELETE /x", layer: "seed" }),
      finding({ id: "api-removed", subject: "api/b2c.yaml" }),
    ];
    expect(refineFindings(findings, [usage()])).toEqual({ revisions: [], toSafe: 0, withEvidence: 0 });
  });

  it("keeps the index of the finding it revises", () => {
    const findings = [finding({ subject: "DELETE /x", class: "safe" }), finding({ subject: "DELETE /x" })];
    expect(refineFindings(findings, [usage()]).revisions.map((revision) => revision.index)).toEqual([1]);
  });
});

describe("readPropertyPath", () => {
  it.each([
    ["the request property `a/b` became required", ["a", "b"]],
    ["the request property `daysOfWeek` became not nullable", ["daysOfWeek"]],
    ["api path removed without deprecation", undefined],
  ])("%s", (message, expected) => {
    expect(readPropertyPath(message)).toEqual(expected);
  });
});

describe("isSamePath", () => {
  it.each([
    ["/api/pets/{}", "/api/pets/{}", true],
    ["/pets/{}", "/api/pets/{}", true],
    ["/api/pets/{}", "/pets/{}", true],
    ["/api/pets", "/api/pets/{}", false],
    ["/{}", "/api/pets/{}", false],
    ["/apipets", "/api/pets", false],
    ["/pets{}", "/api/pets", true],
    ["/api/pets{}", "/api/pets/{}", false],
    ["/api/pets/{}", "/api/pets", false],
    ["/api/pets/{}", "/api/pets/mine", false],
    ["/api/{=}/pets", "/api/v1/pets", true],
    ["/api/{=}/pets", "/api/{}/pets", true],
    ["/api/v{=}/pets/{}", "/shop/api/v2/pets/{}", true],
    ["/api/v{=}/pets", "/api/next/pets", false],
    ["/shop/{=}/pets", "/v1/pets", true],
    ["/api/{=}/pets", "/api/v1/pets/mine", false],
    ["/{=}", "/api/pets", false],
    ["/{=}", "/pets", true],
    ["/api/pets{=}", "/api/pets", true],
  ])("%s against %s is %s", (client, spec, expected) => {
    expect(isSamePath(client, spec)).toBe(expected);
  });
});

describe("normalizePath", () => {
  it.each([
    ["/api/Pets/{PetId}/x/", "/api/pets/{}/x"],
    ["/api/pets/:petId/x?a=1", "/api/pets/{}/x"],
    ["/api/Pets(${petId})", "/api/pets({})"],
    ["/api/pets/{petId}:archive", "/api/pets/{}:archive"],
    ["/api/pets:batchGet", "/api/pets:batchget"],
  ])("reads %s as %s", (path, expected) => {
    expect(normalizePath(path)).toBe(expected);
  });
});

describe("requests of a file that the client passes on", () => {
  const passedOn = [{ path: "app/raw.ts", operations: usage().model.operations }];

  it("leave a property unproven that the client itself always sends", () => {
    const { revisions, toSafe } = refineFindings([notNullable("daysOfWeek")], [usage({ passedOn })]);
    expect(toSafe).toBe(0);
    expect(revisions[0]?.finding.class).toBe("breaking");
    expect(revisions[0]?.finding.message).toContain("the client passes on app/raw.ts");
  });
});
