// biome-ignore-all lint/suspicious/noTemplateCurlyInString: TypeScript template literal holes are the test input
import { describe, expect, it } from "vitest";
import { findEnumBranches } from "../../../src/layers/client-usage/find-enum-branches.js";

const target = { enumName: "NotificationType", properties: ["type"] };
const lines = (...source: string[]) => findEnumBranches(source.join("\n"), target);

describe("findEnumBranches", () => {
  it("finds a switch over the property, also across lines", () => {
    expect(lines("switch (notification.type) {", '  case "Reminder": return 1;', "}")).toEqual([1]);
    expect(lines("switch (", "  item?.type", ") {}")).toEqual([1]);
  });

  it("finds a switch over the enum and case labels of the enum", () => {
    expect(lines("switch (asType(x) as NotificationType) {}")).toEqual([1]);
    expect(lines("switch (kind) {", "  case NotificationType.Reminder:", "}")).toEqual([2]);
  });

  it.each([
    ['if (n.type === "Reminder") {}'],
    ['if ("Reminder" !== n.type) {}'],
    ["const isReminder = n?.type == kind;"],
    ["if (kind != n.type) {}"],
    ['if (type === "Reminder") {}'],
    ["if (kind === NotificationType.Reminder) {}"],
    ['if (n.Type === "Reminder") {}'],
  ])("finds the comparison %s", (source) => {
    expect(lines(source)).toEqual([1]);
  });

  it("finds lookup maps keyed by the enum or the property", () => {
    expect(lines("const labels: Record<NotificationType, string> = {};")).toEqual([1]);
    expect(lines('const labels: Record<NotificationDto["type"], string> = {};')).toEqual([1]);
    expect(lines("type Labels = { [key in NotificationType]: string };")).toEqual([1]);
    expect(lines("const label = labels[notification.type];")).toEqual([1]);
  });

  it.each([
    ["const icon = ICONS[n.type as NotificationKind];"],
    ["const icon = ICONS[n.type as keyof typeof ICONS];"],
    ["const icon = ICONS[n.type satisfies NotificationKind];"],
    ["const icon = ICONS[n.type!];"],
    ["return <Icon name={ICONS[n?.type as NotificationKind]} />;"],
  ])("finds the index access with a cast %s", (source) => {
    expect(lines(source)).toEqual([1]);
  });

  it.each([
    ['if ((n.type as NotificationKind) === "Reminder") {}'],
    ['if ((n.type) !== "Reminder") {}'],
    ['if (n.type as string === "Reminder") {}'],
    ['if ("Reminder" === (n.type as NotificationKind)) {}'],
    ['if (n.type.toLowerCase() === "reminder") {}'],
    ['if ("reminder" === n.type.toLowerCase()) {}'],
    ['if (String(n.type) === "Reminder") {}'],
    ['if ("Reminder" == String(n.type)) {}'],
  ])("finds the comparison through a cast or a call %s", (source) => {
    expect(lines(source)).toEqual([1]);
  });

  it.each([
    ["const icon = ICONS[n.type.toLowerCase()];"],
    ["const icon = ICONS[n.type?.trim().toLowerCase()];"],
    ["const icon = ICONS[String(n.type)];"],
    ["const icon = ICONS[(n.type as NotificationKind)];"],
    ['const icon = ICONS[n.type ?? "Reminder"];'],
    ['const { color } = ICONS[n?.type || "Reminder"].style;'],
    ['const icon = ICONS[n.type.replace("_", "-")];'],
    ["const icon = ICONS[toKey(n.type, locale)];"],
    ["const icon = ICONS[list[0].type];"],
    ["const icon = ICONS[load().type];"],
    ['const icon = ICONS[n["type"]];'],
  ])("finds the index access %s", (source) => {
    expect(lines(source)).toEqual([1]);
  });

  it.each([
    ['if ((n.type ?? "Other") === "Reminder") {}'],
    ['if ("reminder" === (n.type || "other").toLowerCase()) {}'],
    ['if (n.type.trim().toLowerCase() === "reminder") {}'],
    ['if (normalize(n.type, "en") === "reminder") {}'],
    ['if (n["type"] === "Reminder") {}'],
    ['if (n.type + "" === "Reminder") {}'],
    ["if (key === toKey(NotificationType.Reminder)) {}"],
  ])("finds the comparison %s", (source) => {
    expect(lines(source)).toEqual([1]);
  });

  it("ignores an operand or index whose value is a member read at the end", () => {
    expect(
      lines(
        "if (load(n.type).id === id) {}",
        "if (rows.filter((row) => row.type).length === 0) {}",
        "if (n.type.trim().length === 0) {}",
        "const row = rows[byType(n.type).index];",
        "const first = rows[String(n.type).length];",
        'if (load({ type: "a" }) === other) {}',
      ),
    ).toEqual([]);
  });

  it("does not take the code before or after an equality for its operand", () => {
    expect(
      lines(
        "use(n.type)",
        "a === b",
        "use(n.type)",
        "if (n.type) a === b;",
        "if (a) { use(n.type) }",
        "!a === b",
        "const same = a === b ? n.type : other;",
        "const both = use(n.type) && a === b || use(n.type);",
        "render(n.type, a === b, n.type);",
      ),
    ).toEqual([]);
  });

  it("ignores casts, calls and index accesses of other values", () => {
    expect(
      lines(
        "const icon = ICONS[key as NotificationKind];",
        "const first = items[n.type.length];",
        'if ((n.id as string) === "1") {}',
        'if (n.type.length === 0 || String(n.id) === "1") {}',
        'if (load() === "done" || n.typeName() === "x") {}',
      ),
    ).toEqual([]);
  });

  it("ignores reads that do not branch", () => {
    expect(
      lines(
        "const type = notification.type;",
        "render(<Badge type={notification.type} />);",
        "const other = a === b;",
        "switch (status) { case Other.A: break; }",
        "const labels: Record<string, NotificationType> = {};",
        "const typed = labels[key];",
        "send({ type: notification.type });",
        "const subtype = x.subtype === 1;",
        "const isLow = n.type <= 3 || n.type >= 1;",
      ),
    ).toEqual([]);
  });

  it.each([
    ["a condition of Vue", `<p v-if="n.type === 'TermsChange'">`, "app/Note.vue"],
    ["an index of Vue", '<p :class="colors[n.type]">', "app/Note.vue"],
    ["a condition of Angular", `<p *ngIf="n.type === 'TermsChange'">`, "app/note.component.html"],
    ["a switch of Angular", '<p [ngSwitch]="n.type">', "app/note.component.html"],
  ])("counts %s in a template", (_, line, path) => {
    const target = { enumName: "NotificationType", properties: ["type"], values: ["TermsChange", "Info"] };
    expect(findEnumBranches(`<template>\n${line}x</p>\n</template>`, target, path)).toEqual([2]);
  });

  it("does not count a text or another value in a template", () => {
    const target = { enumName: "NotificationType", properties: ["type"], values: ["TermsChange", "Info"] };
    const text = `<input type="text" :value="n.type" v-if="event.type === 'set'">
<script setup lang="ts">
if (header === 'content-type') load(n.type);
</script>`;
    expect(findEnumBranches(text, target, "app/Note.vue")).toEqual([]);
  });

  it("ignores commented-out branches", () => {
    expect(lines("// if (n.type === 'Reminder') {}", "/* switch (n.type) {} */")).toEqual([]);
  });

  it("counts a branch inside a template literal hole through the raw-text net", () => {
    expect(lines('const label = `${n.type === "Reminder" ? "a" : "b"}`;')).toEqual([1]);
  });

  it("does not take an array literal for an index access", () => {
    expect(lines("useEffect(load, [order.type]);", "const [type] = parts;", "return [n.type];")).toEqual([]);
    expect(lines("ICONS[n.type];", "icons()[n.type];", "ICONS?.[n.type];")).toEqual([1, 2, 3]);
  });

  it("does not count a comparison with a number that names no member", () => {
    const withValues = { ...target, values: ["Reminder", "7"] };
    expect(findEnumBranches("if (response.type === 401) {}", withValues)).toEqual([]);
    expect(findEnumBranches("if (response.type === 7) {}", withValues)).toEqual([1]);
    expect(lines("if (response.type === 401) {}")).toEqual([1]);
  });

  it("counts a branch after an apostrophe of JSX text", () => {
    expect(lines(`<Text>Can't open: {n.type === "Reminder" ? "a" : "b"}</Text>`)).toEqual([1]);
    expect(lines(`<Text>Can't open, don't: {n.type === "Reminder" ? "a" : "b"}</Text>`)).toEqual([1]);
    expect(lines(`if (header === "content-type") {}`)).toEqual([]);
  });

  it("counts a branch the tokenizer lost after an unclosed literal", () => {
    // Invalid TypeScript: the unclosed template literal swallows the rest of the file for the scanner.
    expect(
      lines("const text = `never closed;", 'if (n.type === "Reminder") {}', "const t = n.type;"),
    ).toEqual([2]);
  });

  describe("string literal operands (issue #69)", () => {
    const withValues = { ...target, values: ["Reminder", "TermsChange", "unknown"] };
    const scan = (...source: string[]) => findEnumBranches(source.join("\n"), withValues);

    it("never reads a string literal as the property, whatever its text ends with", () => {
      expect(lines("if (key.toLowerCase() === 'content-type') {}")).toEqual([]);
      expect(lines("const header = ['content-type', 'x-type'].includes(key) ? 1 : 2;")).toEqual([]);
    });

    it.each([
      ["if (event.type === 'set') {}"],
      ['if ("dismissed" !== event?.type) {}'],
      ["const isSet = event.type == 'set' && other.type != \"x\";"],
      ['const label = event.type === "set" ? "a" : "b";'],
    ])("ignores the comparison %s against a string that is not a member", (source) => {
      expect(scan(source)).toEqual([]);
    });

    it.each([
      ["if (n.type === 'TermsChange') {}"],
      ['if ("Reminder" !== n.type) {}'],
      ["if (n.type === 'termschange') {}"],
      ["if (n.type === 'Unknown') {}"],
      ["if (n.type === kind) {}"],
      ["if (n.type === `${prefix}set`) {}"],
      ["if (n.type === 'se' + suffix) {}"],
      ["if (prefix + 'set' === n.type) {}"],
      ["if (n.type === 'set'.toUpperCase()) {}"],
      ["if (n.type === 'set' || n.type === other) {}"],
    ])("still counts the comparison %s", (source) => {
      expect(scan(source)).toEqual([1]);
    });

    it("ignores a comparison of a cast or converted property with a string that is not a member", () => {
      expect(scan("if ((event.type as string) === 'set' || String(event.type) === 'set') {}")).toEqual([]);
    });

    it("counts a string comparison when the enum values are unknown", () => {
      expect(lines("if (event.type === 'set') {}")).toEqual([1]);
    });

    it("counts a comparison with a member as a naming policy writes it on the wire", () => {
      const withValues = { ...target, values: ["TermsChange", "OrderShipped"] };
      for (const text of [
        'n.type === "terms_change"',
        'n.type === "terms-change"',
        'n.type === "TERMS_CHANGE"',
        'switch (n.type) { case "terms_change": return 1; case "order_shipped": return 2; }',
      ]) {
        expect([text, findEnumBranches(text, withValues)]).toEqual([text, [1]]);
      }
      expect(findEnumBranches('n.type === "terms"', withValues)).toEqual([]);
    });

    it("ignores a switch whose case labels are all strings that are not members", () => {
      expect(
        scan("switch (event.type) {", "  case 'set': break;", "  case 'dismissed': break;", "}"),
      ).toEqual([]);
    });

    it.each([
      [["switch (n.type) {", "  case 'Unknown': return 0;", "}"]],
      [["switch (n.type) {", "  case 'set': break;", "  case Kind.Other: break;", "}"]],
      [["switch (n.type) {", "  default: break;", "}"]],
      [["switch (n.type as NotificationType) {", "  case 'set': break;", "}"]],
    ])("still counts the switch %j", (source) => {
      expect(scan(...source)).toEqual([1]);
    });
  });

  it("matches several properties and returns each line once", () => {
    const found = findEnumBranches('if (a.kind === "x" && b.type === "y") {}\nswitch (c.kind) {}\n', {
      enumName: "NotificationType",
      properties: ["type", "kind"],
    });
    expect(found).toEqual([1, 2]);
  });
});
