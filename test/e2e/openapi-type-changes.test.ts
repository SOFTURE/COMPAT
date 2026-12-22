import { describe, expect, it } from "vitest";
import { findRealOasdiff, shouldSkipRealOasdiff } from "../helpers/oasdiff.js";
import { compareOpenapiSpecs } from "../helpers/run-openapi.js";

type Schema = Record<string, unknown>;
type Side = "request" | "response";

const oasdiff = findRealOasdiff();
const text = { type: "string" };
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const object = (properties: Schema, required: string[] = [], extra: Schema = {}): Schema => ({
  type: "object",
  ...(required.length > 0 ? { required } : {}),
  properties,
  ...extra,
});
const keyed = (types: Record<string, string>) => ({
  discriminator: {
    propertyName: "kind",
    mapping: Object.fromEntries(Object.entries(types).map(([key, name]) => [key, ref(name).$ref])),
  },
});
const union = (types: Record<string, string>) => ({ oneOf: Object.values(types).map(ref), ...keyed(types) });

const SCHEMAS = {
  Address: object({ street: text }, ["street"]),
  Status: { type: "string", enum: ["New", "Old"] },
  Payment: object({ kind: text, amount: { type: "number" } }, ["kind", "amount"], {
    "x-abstract": true,
    ...keyed({ card: "Card", cash: "Cash" }),
  }),
  Card: { allOf: [ref("Payment"), object({ last4: text }, ["last4"])] },
  Cash: { allOf: [ref("Payment"), object({ till: text })] },
  PaymentResponse: object({ data: ref("Payment") }, ["data"]),
};

/** A nullable reference as generators write it, with the OpenAPI version of their specs. */
const NULLABLE = {
  "an allOf with nullable": ["3.0.1", (use: Schema) => ({ nullable: true, allOf: [use] })],
  "a oneOf with nullable": ["3.0.0", (use: Schema) => ({ nullable: true, oneOf: [use] })],
  "a oneOf with null": ["3.1.1", (use: Schema) => ({ oneOf: [{ type: "null" }, use] })],
} as const;
const NOTATIONS = Object.entries(NULLABLE);

type SpecOptions = { schemas?: Schema; version?: string };

/** An operation that takes or returns an object with the schema as its `value`. */
function toSpec(
  side: Side,
  value: Schema,
  { schemas = SCHEMAS, version = "3.0.3" }: SpecOptions = {},
): Schema {
  const content = { "application/json": { schema: object({ value }, ["value"]) } };
  return {
    openapi: version,
    info: { title: "t", version: "1" },
    paths: {
      "/orders": {
        post: {
          ...(side === "request" ? { requestBody: { required: true, content } } : {}),
          responses: { "200": { description: "ok", ...(side === "response" ? { content } : {}) } },
        },
      },
    },
    components: { schemas },
  };
}

