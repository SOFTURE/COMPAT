import { type EnumDeclaration, parseEnums } from "../persisted-enums/parse-enums.js";
import { CSHARP_NAME, CSHARP_NAME_PART, type Token, tokenize } from "../persisted-enums/tokenize.js";
import { getLineAt } from "../text.js";
import type { Using } from "./resolve-types.js";

const CONTRACT_KINDS = ["class", "record", "record struct", "struct", "interface"] as const;

export type ContractKind = (typeof CONTRACT_KINDS)[number];

export type ContractProperty = {
  /** The C# member name. */
  name: string;
  /** The name on the wire: `[JsonPropertyName("x")]`, else the member name. */
  wireName: string;
  /** Normalized type text: no trivia, `global::` and `System.` qualifiers dropped, `Nullable<T>` as `T?`. */
  type: string;
  /** The type with the full name of every type the sources declare; set by `buildContractIndex`. */
  fullType?: string;
  /** An initializer (`= x`) or a positional parameter default. */
  hasDefault: boolean;
  /** Declared `required` or `[JsonRequired]`: a message without it fails to deserialize. */
  isRequired: boolean;
  /** A positional parameter: no member of its own where a base class declares one of the name that is not abstract. */
  isParameter?: true;
  isAbstract?: true;
  line: number;
};

export type ContractType = {
  /** `Namespace.Outer+Inner`, generic arity as `` `N ``, as in a MassTransit message URN. */
  fullName: string;
  namespace: string;
  /** The `using` directives of the file that reach the declaration. */
  usings: Using[];
  /** The name without namespace and enclosing types, with arity: `Envelope`1`. */
  simpleName: string;
  kind: ContractKind;
  line: number;
  isPartial: boolean;
  /** `[MessageUrn("...")]` without a leading `urn:message:`: replaces the URN derived from the full name. */
  urn: string | null;
  /** `[EntityName("...")]`: the exchange or topic the message is published to. */
  entityName: string | null;
  /** Names of the type parameters: `T` of `Envelope<T>`. */
  typeParameters: string[];
  /** Base types and interfaces, normalized like property types. */
  baseTypes: string[];
  properties: ContractProperty[];
  /** Members that are declared but not on the wire under their own name; they hide what a base type declares. */
  offWire: OffWireMembers;
};

export type OffWireMembers = {
  /** `[JsonIgnore]` members, and computed ones (`=>`) that `[JsonPropertyName]` gives another name. */
  names: string[];
  /** `Id` of `Guid IEvent.Id { get; }`: it stands for the member of the interface, so no public one does. */
  explicit: string[];
  /** Public computed members (`=>`), with their types. */
  computed: { name: string; type: string }[];
  /** Of `names`, positional parameters. */
  parameters: string[];
};

export type ContractEnum = { fullName: string; declaration: EnumDeclaration };

/** A declaration the parser found but could not read; its contract cannot be compared. */
export type ContractFailure = { name: string; line: number; error: string };

export type ParsedContracts = {
  /** Public, non-static classes, records, structs and interfaces, nested ones included. */
  types: ContractType[];
  /** Public enums. */
  enums: ContractEnum[];
  /** The `global using` directives, which reach every file of the project. */
  globalUsings: Using[];
  failures: ContractFailure[];
};

/** What the members of a type body and the positional parameters of a record give. */
type MemberSink = { properties: ContractProperty[]; offWire: OffWireMembers; errors: string[] };

type Scope = {
  namespace: string;
  usings: Using[];
  /** The enclosing type, or `null` at namespace level. */
  outer: { fullName: string; kind: ContractKind | "enum"; isPublic: boolean } | null;
};

const MODIFIERS = new Set([
  "public",
  "private",
  "protected",
  "internal",
  "file",
  "static",
  "readonly",
  "sealed",
  "abstract",
  "virtual",
  "override",
  "new",
  "partial",
  "required",
  "const",
  "volatile",
  "unsafe",
  "extern",
  "async",
  "fixed",
  "ref",
  "scoped",
]);
const PARAMETER_MODIFIERS = new Set(["this", "params", "in", "ref", "out", "scoped", "readonly"]);
const SKIPPED_MEMBER_KEYWORDS = new Set(["delegate", "event", "operator", "implicit", "explicit"]);
const TYPE_KEYWORDS = new Set(["class", "struct", "interface", "record", "enum"]);
const SYSTEM_ALIASES: Record<string, string> = {
  String: "string",
  Object: "object",
  Boolean: "bool",
  Byte: "byte",
  SByte: "sbyte",
  Char: "char",
  Decimal: "decimal",
  Double: "double",
  Single: "float",
  Int16: "short",
  Int32: "int",
  Int64: "long",
  UInt16: "ushort",
  UInt32: "uint",
  UInt64: "ulong",
};
const OPENERS: Record<string, string> = { "(": ")", "[": "]", "{": "}" };

