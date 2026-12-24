import { describe, expect, it } from "vitest";
import { findRealOasdiff, shouldSkipRealOasdiff } from "../helpers/oasdiff.js";
import { compareOpenapiSpecs } from "../helpers/run-openapi.js";

type Schema = Record<string, unknown>;
/** Property names to their schema; a name that ends with `!` is required. */
type Properties = Record<string, Schema>;
type Subtype = { name: string; key: string; own: Properties };
/** The types behind one endpoint: a base class and its derived classes, as the server's code has them. */
type Types = { base: string; shared: Properties; subtypes: Subtype[] };
type Side = "request" | "response";

const oasdiff = findRealOasdiff();
const text = { type: "string" };
const whole = { type: "integer" };
const toRef = (name: string) => `#/components/schemas/${name}`;
const ref = (name: string) => ({ $ref: toRef(name) });
const object = (properties: Properties, extra: Schema = {}): Schema => {
  const required = Object.keys(properties).flatMap((name) => (name.endsWith("!") ? [name.slice(0, -1)] : []));
  return {
    type: "object",
    ...(required.length > 0 ? { required } : {}),
    properties: Object.fromEntries(
      Object.entries(properties).map(([name, schema]) => [name.replace("!", ""), schema]),
    ),
    ...extra,
  };
};

const types = (change: Partial<Types> = {}): Types => ({
  base: "Payment",
  shared: { "id!": text },
  subtypes: [card(), transfer()],
  ...change,
});
const card = (change: Partial<Subtype> = {}): Subtype => ({
  name: "Card",
  key: "card",
  own: { "amount!": whole, "last4!": text },
  ...change,
});
const transfer = (change: Partial<Subtype> = {}): Subtype => ({
  name: "Transfer",
  key: "transfer",
  own: { "amount!": whole, iban: text },
  ...change,
});
const voucher: Subtype = { name: "Voucher", key: "voucher", own: { "amount!": whole, code: text } };

const getDiscriminator = (keyed: { key: string; name: string }[]) => ({
  propertyName: "kind",
  mapping: Object.fromEntries(keyed.map(({ key, name }) => [key, toRef(name)])),
});

type SpecParts = { use: Schema; schemas: Record<string, Schema>; document?: Schema };
type Shape = (types: Types) => SpecParts;

/** Derived classes that inherit from the base class, whose schema gets `extra`. */
function inheriting({ base, shared, subtypes }: Types, extra: Schema = {}): Record<string, Schema> {
  return {
    [base]: object({ "kind!": text, ...shared }, extra),
    ...Object.fromEntries(subtypes.map(({ name, own }) => [name, { allOf: [ref(base), object(own)] }])),
  };
}

const flat = ({ shared, subtypes }: Types): Record<string, Schema> =>
  Object.fromEntries(subtypes.map(({ name, own }) => [name, object({ "kind!": text, ...shared, ...own })]));

/** The ways a spec writes the same types. */
const SHAPES = {
  "a base type with a discriminator mapping": (given) => ({
    use: ref(given.base),
    schemas: inheriting(given, { "x-abstract": true, discriminator: getDiscriminator(given.subtypes) }),
  }),
  "a oneOf of types": (given) => ({
    use: { oneOf: given.subtypes.map(({ name }) => ref(name)) },
    schemas: flat(given),
  }),
  "a oneOf with a discriminator": (given) => ({
    use: {
      oneOf: given.subtypes.map(({ name }) => ref(name)),
      discriminator: getDiscriminator(given.subtypes),
    },
    schemas: flat(given),
  }),
  "a oneOf of types that inherit from a mapping base type": (given) => ({
    use: {
      oneOf: given.subtypes.map(({ name }) => ref(name)),
      discriminator: getDiscriminator(given.subtypes),
    },
    schemas: {
      ...inheriting(given, { discriminator: getDiscriminator(given.subtypes) }),
      ...Object.fromEntries(
        given.subtypes.map(({ name, own }) => [
          name,
          { ...object(own, { additionalProperties: false }), allOf: [ref(given.base)] },
        ]),
      ),
    },
  }),
  "a base type that lists its types in a oneOf": (given) => ({
    use: ref(given.base),
    schemas: inheriting(given, {
      oneOf: given.subtypes.map(({ name }) => ref(name)),
      discriminator: getDiscriminator(given.subtypes),
    }),
  }),
  "a base type that its own mapping names": (given) => ({
    use: ref(given.base),
    schemas: inheriting(given, {
      discriminator: getDiscriminator([{ key: "payment", name: given.base }, ...given.subtypes]),
    }),
  }),
  "a base class that NSwag does not mark as abstract": (given) => ({
    use: ref(given.base),
    schemas: inheriting(given, { discriminator: getDiscriminator(given.subtypes) }),
    document: { "x-generator": "NSwag v14.0.3.0 (NJsonSchema v11.0.0.0 (Newtonsoft.Json v13.0.0.0))" },
  }),
  "a base type without a required discriminator": (given) => ({
    use: ref(given.base),
    schemas: {
      ...inheriting(given),
      [given.base]: object(
        { kind: text, ...given.shared },
        { discriminator: getDiscriminator(given.subtypes) },
      ),
    },
  }),
  "one derived type": (given) => ({ use: ref("Card"), schemas: inheriting(given) }),
} satisfies Record<string, Shape>;

