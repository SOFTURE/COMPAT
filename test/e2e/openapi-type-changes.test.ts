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

    it("shows the lines of a change inside a wrapped reference", async () => {
      const revision = base.replace("street: { type: string }", "street: { type: integer }");
      const { findings } = await compare(base, revision);
      expect(findings.map(({ evidence }) => evidence.map(({ line }) => line))).toEqual([[19, 19]]);
    });
  });
});