/**
 * A declaration-looking line (`public sealed record Foo`, `enum Bar`), comments excluded. Any such
 * name the parser did not walk past means a lost declaration, which must fail, never read as absent.
 */
const DECLARATION_LINE = new RegExp(
  `${/^[ \t]*(?:\[[^\]\n]*\][ \t]*)*(?:(?:public|internal|private|protected|file|static|sealed|abstract|partial|readonly|ref|unsafe|new)[ \t]+)*(?:record[ \t]+(?:class|struct)|record|class|struct|interface|enum)[ \t]+@?/.source}(${CSHARP_NAME})`,
  "gm",
);
/** The end of a type, after which the name of a tuple element needs a blank. */
const TYPE_END = new RegExp(`[${CSHARP_NAME_PART}?>\\]]$`);

/** Finds the contract types and enums declared in one C# file. Pure; never throws. */
export function parseContracts(text: string): ParsedContracts {
  const comments: [number, number][] = [];
  const tokens = tokenize(text, "csharp", (start, end) => comments.push([start, end]));
  const isInComment = (offset: number) => comments.some(([start, end]) => offset >= start && offset < end);
  const enums = parseEnums(text, "csharp");
  const result: ParsedContracts = { types: [], enums: [], globalUsings: [], failures: [] };
  /** Every declared name the walk reached, public or not, for the safety net. */
  const walked = new Set<string>();

  const fail = (name: string, line: number, error: string) =>
    result.failures.push({ name, line, error: `"${name}" at line ${line} ${error}` });

  walkMembers(0, tokens.length, { namespace: "", usings: [], outer: null }, null);
  // A commented-out declaration is none; one inside a string or after a lost literal still counts (fail closed).
  for (const match of text.matchAll(DECLARATION_LINE)) {
    const name = match[1] as string;
    if (isInComment(match.index + match[0].length - 1)) continue;
    if (walked.has(name)) continue;
    walked.add(name);
    const line = getLineAt(text, match.index + match[0].length - name.length);
    fail(name, line, "was not recognised by the parser");
  }
  return result;

  /**
   * Walks the members of a namespace (`sink` is `null`) or of a type body (`sink` collects its
   * properties and errors) between `start` and `end` (exclusive). Returns `true` when parsing had to
   * stop at unbalanced brackets; nothing after them can be trusted.
   */
  function walkMembers(start: number, end: number, scope: Scope, sink: MemberSink | null): boolean {
    let namespace = scope.namespace;
    const usings = [...scope.usings];
    let index = start;
    while (index < end) {
      const token = tokens[index] as Token;
      if (token.kind === "directive") {
        if (sink !== null) sink.errors.push(`has a #${token.text} at line ${token.line}`);
        index++;
        continue;
      }
      const isGlobal = token.text === "global" && tokens[index + 1]?.text === "using";
      if (scope.outer === null && token.kind === "identifier" && (isGlobal || token.text === "using")) {
        const directive = readUsing(isGlobal ? index + 2 : index + 1, end);
        if (directive !== undefined) {
          if (isGlobal) result.globalUsings.push({ scope: namespace, ...directive, isGlobal: true });
          else usings.push({ scope: namespace, ...directive });
        }
      }
      if (scope.outer === null && token.kind === "identifier" && token.text === "namespace") {
        const nameEnd = findNameEnd(index + 1, end);
        const name = joinText(tokens.slice(index + 1, nameEnd));
        const qualified = namespace === "" ? name : `${namespace}.${name}`;
        const next = tokens[nameEnd];
        if (next?.text === ";") {
          namespace = qualified;
          index = nameEnd + 1;
          continue;
        }
        if (next?.text === "{") {
          const close = findClose(nameEnd, end);
          if (close === null) return stop(token);
          if (walkMembers(nameEnd + 1, close, { namespace: qualified, usings, outer: null }, null))
            return true;
          index = close + 1;
          continue;
        }
        index = nameEnd;
        continue;
      }
      if (scope.outer === null && token.text === "[" && tokens[index + 2]?.text === ":") {
        // A global attribute such as `[assembly: InternalsVisibleTo("x")]`.
        const close = findClose(index, end);
        if (close === null) return stop(token);
        index = close + 1;
        continue;
      }
      const memberEnd = findMemberEnd(index, end);
      if (memberEnd === null) return stop(token);
      const stopped = readMember(index, memberEnd, { namespace, usings, outer: scope.outer }, sink);
      if (stopped) return true;
      index = memberEnd;
    }
    return false;
  }

  /**
   * `Acme.Common;` or an alias of any type (`Event = Acme.Common.IEvent;`, `Lines = List<Acme.Line>;`) at `start`;
   * `undefined` for `using static` and a statement.
   */
  function readUsing(start: number, end: number): Omit<Using, "scope"> | undefined {
    if (tokens[start + 1]?.text === "=") {
      const typeStart = tokens[start + 2]?.text === "unsafe" ? start + 3 : start + 2;
      const typeEnd = skipType(typeStart, end);
      if (typeEnd === null || tokens[typeEnd]?.text !== ";") return undefined;
      return {
        target: formatType(tokens.slice(typeStart, typeEnd)),
        alias: (tokens[start] as Token).text,
      };
    }
    let from = start;
    if (tokens[from]?.text === "global" && tokens[from + 1]?.text === "::") from += 2;
    const to = findNameEnd(from, end);
    const target = joinText(tokens.slice(from, to));
    // `using static Acme.Names;` reads as two names without a dot between them.
    if (tokens[to]?.text !== ";" || (to - from) % 2 === 0) return undefined;
    return { target };
  }

  function stop(token: Token): boolean {
    result.failures.push({
      name: "(file)",
      line: token.line,
      error: `unbalanced brackets after line ${token.line}; the rest of the file cannot be read`,
    });
    return true;
  }

  /** End (exclusive) of the member starting at `start`, or `null` when a block is never closed. */
  function findMemberEnd(start: number, end: number): number | null {
    let isAssigned = false;
    let index = start;
    while (index < end) {
      const token = tokens[index] as Token;
      if (token.kind === "directive") return index === start ? index + 1 : index;
      if (token.kind === "punctuation") {
        if (token.text === ";") return index + 1;
        if (token.text === "=" || token.text === "=>") isAssigned = true;
        if (token.text === "(" || token.text === "[") {
          const close = findClose(index, end);
          if (close === null) return null;
          index = close + 1;
          continue;
        }
        if (token.text === "{") {
          const close = findClose(index, end);
          if (close === null) return null;
          // A block ends the member unless it is part of an initializer or a property with one.
          if (!isAssigned && tokens[close + 1]?.text !== "=") return close + 1;
          index = close + 1;
          continue;
        }
        if (token.text === "}") return index + 1;
      }
      index++;
    }
    return end;
  }

  /** Index of the bracket closing the one at `open`, or `null`. Nested brackets of any kind are skipped. */
  function findClose(open: number, end: number): number | null {
    const stack: string[] = [];
    for (let index = open; index < end; index++) {
      const token = tokens[index] as Token;
      if (token.kind !== "punctuation") continue;
      const closer = OPENERS[token.text];
      if (closer !== undefined) {
        stack.push(closer);
        continue;
      }
      if (token.text === ")" || token.text === "]" || token.text === "}") {
        if (stack.pop() !== token.text) return null;
        if (stack.length === 0) return index;
      }
    }
    return null;
  }

  function findNameEnd(start: number, end: number): number {
    let index = start;
    while (index < end && (tokens[index]?.kind === "identifier" || tokens[index]?.text === ".")) index++;
    return index;
  }

  /** Reads one member; returns `true` when parsing must stop. */
  function readMember(start: number, end: number, scope: Scope, sink: MemberSink | null): boolean {
    const attributes: Token[][] = [];
    let index = skipAttributes(start, end, attributes);
    const modifiers = new Set<string>();
    while (
      index < end &&
      tokens[index]?.kind === "identifier" &&
      MODIFIERS.has(tokens[index]?.text as string)
    ) {
      // `ref struct` is a type, `ref int X` a member; both just carry the modifier.
      modifiers.add((tokens[index] as Token).text);
      index++;
    }
    const head = tokens[index];
    if (head === undefined || index >= end) return false;
    if (
      head.kind === "identifier" &&
      TYPE_KEYWORDS.has(head.text) &&
      tokens[index + 1]?.kind === "identifier"
    ) {
      return readType({ start: index, end, scope, modifiers, attributes });
    }
    if (sink === null) return false;
    if (head.kind === "punctuation" && (head.text === ";" || head.text === "~")) return false;
    if (head.kind === "identifier" && SKIPPED_MEMBER_KEYWORDS.has(head.text)) return false;
    if (modifiers.has("const")) return false;
    const isInterface = scope.outer?.kind === "interface";
    const isPublic =
      modifiers.has("public") ||
      (isInterface && !modifiers.has("private") && !modifiers.has("protected") && !modifiers.has("internal"));
    const typeEnd = skipType(index, end);
    const nameToken = typeEnd === null ? undefined : tokens[typeEnd];
    const unreadable = () => {
      if (isPublic) sink.errors.push(`has an unreadable member at line ${head.line}`);
      return false;
    };
    if (typeEnd === null || nameToken === undefined) return unreadable();
    // A constructor: the "type" was the name and a parameter list follows.
    if (nameToken.text === "(") return false;
    if (nameToken.kind !== "identifier") return unreadable();
    if (nameToken.text === "this" || nameToken.text === "operator") return false;
    const after = tokens[typeEnd + 1];
    // A method or a generic method.
    if (after?.text === "(") return false;
    if (after?.text === "." || after?.text === "<") {
      const explicit = findExplicitMember(typeEnd, end);
      if (explicit !== undefined) sink.offWire.explicit.push(explicit);
      return false;
    }
    if (after?.text === "=>" && isPublic && !modifiers.has("static")) {
      sink.offWire.computed.push({ name: nameToken.text, type: formatType(tokens.slice(index, typeEnd)) });
      const wire = readWireAttributes(attributes, false);
      if (wire.isIgnored || (wire.name !== null && wire.name !== nameToken.text)) {
        sink.offWire.names.push(nameToken.text);
      }
    }
    // A field or an expression-bodied (computed) property: no wire data.
    if (after?.text === ";" || after?.text === "=" || after?.text === "," || after?.text === "=>")
      return false;
    if (after?.text !== "{") return unreadable();
    if (!isPublic || modifiers.has("static")) return false;
    const close = findClose(typeEnd + 1, end);
    if (close === null) return unreadable();
    const accessors = tokens.slice(typeEnd + 2, close);
    // A set-only property, or one whose getter is not public, is never serialized.
    const getter = accessors.findIndex((token) => token.kind === "identifier" && token.text === "get");
    const getterModifier = accessors[getter - 1];
    if (getter === -1) return false;
    if (getterModifier?.kind === "identifier" && MODIFIERS.has(getterModifier.text)) return false;
    const wire = readWireAttributes(attributes, false);
    if (wire.error !== null) {
      sink.errors.push(`property "${nameToken.text}" at line ${nameToken.line} ${wire.error}`);
      return false;
    }
    if (wire.isIgnored) {
      sink.offWire.names.push(nameToken.text);
      // The body declares the member, so the record generates none for a positional parameter of that name.
      sink.properties = sink.properties.filter(({ name }) => name !== nameToken.text);
      return false;
    }
    const hasInitializer = tokens[close + 1]?.text === "=";
    sink.properties.push({
      name: nameToken.text,
      wireName: wire.name ?? nameToken.text,
      type: formatType(tokens.slice(index, typeEnd)),
      hasDefault: hasInitializer && isRealDefault(tokens.slice(close + 2, end).filter((t) => t.text !== ";")),
      isRequired: modifiers.has("required") || wire.isRequired,
      ...(modifiers.has("abstract") ? { isAbstract: true as const } : {}),
      line: nameToken.line,
    });
    return false;
  }

  /** `Id` of the property `IEvent.Id` or `IEvent<T>.Id` named at `start`; `undefined` for a method. */
  function findExplicitMember(start: number, end: number): string | undefined {
    let index = start + 1;
    for (;;) {
      if (tokens[index]?.text === "<") index = (skipAngles(index, end) ?? end) + 1;
      if (tokens[index]?.text !== "." || index + 1 >= end) break;
      index += 2;
    }
    const isProperty = ["{", "=>"].includes(tokens[index]?.text ?? "") && tokens[index - 2]?.text === ".";
    return isProperty ? tokens[index - 1]?.text : undefined;
  }

  /** Reads a type declaration whose keyword is at `start`; returns `true` when parsing must stop. */
  function readType({ start, end, scope, modifiers, attributes }: TypeHead): boolean {
    const keyword = tokens[start] as Token;
    let index = start + 1;
    let kind: ContractKind | "enum" = keyword.text as ContractKind | "enum";
    if (keyword.text === "record" && (tokens[index]?.text === "class" || tokens[index]?.text === "struct")) {
      kind = tokens[index]?.text === "struct" ? "record struct" : "record";
      index++;
    }
    const nameToken = tokens[index] as Token;
    walked.add(nameToken.text);
    index++;
    let typeParameters: string[] = [];
    if (tokens[index]?.text === "<") {
      const close = skipAngles(index, end);
      if (close === null) {
        fail(nameToken.text, keyword.line, "has an unclosed type parameter list");
        return false;
      }
      typeParameters = splitTopLevel(index + 1, close).map(([, last]) => (tokens[last - 1] as Token).text);
      index = close + 1;
    }
    const arity = typeParameters.length;
    const simpleName = arity > 0 ? `${nameToken.text}\`${arity}` : nameToken.text;
    const isNested = scope.outer !== null;
    const isPublic =
      (scope.outer === null || scope.outer.isPublic) &&
      (modifiers.has("public") ||
        (scope.outer?.kind === "interface" &&
          !modifiers.has("private") &&
          !modifiers.has("protected") &&
          !modifiers.has("internal")));
    const fullName = isNested
      ? `${scope.outer?.fullName}+${simpleName}`
      : scope.namespace === ""
        ? simpleName
        : `${scope.namespace}.${simpleName}`;

    if (kind === "enum") {
      if (!isPublic) return false;
      const declaration = enums.declarations.find(
        (candidate) => candidate.name === nameToken.text && candidate.line === keyword.line,
      );
      if (declaration !== undefined) {
        result.enums.push({ fullName, declaration });
        return false;
      }
      const failure = enums.failures.find(
        (candidate) => candidate.name === nameToken.text && candidate.line === keyword.line,
      );
      result.failures.push({
        name: nameToken.text,
        line: keyword.line,
        error:
          failure?.error ??
          `enum "${nameToken.text}" at line ${keyword.line} was not recognised by the parser`,
      });
      return false;
    }

    const parameters: { start: number; end: number } | null =
      tokens[index]?.text === "(" ? { start: index, end: findClose(index, end) ?? -1 } : null;
    if (parameters !== null) {
      if (parameters.end === -1) {
        fail(fullName, keyword.line, "has an unclosed parameter list");
        return true;
      }
      index = parameters.end + 1;
    }
    const baseTypes: string[] = [];
    if (tokens[index]?.text === ":") {
      index++;
      let baseStart = index;
      while (index < end) {
        const token = tokens[index] as Token;
        if (
          token.text === "{" ||
          token.text === ";" ||
          (token.kind === "identifier" && token.text === "where")
        )
          break;
        if (token.text === "<") {
          index = (skipAngles(index, end) ?? end - 1) + 1;
          continue;
        }
        if (token.text === "(") {
          // Arguments passed to the base record's constructor: `: Base(Id)`.
          const close = findClose(index, end) ?? end - 1;
          baseTypes.push(formatType(tokens.slice(baseStart, index)));
          baseStart = -1;
          index = close + 1;
          continue;
        }
        if (token.text === ",") {
          if (baseStart !== -1) baseTypes.push(formatType(tokens.slice(baseStart, index)));
          baseStart = index + 1;
        }
        index++;
      }
      if (baseStart !== -1 && baseStart < index) baseTypes.push(formatType(tokens.slice(baseStart, index)));
    }
    while (index < end && tokens[index]?.text !== "{" && tokens[index]?.text !== ";") index++;

    const sink: MemberSink = {
      properties: [],
      offWire: { names: [], explicit: [], computed: [], parameters: [] },
      errors: [],
    };
    const isRecord = kind === "record" || kind === "record struct";
    if (parameters !== null && isRecord) {
      readPositionalParameters(parameters.start + 1, parameters.end, sink);
    }
    if (tokens[index]?.text === "{") {
      const close = findClose(index, end);
      if (close === null) {
        fail(fullName, keyword.line, "has no closing brace");
        return true;
      }
      const inner: Scope = { ...scope, outer: { fullName, kind, isPublic } };
      if (walkMembers(index + 1, close, inner, sink)) return true;
    } else if (tokens[index]?.text !== ";") {
      if (isPublic) fail(fullName, keyword.line, "has no body");
      return false;
    }
    if (!isPublic || modifiers.has("static")) return false;
    const identity = readIdentityAttributes(attributes);
    if (identity.error !== null) sink.errors.push(identity.error);
    if (sink.errors.length > 0) {
      fail(fullName, keyword.line, sink.errors.join("; "));
      return false;
    }
    // A body property declared with the name of a positional parameter replaces the generated one.
    const byName = new Map<string, ContractProperty>();
    for (const property of sink.properties) byName.set(property.name, property);
    result.types.push({
      fullName,
      simpleName,
      namespace: scope.namespace,
      usings: scope.usings,
      kind,
      line: keyword.line,
      isPartial: modifiers.has("partial"),
      urn: identity.urn,
      entityName: identity.entityName,
      typeParameters,
      baseTypes,
      properties: [...byName.values()],
      offWire: {
        ...sink.offWire,
        names: sink.offWire.names.filter((name) => !byName.has(name)),
        parameters: sink.offWire.parameters.filter((name) => !byName.has(name)),
      },
    });
    return false;
  }

  /** The positional parameters of a record, which become its public properties. */
  function readPositionalParameters(start: number, end: number, sink: MemberSink): void {
    for (const [segmentStart, segmentEnd] of splitTopLevel(start, end)) {
      const attributes: Token[][] = [];
      let index = skipAttributes(segmentStart, segmentEnd, attributes);
      while (index < segmentEnd && PARAMETER_MODIFIERS.has(tokens[index]?.text as string)) index++;
      const typeEnd = skipType(index, segmentEnd);
      const nameToken = typeEnd === null ? undefined : tokens[typeEnd];
      const isDefaulted = typeEnd !== null && tokens[typeEnd + 1]?.text === "=";
      const isComplete = typeEnd !== null && (typeEnd + 1 === segmentEnd || isDefaulted);
      if (nameToken?.kind !== "identifier" || !isComplete || typeEnd === null) {
        sink.errors.push(`has an unreadable positional parameter at line ${tokens[segmentStart]?.line}`);
        continue;
      }
      const wire = readWireAttributes(attributes, true);
      if (wire.error !== null) {
        sink.errors.push(`positional parameter "${nameToken.text}" at line ${nameToken.line} ${wire.error}`);
        continue;
      }
      if (wire.isIgnored) {
        sink.offWire.names.push(nameToken.text);
        sink.offWire.parameters.push(nameToken.text);
        continue;
      }
      sink.properties.push({
        name: nameToken.text,
        wireName: wire.name ?? nameToken.text,
        type: formatType(tokens.slice(index, typeEnd)),
        hasDefault: isDefaulted && isRealDefault(tokens.slice(typeEnd + 2, segmentEnd)),
        isRequired: wire.isRequired,
        isParameter: true,
        line: nameToken.line,
      });
    }
  }

  /** `[start, end)` ranges between top-level commas. */
  function splitTopLevel(start: number, end: number): [number, number][] {
    const ranges: [number, number][] = [];
    let segmentStart = start;
    let index = start;
    while (index < end) {
      const token = tokens[index] as Token;
      if (OPENERS[token.text] !== undefined && token.kind === "punctuation") {
        index = (findClose(index, end) ?? end - 1) + 1;
        continue;
      }
      if (token.text === "<") {
        index = (skipAngles(index, end) ?? end - 1) + 1;
        continue;
      }
      if (token.text === ",") {
        ranges.push([segmentStart, index]);
        segmentStart = index + 1;
      }
      index++;
    }
    if (segmentStart < end) ranges.push([segmentStart, end]);
    return ranges;
  }

  /** Skips leading attribute lists, collecting their tokens; returns the index after them. */
  function skipAttributes(start: number, end: number, into: Token[][]): number {
    let index = start;
    while (index < end && tokens[index]?.kind === "punctuation" && tokens[index]?.text === "[") {
      const close = findClose(index, end);
      if (close === null) return index;
      into.push(tokens.slice(index + 1, close));
      index = close + 1;
    }
    return index;
  }

  /** Index of the closing `>` of the type argument list opening at `open`, or `null`. */
  function skipAngles(open: number, end: number): number | null {
    let depth = 0;
    for (let index = open; index < end; index++) {
      const token = tokens[index] as Token;
      if (token.text === "<") depth++;
      else if (token.text === ">") depth--;
      else if (token.text === ">>") depth -= 2;
      else if (token.text === ";" || token.text === "{" || token.text === "}") return null;
      if (depth <= 0) return depth === 0 ? index : null;
    }
    return null;
  }

  /**
   * Skips a type starting at `start` (`int`, `List<Foo?>`, `global::A.B[]`, `(int A, string B)`)
   * and returns the index after it, or `null` when no type starts there.
   */
  function skipType(start: number, end: number): number | null {
    let index = start;
    const first = tokens[index];
    if (first === undefined || index >= end) return null;
    if (first.text === "(") {
      const close = findClose(index, end);
      if (close === null) return null;
      index = close + 1;
    } else {
      if (first.kind !== "identifier") return null;
      index++;
      for (;;) {
        const token = tokens[index];
        if ((token?.text === "." || token?.text === "::") && tokens[index + 1]?.kind === "identifier") {
          index += 2;
          continue;
        }
        if (token?.text === "<") {
          const close = skipAngles(index, end);
          if (close === null) return null;
          index = close + 1;
          continue;
        }
        break;
      }
    }
    for (;;) {
      const token = tokens[index];
      if (token?.text === "?" || token?.text === "*") {
        index++;
        continue;
      }
      if (token?.text === "[") {
        const close = findClose(index, end);
        if (close === null) return null;
        // Only rank specifiers (`[]`, `[,]`) belong to a type.
        if (tokens.slice(index + 1, close).some((inner) => inner.text !== ",")) return index;
        index = close + 1;
        continue;
      }
      return index;
    }
  }
}