/** The spec as a YAML document; the value of a top-level key is JSON, which YAML reads too. */
const toYaml = (spec: Schema): string =>
  Object.entries(spec)
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}\n`)
    .join("");

describe.skipIf(shouldSkipRealOasdiff(oasdiff))("openapi layer on changed types with real oasdiff", () => {
  const compare = (base: Schema | string, revision: Schema | string) =>
    compareOpenapiSpecs(base, revision, oasdiff ?? "oasdiff");
  const getBreaks = async (base: Schema | string, revision: Schema | string) => {
    const { findings } = await compare(base, revision);
    return [...new Set(findings.filter((finding) => finding.class === "breaking").map(({ id }) => id))];
  };

  const REPLACEMENTS: [string, Schema][] = [
    ["a list of it", { type: "array", items: ref("Payment") }],
    ["a string", text],
    ["an object around it", ref("PaymentResponse")],
  ];
  it.each(REPLACEMENTS)("keeps a base type that became %s a break", async (_, other) => {
    const payment = ref("Payment");
    expect(await getBreaks(toSpec("response", payment), toSpec("response", other))).not.toEqual([]);
    expect(await getBreaks(toSpec("request", payment), toSpec("request", other))).not.toEqual([]);
    expect(await getBreaks(toSpec("response", other), toSpec("response", payment))).not.toEqual([]);
    expect(await getBreaks(toSpec("request", other), toSpec("request", payment))).not.toEqual([]);
  });

  describe.each(NOTATIONS)("a nullable reference written as %s", (_, [version, toNullable]) => {
    const spec = (side: Side, value: Schema, schemas: Schema = SCHEMAS) =>
      toSpec(side, value, { schemas, version });
    const nullable = (schema: Schema) =>
      version === "3.1.1" ? { ...schema, type: [schema.type, "null"] } : { ...schema, nullable: true };
    const address = toNullable(ref("Address"));

    it.each([
      ["a list", nullable({ type: "array", items: ref("Address") })],
      ["a string", nullable(text)],
    ])("is a break when it becomes %s, or the reverse", async (_name, other) => {
      for (const side of ["request", "response"] as const) {
        expect(await getBreaks(spec(side, address), spec(side, other))).toContain(
          `${side}-property-type-changed`,
        );
        expect(await getBreaks(spec(side, other), spec(side, address))).toContain(
          `${side}-property-type-changed`,
        );
      }
    });

    it("does not hide what changed in the type behind it", async () => {
      const Address = object({ street: text, zip: text }, ["street", "zip"]);
      const revision = spec("request", address, { ...SCHEMAS, Address });
      expect(await getBreaks(spec("request", ref("Address")), revision)).toEqual([
        "new-required-request-property",
      ]);
    });

    it("lets a request leave out the value of an enum", async () => {
      const status = ref("Status");
      const loosened = await compare(spec("request", status), spec("request", toNullable(status)));
      expect(loosened.findings.map((finding) => `${finding.id} ${finding.class}`)).toEqual([
        "request-property-became-nullable safe",
      ]);
      expect(await getBreaks(spec("request", toNullable(status)), spec("request", status))).toEqual([
        "request-property-became-not-nullable",
      ]);
    });

    it("is the same in every notation", async () => {
      for (const [, [otherVersion, toOther]] of NOTATIONS) {
        const other = toSpec("response", toOther(ref("Address")), { version: otherVersion });
        expect((await compare(spec("response", address), other)).findings).toEqual([]);
      }
    });
  });

  describe("two unions with the same keys", () => {
    const email = object({ kind: text, to: text }, ["kind", "to"]);
    const sms = object({ kind: text, phone: text }, ["kind", "phone"]);
    const both = (request: Record<string, string>, response: Record<string, string>, schemas: Schema) => {
      const spec = toSpec("request", union(request), { schemas });
      const responses = toSpec("response", union(response)).paths as Record<string, Schema>;
      return { ...spec, paths: { ...(spec.paths as Schema), "/sent": responses["/orders"] } };
    };
    const shared = both(
      { email: "Email", sms: "Sms" },
      { email: "Email", sms: "Sms" },
      { Email: email, Sms: sms },
    );
    const split = (response: Schema = email) =>
      both(
        { email: "EmailRequest", sms: "SmsRequest" },
        { email: "EmailResponse", sms: "Sms" },
        { EmailRequest: email, SmsRequest: sms, EmailResponse: response, Sms: sms },
      );

    it("are no break when a type they share is split in two or two are made one", async () => {
      expect(await getBreaks(shared, split())).toEqual([]);
      expect(await getBreaks(split(), shared)).toEqual([]);
    });

    it("show what changed in one of the two", async () => {
      expect(await getBreaks(shared, split(object({ kind: text }, ["kind"])))).toEqual([
        "response-required-property-removed",
      ]);
    });
  });

  it("compares a type that refers to a part of itself after it got another name", async () => {
    const spec = (name: string, zip: Schema) =>
      toSpec("response", union({ home: name, office: "Office" }), {
        schemas: {
          [name]: object({
            kind: text,
            from: object({ zip }),
            to: { $ref: `${ref(name).$ref}/properties/from` },
          }),
          Office: object({ kind: text, floor: text }),
        },
      });
    expect((await compare(spec("Home", text), spec("HomeDto", text))).findings.map(({ id }) => id)).toEqual([
      "api-schema-removed",
    ]);
    expect(await getBreaks(spec("Home", text), spec("HomeDto", { type: "integer" }))).toEqual([
      "response-property-type-changed",
    ]);
  });

  it("reports the new type of an optional property that moved to the base class", async () => {
    const spec = (base: Schema, own: Schema) =>
      toSpec("response", ref("Dog"), {
        schemas: { Pet: object(base), Dog: { allOf: [ref("Pet"), object(own)] } },
      });
    const below = spec({ id: text }, { fee: text });
    expect(await getBreaks(below, spec({ id: text, fee: text }, {}))).toEqual([]);
    expect(await getBreaks(below, spec({ id: text, fee: { type: "integer" } }, {}))).toEqual([
      "response-property-type-changed",
    ]);
  });

  it("pairs the one unnamed type of a union that changed with the one it was before", async () => {
    const spec = (own: Schema) => toSpec("request", { oneOf: [own, ref("Address")] });
    expect(await getBreaks(spec(object({ a: text })), spec(object({ a: { type: "integer" } })))).toEqual([
      "request-property-type-changed",
    ]);
    const named = toSpec("request", { oneOf: [ref("Status"), ref("Address")] });
    expect(await getBreaks(spec(object({ a: text })), named)).toEqual(["request-property-one-of-removed"]);
  });

  describe("a union whose discriminator has no mapping", () => {
    /** `Dog` under another name, with a `petType` that may say its own value. */
    const spec = (side: Side, dog: string, petType: Schema = text) =>
      toSpec(
        side,
        { oneOf: [ref(dog), ref("Cat")], discriminator: { propertyName: "petType" } },
        {
          schemas: {
            [dog]: object({ petType, name: text }, ["petType"]),
            Cat: object({ petType: text, lives: text }, ["petType"]),
          },
        },
      );

    it("announces a type by its name, so another name is a break", async () => {
      expect(await getBreaks(spec("request", "Dog"), spec("request", "Hound"))).toEqual([
        "request-property-one-of-removed",
      ]);
      expect(await getBreaks(spec("response", "Dog"), spec("response", "Hound"))).toEqual([
        "response-property-one-of-added",
      ]);
    });

    it.each([
      ["one value", { type: "string", enum: ["dog"] }],
      ["values that are no names", { type: "string", enum: ["dog", "cat"] }],
    ])("announces a type by what its property says itself: %s", async (_, petType) => {
      const { findings } = await compare(
        spec("response", "Dog", petType),
        spec("response", "Hound", petType),
      );
      expect(findings.map(({ id }) => id)).toEqual(["api-schema-removed"]);
    });

    it("takes the name for the key of a mapping that is new or gone", async () => {
      const mapped = (key: string) => {
        const { components, ...rest } = spec("response", "Hound");
        const text = JSON.stringify({ ...rest, components });
        const mapping = `"propertyName":"petType","mapping":{"${key}":"Hound"}`;
        return JSON.parse(text.replace('"propertyName":"petType"', mapping));
      };
      expect(await getBreaks(spec("response", "Dog"), mapped("Dog"))).toEqual([]);
      expect(await getBreaks(spec("response", "Dog"), mapped("hound"))).toEqual([
        "response-property-one-of-added",
      ]);
    });
  });

  describe("a union without a discriminator whose types share a base type that has one", () => {
    const animals = (types: Record<string, string>, extra: Schema = {}, names = Object.values(types)) => {
      const base = object({ kind: text }, ["kind"], keyed(types));
      const derived = names.map((name) => [
        name,
        { allOf: [ref("Animal"), object({ age: text, ...extra })] },
      ]);
      return {
        value: { oneOf: names.map(ref) },
        schemas: { Animal: base, ...Object.fromEntries(derived) },
      };
    };
    type Holder = { value: Schema; schemas: Schema };
    const base = animals({ cat: "Cat", dog: "Dog" });
    const getSideBreaks = (side: Side, from: Holder, to: Holder) =>
      getBreaks(toSpec(side, from.value, from), toSpec(side, to.value, to));

    it("has a break when a type is announced by another key", async () => {
      const other = animals({ feline: "Cat", dog: "Dog" });
      expect(await getSideBreaks("request", base, other)).toEqual(["request-property-one-of-removed"]);
      expect(await getSideBreaks("response", base, other)).toEqual(["response-property-one-of-added"]);
    });

    it("knows a type that changed under another name by its key", async () => {
      const renamed = animals({ cat: "Kitty", dog: "Hound" }, { nick: text });
      for (const side of ["request", "response"] as const)
        expect(await getSideBreaks(side, base, renamed)).toEqual([]);
    });

    it("is the same when the union has the discriminator too", async () => {
      const types = { cat: "Cat", dog: "Dog" };
      const written = { ...base, value: { ...base.value, ...keyed(types) } };
      for (const side of ["request", "response"] as const) {
        expect(await getSideBreaks(side, base, written)).toEqual([]);
        expect(await getSideBreaks(side, written, base)).toEqual([]);
      }
    });

    it("keeps one type alone a wrapped reference", async () => {
      const wrapped = { ...base, value: { readOnly: false, oneOf: [ref("Cat")] } };
      const plain = { ...base, value: ref("Cat") };
      for (const side of ["request", "response"] as const) {
        expect(await getSideBreaks(side, plain, wrapped)).toEqual([]);
        expect(await getSideBreaks(side, wrapped, plain)).toEqual([]);
      }
    });

    it("breaks the response with a new type, as for every written union", async () => {
      const more = animals({ cat: "Cat", dog: "Dog", bird: "Bird" });
      expect(await getSideBreaks("response", base, more)).toEqual(["response-property-one-of-added"]);
      expect(await getSideBreaks("request", base, more)).toEqual([]);
    });
  });

  describe("what stands beside a union", () => {
    const contact = (properties: Schema) => ({
      ...object({ email: text, phone: text, ...properties }),
      anyOf: [{ required: ["email"] }, { required: ["phone"] }],
    });
    const based = (properties: Schema) => ({
      allOf: [object(properties), { oneOf: [object({ a: text }, ["a"]), object({ b: text }, ["b"])] }],
    });

    it.each([
      ["alternatives that only require something", contact],
      ["unnamed types", based],
    ])("may change without changing the types: %s", async (_, toValue) => {
      for (const side of ["request", "response"] as const) {
        const base = toSpec(side, toValue({ id: text }));
        const { findings } = await compare(base, toSpec(side, toValue({ id: text, note: text })));
        expect(findings.map((finding) => finding.class)).toEqual(["safe"]);
        expect(await getBreaks(base, toSpec(side, toValue({ id: { type: "integer" } })))).toEqual([
          `${side}-property-type-changed`,
        ]);
      }
    });

    it.each([
      ["a base type", { allOf: [ref("Payment")] }],
      ["a union", { oneOf: [ref("Address"), ref("Card")] }],
      ["a reference", { allOf: [ref("Address")] }],
    ])("keeps readOnly and writeOnly of a property: %s", async (_, use) => {
      const spec = (side: Side, properties: Schema, required: string[]) =>
        toSpec(side, object(properties, required));
      const value = { ...use, readOnly: true };
      const added = spec("request", { id: text, value }, ["id", "value"]);
      expect(await getBreaks(spec("request", { id: text }, ["id"]), added)).toEqual([]);
      expect(await getBreaks(spec("request", { id: text, value }, ["id"]), added)).toEqual([]);
      const secret = { id: text, value: { ...use, writeOnly: true } };
      const wasRequired = spec("response", secret, ["id", "value"]);
      expect(await getBreaks(wasRequired, spec("response", secret, ["id"]))).toEqual([]);
      // Without either word the same change is a break.
      expect(
        await getBreaks(
          spec("request", { id: text }, ["id"]),
          spec("request", { id: text, value: use }, ["id", "value"]),
        ),
      ).toEqual(["new-required-request-property"]);
    });

    it.each([
      ["a nullable value", { anyOf: [{ type: "integer" }, { type: "null" }] }],
      ["a union", { anyOf: [{ type: "integer" }, { type: "string" }] }],
      ["a wrapped reference", { oneOf: [ref("Status")] }],
    ])("keeps the default of a property: %s", async (_, use) => {
      const spec = (properties: Schema, required: string[] = []) =>
        toSpec("request", object(properties, required), { version: "3.1.0" });
      const value = { ...use, default: 10 };
      const { findings } = await compare(spec({ value }), spec({ value: { ...use, default: 50 } }));
      expect(findings.map((finding) => `${finding.id} ${finding.class}`)).toEqual([
        "request-property-default-value-changed safe",
      ]);
      expect(await getBreaks(spec({ id: text }), spec({ id: text, value }, ["value"]))).toEqual([
        "new-required-request-property-with-default",
      ]);
    });
  });

  it("keeps null of a wrapped type when the wrapper only limits it or its place", async () => {
    const schemas = { Note: { type: "string", nullable: true } };
    const spec = (extra: Schema) => toSpec("request", { allOf: [ref("Note")], ...extra }, { schemas });
    expect(await getBreaks(spec({}), spec({ maxLength: 5 }))).toEqual(["request-property-max-length-set"]);
    expect(await getBreaks(spec({}), spec({ readOnly: true }))).toEqual([]);
    expect(await getBreaks(spec({}), spec({ type: "string" }))).toEqual([
      "request-property-became-not-nullable",
    ]);
  });

  describe("an exclusive bound", () => {
    const LIMITS = [
      ["exclusiveMinimum", "minimum", "min", "3.0.3"],
      ["exclusiveMaximum", "maximum", "max", "3.0.3"],
      ["exclusiveMinimum", "minimum", "min", "3.1.0"],
      ["exclusiveMaximum", "maximum", "max", "3.1.0"],
    ] as const;
    const amount = (bounds: Schema) => ({ type: "number", ...bounds });

    it.each(LIMITS.slice(0, 2))("that includes its limit now takes more: %s", async (flag, bound, name) => {
      const [open, closed] = [amount({ [bound]: 10, [flag]: true }), amount({ [bound]: 10 })];
      const spec = (side: Side, value: Schema) => toSpec(side, value);
      expect(await getBreaks(spec("request", open), spec("request", closed))).toEqual([]);
      expect(await getBreaks(spec("request", closed), spec("request", open))).toEqual([
        `request-property-exclusive-${name}-set`,
      ]);
      expect(await getBreaks(spec("response", closed), spec("response", open))).toEqual([]);
      expect(await getBreaks(spec("response", open), spec("response", closed))).toEqual([
        `response-property-exclusive-${name}-unset`,
      ]);
    });

    it.each(LIMITS)("is the same in both notations: %s", async (flag, bound, name, version) => {
      const flags = toSpec("request", amount({ [bound]: 10, [flag]: true }));
      const numbers = toSpec("request", amount({ [flag]: 10 }), { version: "3.1.0" });
      const [base, revision] = version === "3.0.3" ? [flags, numbers] : [numbers, flags];
      expect((await compare(base, revision)).findings).toEqual([]);
      const none = toSpec("request", amount({}), { version });
      expect(await getBreaks(none, revision)).toContain(`request-property-exclusive-${name}-set`);
    });

    it("keeps the check ids of oasdiff in two specs of version 3.1", async () => {
      const spec = (limit: number) =>
        toSpec("request", amount({ exclusiveMinimum: limit }), { version: "3.1.0" });
      expect(await getBreaks(spec(0), spec(5))).toEqual(["request-property-exclusive-min-increased"]);
    });

    it("counts only where it is closer than the other bound", async () => {
      const spec = (bounds: Schema) => toSpec("request", { allOf: [amount(bounds), { minimum: 1 }] });
      const open = spec({ minimum: 0, exclusiveMinimum: true });
      expect((await compare(open, spec({ minimum: 0 }))).findings).toEqual([]);
    });

    it("of a YAML spec is read like one of a JSON spec", async () => {
      const spec = (bounds: Schema) => toYaml(toSpec("request", amount(bounds)));
      const open = spec({ minimum: 0, exclusiveMinimum: true });
      expect(await getBreaks(open, spec({ minimum: 0 }))).toEqual([]);
    });
  });

  it("keeps a break beside a schema it cannot read", async () => {
    const unreadable = {
      allOf: [union({ card: "Card", cash: "Cash" }), { oneOf: [ref("Card"), ref("Cash")] }],
    };
    const spec = (own: Schema) =>
      toSpec("response", object({ unreadable, dog: ref("Dog") }), {
        schemas: { ...SCHEMAS, Pet: object({ id: text }), Dog: { allOf: [ref("Pet"), own] } },
      });
    const moved = spec(object({ tag: text }, ["tag"]));
    expect(await getBreaks(moved, spec(object({})))).toEqual(["response-required-property-removed"]);
  });

  describe("a YAML spec", () => {
    /** The spec as YAML with one property per line, so that each has a line of its own. */
    const yaml = (last4: string, address: string) => `openapi: 3.0.3
