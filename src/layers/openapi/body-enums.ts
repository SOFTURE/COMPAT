import type { OasdiffChange } from "./oasdiff.js";
import type { Both } from "./pair-types.js";
import { getRefName, isRecord, type Schema, type SchemaDocument } from "./schema-document.js";

/** Lets oasdiff compare the values of an enum that is the whole body of a response; it has a check only for properties. */
export type BodyEnums = {
  /** The media types of a response, with the values of each body that is an enum repeated as a property of that body. */
  repeatValues(content: Schema, components: Schema): Schema;
  /** A change as the report shows it, or `undefined` for one that is only about the repeated values. */
  readChange(change: OasdiffChange): OasdiffChange | undefined;
};

const PROPERTY = "whole-body";
const PROPERTY_VALUE_ADDED = "response-property-enum-value-added";
const BODY_VALUE_ADDED = "response-body-enum-value-added";
/** oasdiff names the media type when a response has several; one new value is one finding all the same. */
const MEDIA_TYPE = / \(media type: [^()]*\)$/;

export function createBodyEnums(documents: Both<SchemaDocument>): BodyEnums {
  const written = documents.map((document) => JSON.stringify(document)).join("\n");
  let property = PROPERTY;
  // The same name in every run, because an ignore file of oasdiff has to say it; only never one the specs use.
  while (written.includes(property)) property += "_";
  const quoted = `\`${property}\``;

  const repeatInBody = (body: unknown, components: Schema): unknown => {
    const type = components[getRefName(isRecord(body) ? body.schema : undefined) ?? ""];
    if (!isRecord(body) || !isRecord(type) || !Array.isArray(type.enum)) return body;
    // A copy in place: the component may be the type of a property or a parameter too.
    const values = { type: type.type, enum: type.enum };
    return { ...body, schema: { ...type, properties: { [property]: values } } };
  };

  return {
    repeatValues: (content, components) =>
      Object.fromEntries(
        Object.entries(content).map(([mediaType, body]) => [mediaType, repeatInBody(body, components)]),
      ),
    readChange(change) {
      if (!change.text.includes(property)) return change;
      if (change.id !== PROPERTY_VALUE_ADDED) return undefined;
      const text = change.text
        .replace(MEDIA_TYPE, "")
        .replace(`the ${quoted} response property`, "the response body")
        // A text in another language (`--lang`).
        .replace(quoted, "`body`")
        // oasdiff writes a number with decimals; a string of the specs stays as it is.
        .replace(/`(-?\d+)\.00`/, (value, whole) =>
          written.includes(value.replaceAll("`", '"')) ? value : `\`${whole}\``,
        );
      return { ...change, id: BODY_VALUE_ADDED, text };
    },
  };
}