type TypeHead = { start: number; end: number; scope: Scope; modifiers: Set<string>; attributes: Token[][] };

/** A constant string literal; an interpolated string may depend on constants declared elsewhere. */
function isLiteral(token: Token | undefined): token is Token {
  return token?.kind === "string" && token.isInterpolated !== true;
}

type WireAttributes = { name: string | null; isIgnored: boolean; isRequired: boolean; error: string | null };

/**
 * `null!`, `default`, `default!` and `default(T)` only silence the compiler: a message without the
 * property still yields null or zero, so they are not a default value.
 */
function isRealDefault(initializer: Token[]): boolean {
  const meaningful = initializer.filter((token) => token.text !== "!");
  const first = meaningful[0];
  if (first === undefined) return false;
  if (first.kind === "identifier" && (first.text === "null" || first.text === "default")) {
    return !(meaningful.length === 1 || (first.text === "default" && meaningful[1]?.text === "("));
  }
  return true;
}

/** The literal in the parentheses that open at `open`, also as a named argument (`(name: "x")`); `null` for others. */
function readOnlyLiteral(list: Token[], open: number): string | null {
  const isNamed = list[open + 1]?.kind === "identifier" && list[open + 2]?.text === ":";
  const at = isNamed ? open + 3 : open + 1;
  const argument = list[at];
  return list[open]?.text === "(" && isLiteral(argument) && list[at + 1]?.text === ")" ? argument.text : null;
}

