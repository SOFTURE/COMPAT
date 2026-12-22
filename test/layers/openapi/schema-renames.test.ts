import { describe, expect, it } from "vitest";
import type { SchemaDocument } from "../../../src/layers/openapi/schema-document.js";
import { applyRenames, findRenames } from "../../../src/layers/openapi/schema-renames.js";

const document = (schemas: Record<string, unknown>): SchemaDocument => ({ components: { schemas } });
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const object = (properties: Record<string, unknown>) => ({ type: "object", properties });
const text = { type: "string" };

describe("findRenames", () => {
  it("pairs types of the same content, whatever they are documented as", () => {
    const base = document({ Dog: { ...object({ name: text }), description: "a dog" } });
    const revision = document({ DogDto: { ...object({ name: text }), description: "a pet" } });
    expect([...findRenames(base, revision)]).toEqual([["Dog", "DogDto"]]);
  });

  it("follows renamed types into the types that use them, and a type that uses itself", () => {
    const base = document({
      Owner: object({ dog: ref("Dog"), next: ref("Owner") }),
      Dog: object({ name: text }),
    });
    const revision = document({
      OwnerDto: object({ dog: ref("DogDto"), next: ref("OwnerDto") }),
      DogDto: object({ name: text }),
    });
    expect([...findRenames(base, revision)].sort()).toEqual([
      ["Dog", "DogDto"],
      ["Owner", "OwnerDto"],
    ]);
  });

  it("pairs types under one discriminator key although their content changed, also when the mapping holds plain names", () => {
    const pet = (name: string) => ({ discriminator: { propertyName: "kind", mapping: { dog: name } } });
    const base = document({ Pet: pet("Dog"), Dog: object({ name: text }) });
    const revision = document({ Pet: pet("DogDto"), DogDto: object({ size: text }) });
    const renames = findRenames(base, revision);
    expect([...renames]).toEqual([["Dog", "DogDto"]]);
    expect(applyRenames(base, renames).components.schemas.Pet).toEqual(pet("#/components/schemas/DogDto"));
  });

  it("does not guess between several types of the same content", () => {
    const base = document({ A: object({ name: text }) });
    const revision = document({ B: object({ name: text }), C: object({ name: text }) });
    expect(findRenames(base, revision).size).toBe(0);
  });

  it("does not take a property named description for documentation", () => {
    const base = document({ A: object({ description: text }) });
    const revision = document({ B: object({}) });
    expect(findRenames(base, revision).size).toBe(0);
  });
});