type ShapeName = keyof typeof SHAPES;

/** The types nested in an array and in a nullable property, where the specs of real APIs have them. */
const nest = (use: Schema): Schema =>
  object({ list: { type: "array", items: use }, one: { nullable: true, allOf: [use] } });

function toSpec(shape: ShapeName, given: Types, side: Side): Schema {
  const { use, schemas, document } = (SHAPES[shape] as Shape)(given);
  const content = { "application/json": { schema: nest(use) } };
  const operation = {
    ...(side === "request" ? { requestBody: { required: true, content } } : {}),
    responses: { "200": { description: "ok", ...(side === "response" ? { content } : {}) } },
  };
  return {
    openapi: "3.0.3",
    ...document,
    info: { title: "t", version: "1" },
    paths: { "/payments": { post: operation } },
    components: { schemas },
  };
}

const MAPPING = "a base type with a discriminator mapping";
const KEYED: ShapeName[] = [
  MAPPING,
  "a oneOf with a discriminator",
  "a oneOf of types that inherit from a mapping base type",
  "a base type that lists its types in a oneOf",
];

describe.skipIf(shouldSkipRealOasdiff(oasdiff))("openapi layer on composed types with real oasdiff", () => {
  const compare = async (shape: ShapeName, side: Side, base: Types, revision: Types) =>
    compareOpenapiSpecs(toSpec(shape, base, side), toSpec(shape, revision, side), oasdiff ?? "oasdiff");
  const getBreaks = async (shape: ShapeName, side: Side, base: Types, revision: Types) => {
    const { findings } = await compare(shape, side, base, revision);
    return [...new Set(findings.filter((finding) => finding.class === "breaking").map(({ id }) => id))];
  };

  describe("a derived type that got another name", () => {
    const renamed = (own?: Properties) =>
      types({ subtypes: [card({ name: "CardPayment", ...(own ? { own } : {}) }), transfer()] });

    it.each([...KEYED, "a oneOf of types"] as const)("is no break in %s", async (shape) => {
      expect(await getBreaks(shape, "request", types(), renamed())).toEqual([]);
      expect(await getBreaks(shape, "response", types(), renamed())).toEqual([]);
    });

    it.each(KEYED)("does not hide the change of a property in %s", async (shape) => {
      const revision = renamed({ "amount!": whole, "last4!": whole });
      expect(await getBreaks(shape, "request", types(), revision)).toContain("request-property-type-changed");
      expect(await getBreaks(shape, "response", types(), revision)).toContain(
        "response-property-type-changed",
      );
    });

    it("stays a break without a key when its content changed too, since nothing tells that it is the same type", async () => {
      const revision = renamed({ "amount!": whole, "last4!": whole });
      expect(await getBreaks("a oneOf of types", "request", types(), revision)).toEqual([
        "request-property-one-of-removed",
      ]);
    });
  });

  describe("a required property that moved between the base class and all derived ones", () => {
    const above = types({
      shared: { "id!": text, "amount!": whole },
      subtypes: [card({ own: { "last4!": text } }), transfer({ own: { iban: text } })],
    });
    const below = types();
    const SENDABLE: ShapeName[] = [
      "a base type that its own mapping names",
      "a base class that NSwag does not mark as abstract",
      "a base type without a required discriminator",
    ];

    it.each([...KEYED, "one derived type"] as const)("is no break in %s", async (shape) => {
      for (const side of ["request", "response"] as const) {
        expect(await getBreaks(shape, side, below, above)).toEqual([]);
        expect(await getBreaks(shape, side, above, below)).toEqual([]);
      }
    });

    it.each(SENDABLE)("breaks a client that uses the base class itself in %s", async (shape) => {
      expect(await getBreaks(shape, "request", below, above)).toEqual(["new-required-request-property"]);
      expect(await getBreaks(shape, "response", above, below)).toEqual([
        "response-required-property-removed",
      ]);
      expect(await getBreaks(shape, "request", above, below)).toEqual([]);
      expect(await getBreaks(shape, "response", below, above)).toEqual([]);
    });

    it("is a break when one derived type does not get it", async () => {
      const partly = types({ subtypes: [card(), transfer({ own: { iban: text } })] });
      expect(await getBreaks(MAPPING, "response", above, partly)).toEqual([
        "response-required-property-removed",
      ]);
      expect(await getBreaks(MAPPING, "request", partly, above)).toEqual(["new-required-request-property"]);
    });

    it("is a break when its type changes on the way", async () => {
      const retyped = types({ ...above, shared: { "id!": text, "amount!": text } });
      expect(await getBreaks(MAPPING, "request", below, retyped)).toEqual(["request-property-type-changed"]);
      expect(await getBreaks(MAPPING, "response", below, retyped)).toEqual([
        "response-property-type-changed",
      ]);
    });
  });

  it.each([
    ["a new required property", { "id!": text, "note!": text }, "request", "new-required-request-property"],
    ["another type", { "id!": whole }, "response", "response-property-type-changed"],
    [
      "a property that is nullable now",
      { "id!": { ...text, nullable: true } },
      "response",
      "response-property-became-nullable",
    ],
    ["a removed value", { "id!": { ...text, enum: ["a"] } }, "request", "request-property-became-enum"],
  ] as const)("keeps %s of the base class a break", async (_, shared, side, id) => {
    expect(await getBreaks(MAPPING, side, types(), types({ shared }))).toEqual([id]);
  });

  it.each(KEYED)("reports another discriminator key for the same type as a break in %s", async (shape) => {
    const revision = types({ subtypes: [card({ key: "creditCard" }), transfer()] });
    expect(await getBreaks(shape, "request", types(), revision)).toEqual(["request-property-one-of-removed"]);
    expect(await getBreaks(shape, "response", types(), revision)).toEqual(["response-property-one-of-added"]);
  });

  it("reports a change of a type that only an endpoint of an intermediate class returns", async () => {
    const at = (last4: Schema): Schema => ({
      ...toSpec(MAPPING, types(), "response"),
      paths: {
        "/cards": {
          get: {
            responses: {
              "200": { description: "ok", content: { "application/json": { schema: ref("AnyCard") } } },
            },
          },
        },
      },
      components: {
        schemas: {
          ...inheriting(types(), { discriminator: getDiscriminator(types().subtypes) }),
          AnyCard: { allOf: [ref("Payment"), object({ brand: text })] },
          Card: { allOf: [ref("AnyCard"), object({ "last4!": last4 })] },
        },
      },
    });
    const { findings } = await compareOpenapiSpecs(at(text), at(whole), oasdiff ?? "oasdiff");
    expect(findings.map((finding) => `${finding.id} ${finding.class}`)).toEqual([
      "response-property-type-changed breaking",
    ]);
  });

  it("rates a type that is new in a response by who lists it", async () => {
    const revision = types({ subtypes: [card(), transfer(), voucher] });
    expect(await getBreaks(MAPPING, "response", types(), revision)).toEqual([]);
    expect(await getBreaks("a oneOf with a discriminator", "response", types(), revision)).toEqual([
      "response-property-one-of-added",
    ]);
  });

  it("compares the derived types of a base type that got another name and another property", async () => {
    const renamed = { base: "PaymentDto", shared: { "id!": text, note: text } };
    const retyped = card({ own: { "amount!": whole, "last4!": whole } });
    const revision = types({ ...renamed, subtypes: [retyped, transfer()] });
    expect(await getBreaks(MAPPING, "request", types(), types(renamed))).toEqual([]);
    expect(await getBreaks(MAPPING, "request", types(), revision)).toContain("request-property-type-changed");
  });

  it("names a base type whose derived types only one spec lists", async () => {
    const plain = { ...toSpec(MAPPING, types(), "request"), components: { schemas: inheriting(types()) } };
    const mapped = toSpec(MAPPING, types(), "request");
    const getNotes = async (base: Schema, revision: Schema) =>
      (await compareOpenapiSpecs(base, revision, oasdiff ?? "oasdiff")).notes.slice(1);
    const note = 'API "api": types derived from Payment were not compared: only one spec names them';
    expect(await getNotes(plain, mapped)).toEqual([note]);
    expect(await getNotes(mapped, plain)).toEqual([note]);
    expect(await getNotes(mapped, mapped)).toEqual([]);
  });

  it("takes a type that is new in a recursive hierarchy for an ordinary extension", async () => {
    const tree = (subtypes: Subtype[]) =>
      types({
        subtypes: subtypes.map((subtype) => ({
          ...subtype,
          own: { ...subtype.own, parts: { type: "array", items: ref("Payment") } },
        })),
      });
    const revision = tree([card(), transfer(), voucher]);
    expect(await getBreaks(MAPPING, "response", tree([card(), transfer()]), revision)).toEqual([]);
  });

  it("lists a change once when a oneOf and a mapping name the same type", async () => {
    const revision = types({ subtypes: [card({ own: { "amount!": whole, "last4!": whole } }), transfer()] });
    const { findings } = await compare(
      "a oneOf of types that inherit from a mapping base type",
      "request",
      types(),
      revision,
    );
    const messages = findings.map(({ message }) => message);
    // oasdiff names the type once, with every place that uses it: the list and the single property.
    expect(messages).toEqual([
      "the `list/items/oneOf[#/components/schemas/Card]/last4` request property `type` changed from `string` to `integer` (shared schema: `Card`, also at `one/oneOf[#/components/schemas/Card]/last4`)",
    ]);
  });
});