const DEFAULT_PREFIX = "urn:message:";
const NOT_PREFIXED = " (without the default prefix)";

/**
 * The URN of `[MessageUrn("x")]` and `[MessageUrn("x", useDefaultPrefix: false)]`, whose arguments open at `open`,
 * without the default prefix `urn:message:`. One that has no such prefix (`useDefaultPrefix: false`) says so, since it is
 * another URN than the same text behind the prefix. `null` when the arguments are no literals.
 */
function readUrn(list: Token[], open: number): string | null {
  const close = list.findIndex(
    (token, at) => at > open && token.text === ")" && token.kind === "punctuation",
  );
  if (list[open]?.text !== "(" || close === -1) return null;
  const urns: string[] = [];
  let isPrefixed = true;
  for (let at = open + 1; at < close; at += 2) {
    if (list[at]?.kind === "identifier" && list[at + 1]?.text === ":") at += 2;
    const argument = list[at];
    const isFlag = argument?.kind === "identifier" && ["true", "false"].includes(argument.text);
    if (isFlag) isPrefixed = argument.text === "true";
    else if (isLiteral(argument)) urns.push(argument.text);
    else return null;
    if (at + 1 !== close && list[at + 1]?.text !== ",") return null;
  }
  const [urn, ...more] = urns;
  if (urn === undefined || more.length > 0) return null;
  if (!isPrefixed && !urn.startsWith(DEFAULT_PREFIX)) return `${urn}${NOT_PREFIXED}`;
  return urn.startsWith(DEFAULT_PREFIX) ? urn.slice(DEFAULT_PREFIX.length) : urn;
}

