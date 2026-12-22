import { describe, expect, it } from "vitest";
import { tokenize } from "../../../src/layers/persisted-enums/tokenize.js";

describe("tokenize TypeScript template literals", () => {
  it("keeps a template without holes as its text", () => {
    expect(tokenize("x = `/api/pets`;", "typescript")[2]).toEqual({
      kind: "string",
      text: "/api/pets",
      line: 1,
    });
  });

  it("reads holes with nested template literals, strings and braces as one token", () => {
    const tokens = tokenize(
      "const url = `/a/${encodeURIComponent(`${id}`)}/b/${f({ k: '}' /* } */ })}`;\nnext;",
      "typescript",
    );
    expect(tokens.map((token) => token.text)).toEqual([
      "const",
      "url",
      "=",
      "/a/${}/b/${}",
      ";",
      "next",
      ";",
    ]);
    expect(tokens[3]).toMatchObject({
      isInterpolated: true,
      holes: ["encodeURIComponent(`${id}`)", "f({ k: '}' /* } */ })"],
    });
    expect(tokens[5]?.line).toBe(2);
  });

  it("keeps escaped backticks and dollars as text", () => {
    expect(tokenize("`a\\`b\\${c}`", "typescript")).toEqual([{ kind: "string", text: "a`b${c}", line: 1 }]);
  });
});

describe("tokenize TSX", () => {
  const read = (text: string) => {
    const doubts: number[] = [];
    const tokens = tokenize(text, "typescript", undefined, (line) => doubts.push(line));
    return { texts: tokens.map((token) => token.text), doubts };
  };

  it("reads the slash of a tag as punctuation, not as a regular expression", () => {
    expect(read("(<A b={c} />)}").texts.join(" ")).toBe("( < A b = { c } / > ) }");
    expect(read("<A></A>)").texts.join(" ")).toBe("< A > < / A > )");
    expect(read("x = /[/)]/g;").texts.join(" ")).toBe("x = ;");
  });

  it("reads the slash behind `total!` and `index++` as a division", () => {
    const { texts, doubts } = read(
      "a = total! / 20;\nb = `${rate.reset! / 1000}s`;\nc = f(x)! / 2 / list[0]! / 3;",
    );
    expect(texts.join(" ")).toBe("a = total ! / 20 ; b = ${}s ; c = f ( x ) ! / 2 / list [ 0 ] ! / 3 ;");
    expect(doubts).toEqual([]);
    expect(read("a = `${i++ / 2}`; b = i-- / 2 / c;").texts.join(" ")).toBe("a = ${} ; b = i - - / 2 / c ;");
    expect(read("return!/'/.test(a) && !/'/.test(b); c = `${!/'}/.test(d)}`").texts.join(" ")).toBe(
      "return ! . test ( a ) & & ! . test ( b ) ; c = ${}",
    );
  });

  it.each([
    ["a quote inside a word", "a\n<Text>Don't</Text>'", 2],
    ["a string that ends with its line", "x = 'abc\ny", 1],
    ["a template that is never closed", "x\n`abc\ny", 2],
    ["a regular expression that ends with its line", "x\n= /abc\ny", 2],
    ["a comment that is never closed", "x\n/* abc", 2],
  ])("reports the line of %s", (_, text, line) => {
    expect(read(text).doubts).toEqual([line]);
  });

  it("reports nothing for closed literals and minified strings", () => {
    const text = "const a = 'x', b = `${'y'}`, c = /'/; import'z'; function f(){return'w'} // don't";
    expect(read(text).doubts).toEqual([]);
  });
});