info: { title: t, version: "1" }
paths:
  /orders:
    get:
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema: { $ref: "#/components/schemas/Order" }
components:
  schemas:
    Order:
      type: object
      properties:
        payment: { $ref: "#/components/schemas/Payment" }
        address: ${address}
    Address: { type: object, properties: { street: { type: string } } }
    Payment:
      type: object
      required: [kind]
      properties: { kind: { type: string } }
      discriminator: { propertyName: kind, mapping: { card: "#/components/schemas/Card" } }
    Card:
      allOf:
        - $ref: "#/components/schemas/Payment"
        - type: object
          properties:
            last4: { type: ${last4} }
`;
    const address = '{ allOf: [{ $ref: "#/components/schemas/Address" }] }';
    const base = yaml("string", address);

    it("is compared through its discriminator like a JSON spec", async () => {
      const { findings, notes } = await compareOpenapiSpecs(
        base,
        yaml("integer", address),
        oasdiff ?? "oasdiff",
      );
      expect(findings.map((finding) => `${finding.id} ${finding.class}`)).toEqual([
        "response-property-type-changed breaking",
      ]);
      expect(notes).toHaveLength(1); // The oasdiff version.
    });

    it("keeps what it says about null beside a reference", async () => {
      const nullable = address.replace("{ allOf", "{ nullable: true, allOf");
      expect(await getBreaks(base, yaml("string", nullable))).toEqual(["response-property-became-nullable"]);
    });

    describe("of version 3.0 against one of version 3.1", () => {
      const use = ref("Address");
      const nullable = toYaml(toSpec("request", { nullable: true, allOf: [use] }));
      const newer = (side: Side, value: Schema) => toYaml(toSpec(side, value, { version: "3.1.0" }));

      it.each([
        ["an allOf", { nullable: true, allOf: [use] }],
        ["a oneOf", { nullable: true, oneOf: [use] }],
      ])("is equal when both allow null: %s", async (_, value) => {
        for (const side of ["request", "response"] as const) {
          const spec = newer(side, { oneOf: [use, { type: "null" }] });
          expect((await compare(toYaml(toSpec(side, value)), spec)).findings).toEqual([]);
        }
      });

      it("has a break when null is no longer allowed", async () => {
        expect(await getBreaks(nullable, newer("request", use))).toEqual([
          "request-property-became-not-nullable",
        ]);
      });
    });

    it("may use the word nullable for anything", async () => {
      const spec = (type: string, version?: string) => {
        const value = object({ nullable: { type, description: 'a "nullable": word' } }, ["nullable"]);
        return toYaml(toSpec("response", value, version === undefined ? {} : { version }));
      };
      expect((await compare(spec("string"), spec("string", "3.1.0"))).findings).toEqual([]);
      const { findings } = await compare(spec("string"), spec("integer"));
      expect(findings.map(({ message }) => message)).toEqual([expect.stringContaining("`value/nullable`")]);
    });

    it("shows the lines of a change inside a wrapped reference", async () => {
      const revision = base.replace("street: { type: string }", "street: { type: integer }");
      const { findings } = await compare(base, revision);
      expect(findings.map(({ evidence }) => evidence.map(({ line }) => line))).toEqual([[19, 19]]);
    });
  });
});