/**
 * What `read` gives for the arguments of an attribute named `name` in the lists: a string, or `null` when they are no
 * literal; `undefined` without the attribute.
 */
function readAttributeString(
  lists: Token[][],
  name: string,
  read: (list: Token[], open: number) => string | null = readOnlyLiteral,
): string | null | undefined {
  for (const list of lists) {
    for (const [position, token] of list.entries()) {
      if (token.kind !== "identifier" || list[position + 1]?.text === ".") continue;
      if (token.text.replace(/Attribute$/, "") !== name) continue;
      return read(list, position + 1);
    }
  }
  return undefined;
}

type IdentityAttributes = { urn: string | null; entityName: string | null; error: string | null };

/** MassTransit `[MessageUrn("...")]` and `[EntityName("...")]` on a type. */
function readIdentityAttributes(lists: Token[][]): IdentityAttributes {
  const urn = readAttributeString(lists, "MessageUrn", readUrn);
  const entityName = readAttributeString(lists, "EntityName");
  const unreadable = [urn === null ? "MessageUrn" : "", entityName === null ? "EntityName" : ""].filter(
    Boolean,
  );
  return {
    urn: urn ?? null,
    entityName: entityName ?? null,
    error: unreadable.length > 0 ? `has a [${unreadable.join("], [")}] without a string literal` : null,
  };
}

/**
 * Reads `[JsonPropertyName("x")]` and `[JsonIgnore]` from attribute lists. On a positional
 * parameter only `property:`-targeted attributes reach the generated property.
 */
function readWireAttributes(lists: Token[][], isPositional: boolean): WireAttributes {
  const wire: WireAttributes = { name: null, isIgnored: false, isRequired: false, error: null };
  for (const list of lists) {
    const hasTarget = list[1]?.text === ":" && list[0]?.kind === "identifier";
    if (isPositional && !(hasTarget && list[0]?.text === "property")) continue;
    if (!isPositional && hasTarget && list[0]?.text !== "property") continue;
    for (const [position, token] of list.entries()) {
      if (token.kind !== "identifier") continue;
      const name = token.text.replace(/Attribute$/, "");
      if (list[position + 1]?.text === ".") continue;
      if (name === "JsonPropertyName") {
        const literal = readOnlyLiteral(list, position + 1);
        if (literal !== null) wire.name = literal;
        else wire.error = "has a [JsonPropertyName] without a string literal";
      }
      if (name === "JsonRequired") wire.isRequired = true;
      if (name === "JsonIgnore") {
        // `Condition = WhenWritingNull` and similar still put the property on the wire.
        const rest = list.slice(position + 1);
        const hasCondition =
          rest[0]?.text === "(" && rest.some((candidate) => candidate.text === "Condition");
        const isAlways = rest.some((candidate) => candidate.text === "Always");
        if (!hasCondition || isAlways) wire.isIgnored = true;
      }
    }
  }
  return wire;
}

function joinText(tokens: Token[]): string {
  return tokens.map((token) => token.text).join("");
}

/** Normalized type text: trivia, `global::` and `System.` namespaces dropped, aliases and `Nullable<T>` unified. */
function formatType(tokens: Token[]): string {
  const parts: string[] = [];
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index] as Token;
    if (token.kind === "identifier" && token.text === "global" && tokens[index + 1]?.text === "::") {
      index += 2;
      continue;
    }
    if (token.kind === "identifier") {
      // A qualified name: `System.Collections.Generic.List` becomes `List`, others stay qualified.
      const segments = [token.text];
      while (tokens[index + 1]?.text === "." && tokens[index + 2]?.kind === "identifier") {
        segments.push((tokens[index + 2] as Token).text);
        index += 2;
      }
      const last = segments.at(-1) as string;
      const isSystem = segments[0] === "System" && segments.length > 1;
      const name = isSystem || segments.length === 1 ? (SYSTEM_ALIASES[last] ?? last) : segments.join(".");
      // `string? A` and `List<int> A` of a tuple.
      if (parts.length > 0 && TYPE_END.test(parts.at(-1) as string)) parts.push(" ");
      parts.push(name);
      index++;
      continue;
    }
    if (token.text === ">>") parts.push(">>");
    else parts.push(token.text === "," ? ", " : token.text);
    index++;
  }
  // Rank specifiers keep their commas tight: `int[,]`.
  let text = parts.join("").replace(/\[[, ]*\]/g, (rank) => rank.replaceAll(" ", ""));
  for (let previous = ""; previous !== text; ) {
    previous = text;
    text = text.replace(/\bNullable<([^<>]*)>/g, "$1?");
  }
  return text;
}
