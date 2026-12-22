import { describe, expect, it } from "vitest";
import { type CodeDeclaration, classifyErrorCodes } from "../../../src/layers/error-codes/classify.js";
import { errorCodesConfigSchema } from "../../../src/layers/error-codes/config.js";
import { scopeErrorCodes } from "../../../src/layers/error-codes/scope.js";
import type { ClientRefCalls } from "../../../src/layers/layer.js";
import type { LayerResult } from "../../../src/model/finding.js";
import { createFinding } from "../../helpers/stub-layer.js";

const declare = (line: number): CodeDeclaration => ({
  source: "api",
  evidence: { side: "revision", ref: "v2", commit: "c2", path: "src/Errors.cs", line },
});

const revision = new Map(
  [
    "Shop.Cart.NotFound",
    "ServiceVendor.Location.Invalid",
    "NotificationBroadcast.Sent",
    "FeatureFlag.General.Disabled",
  ].map((code, index) => [code, declare(index + 1)]),
);

const lacking = (ref: string) => ({
  ref,
  commit: `c-${ref}`,
  paths: ["app/api.ts"],
  codes: new Set<string>(),
});

const findings = classifyErrorCodes({
  base: new Map(),
  revision,
  clients: [
    { client: "mobile", refs: [lacking("2.0.1")] },
    { client: "web", refs: [lacking("w1")] },
    { client: "admin", refs: [lacking("a1")] },
  ],
}).filter((finding) => finding.id === "error-code-unknown-to-client");

const config = errorCodesConfigSchema.parse({
  codes: [{ name: "api", files: ["src/**/*.cs"], pattern: "(?<code>x)" }],
  clients: [
    { name: "mobile", refs: ["v1"], files: ["a.ts"], pattern: "(?<code>x)" },
    { name: "web", refs: ["v1"], files: ["a.ts"], pattern: "(?<code>x)", usage: ["web-b2b"] },
    { name: "admin", refs: ["v1"], files: ["a.ts"], pattern: "(?<code>x)" },
  ],
  returnedBy: [
    { codes: "Shop.*", api: "b2c", operations: "* /api/shop/**" },
    {
      codes: ["ServiceVendor.Location.*"],
      api: "b2b",
      operations: ["POST /api/service-vendors", "PUT /api/service-vendors"],
    },
    { codes: "NotificationBroadcast.*", api: "admin", operations: "* /api/notification-broadcasts{,/**}" },
  ],
});

const calls: ClientRefCalls[] = [
  {
    client: "mobile",
    api: "b2c",
    ref: "2.0.1",
    operations: [
      { method: "get", path: "/api/shop/items" },
      { method: "get", path: "/api/pets/{}" },
    ],
  },
  {
    client: "web-b2b",
    api: "b2b",
    ref: "w1",
    operations: [
      { method: "post", path: "/api/service-vendors" },
      { method: "get", path: "/api/service-vendors/{}" },
    ],
  },
  // Makes `admin` an API some client targets; no client of the findings calls it.
  { client: "backoffice", api: "admin", ref: "b1", operations: [{ method: "get", path: "/api/users" }] },
];

const openapi: LayerResult = {
  layer: "openapi",
  status: "ran",
  findings: [
    createFinding("safe", {
      layer: "openapi",
      scope: "b2c",
      id: "endpoint-added",
      subject: "GET /api/shop/items",
    }),
    createFinding("safe", {
      layer: "openapi",
      scope: "admin",
      id: "endpoint-added",
      subject: "POST /api/notification-broadcasts",
    }),
  ],
  notes: [],
};

const summarize = (scoped: ReturnType<typeof scopeErrorCodes>) =>
  scoped.findings.map((finding) => [
    finding.scope,
    finding.subject,
    finding.class,
    finding.reclassified?.reason,
  ]);

describe("scopeErrorCodes", () => {
  it("makes a code safe for a client whose live refs call none of the operations that return it", () => {
    const scoped = scopeErrorCodes(findings, {
      returnedBy: config.returnedBy ?? [],
      clients: config.clients,
      calls,
      results: [openapi],
    });
    expect(summarize(scoped)).toEqual([
      ["mobile", "FeatureFlag.General.Disabled", "needs-action", undefined],
      [
        "mobile",
        "NotificationBroadcast.Sent",
        "safe",
        "returned only by * /api/notification-broadcasts{,/**} (admin), which mobile@2.0.1 does not call",
      ],
      [
        "mobile",
        "ServiceVendor.Location.Invalid",
        "safe",
        "returned only by POST /api/service-vendors, PUT /api/service-vendors (b2b), which mobile@2.0.1 does not call",
      ],
      [
        "mobile",
        "Shop.Cart.NotFound",
        "safe",
        "returned only by * /api/shop/** (b2c); mobile@2.0.1 calls there only endpoints new in the revision",
      ],
      ["web", "FeatureFlag.General.Disabled", "needs-action", undefined],
      [
        "web",
        "NotificationBroadcast.Sent",
        "safe",
        "returned only by * /api/notification-broadcasts{,/**} (admin), which web-b2b@w1 does not call",
      ],
      ["web", "ServiceVendor.Location.Invalid", "needs-action", undefined],
      [
        "web",
        "Shop.Cart.NotFound",
        "safe",
        "returned only by * /api/shop/** (b2c), which web-b2b@w1 does not call",
      ],
      ["admin", "FeatureFlag.General.Disabled", "needs-action", undefined],
      ["admin", "NotificationBroadcast.Sent", "needs-action", undefined],
      ["admin", "ServiceVendor.Location.Invalid", "needs-action", undefined],
      ["admin", "Shop.Cart.NotFound", "needs-action", undefined],
    ]);
    const vendor = scoped.findings[6];
    expect(vendor?.message).toMatch(/; returned by POST \/api\/service-vendors, which web-b2b@w1 calls$/);
    expect(scoped.findings[1]?.reclassified?.from).toBe("needs-action");
    expect(scoped.findings[1]?.reclassified?.by).toBe("error-codes");
    expect(scoped.notes).toEqual([
      'client "admin": no client-usage calls, so returnedBy cannot scope its codes; enable client-usage with a client named "admin" or list its clients in clients[].usage',
      "returnedBy made 5 error-code-unknown-to-client finding(s) safe",
    ]);
  });

  it("keeps every finding when client-usage did not run", () => {
    const scoped = scopeErrorCodes(findings, {
      returnedBy: config.returnedBy ?? [],
      clients: config.clients,
      calls: undefined,
      results: [openapi],
    });
    expect(scoped.findings).toEqual(findings);
    expect(scoped.notes).toHaveLength(4);
  });

  it("keeps the findings of an entry whose API no client targets, and names it", () => {
    const scoped = scopeErrorCodes(findings, {
      returnedBy: [{ codes: ["Shop.*"], api: "b2x", operations: ["* /api/shop/**"] }],
      clients: config.clients,
      calls,
      results: [],
    });
    expect(scoped.findings.every((finding) => finding.class !== "safe")).toBe(true);
    expect(scoped.notes).toContain(
      'returnedBy names api "b2x", which no client-usage client targets, so it cannot say who calls it; its codes keep their findings',
    );
  });

  it("changes nothing without returnedBy", () => {
    expect(
      scopeErrorCodes(findings, { returnedBy: [], clients: config.clients, calls, results: [openapi] }),
    ).toEqual({ findings, notes: [] });
  });

  it("counts a call with an unknown method as calling every method", () => {
    const scoped = scopeErrorCodes(findings, {
      returnedBy: config.returnedBy ?? [],
      clients: config.clients,
      calls: [
        {
          client: "mobile",
          api: "b2b",
          ref: "2.0.1",
          operations: [{ method: "*", path: "/api/service-vendors" }],
        },
      ],
      results: [],
    });
    const vendor = scoped.findings.find(
      (finding) => finding.scope === "mobile" && finding.subject === "ServiceVendor.Location.Invalid",
    );
    expect(vendor?.class).toBe("needs-action");
  });
});

describe("scopeErrorCodes operation paths", () => {
  const clients = [{ name: "mobile" }];
  const [cart] = findings.filter(
    (finding) => finding.scope === "mobile" && finding.subject === "Shop.Cart.NotFound",
  );
  const scope = (operations: string, path: string) => {
    const scoped = scopeErrorCodes(cart === undefined ? [] : [cart], {
      returnedBy: [{ codes: ["Shop.*"], api: "b2c", operations: [operations] }],
      clients,
      calls: [{ client: "mobile", api: "b2c", ref: "2.0.1", operations: [{ method: "post", path }] }],
      results: [],
    });
    return scoped.findings[0];
  };

  it("matches a path parameter written as in the spec with the parameter of the client path", () => {
    for (const operations of [
      "POST /api/carts/{cartId}/items",
      "POST /api/Carts/{}/items",
      "POST /api/carts/*/items",
      "POST /api/carts/{cartId}/{kind}",
    ]) {
      const scoped = scope(operations, "/api/carts/{}/items");
      expect([operations, scoped?.class]).toEqual([operations, "needs-action"]);
      expect(scoped?.message).toMatch(
        /; returned by POST \/api\/carts\/\{\}\/items, which mobile@2.0.1 calls$/,
      );
    }
    expect(scope("POST /api/files/{id}.pdf", "/api/files/{}.pdf")?.class).toBe("needs-action");
  });

  it("matches a client that prefixes its paths differently from the spec", () => {
    expect(scope("POST /api/carts/{cartId}/items", "/carts/{}/items")?.class).toBe("needs-action");
    expect(scope("POST /carts/{cartId}/items", "/v1/api/carts/{}/items")?.class).toBe("needs-action");
    expect(scope("* /api/shop/**", "/shop/cart/{}")?.class).toBe("needs-action");
  });

  it.each([
    ["* /api/shop/**", "/api/{=}/items", true],
    ["GET /api/v1/shop/items", "/api/{=}/shop/items", true],
    ["GET /api/{v1,v2}/shop/items", "/api/{=}/shop/items", true],
    ["GET /api/v1/shop/{itemId}", "/v{=}/shop/{}", true],
    ["GET /api/v1/shop/items", "/api/{=}/shop/{}", false],
    ["GET /api/v1/shop/{itemId}", "/{**}/{=}", true],
    ["GET /api/v1/shop/items", "/api/{=}/pets/items", false],
  ])(
    "matches %s with the client path %s, whose hole is a constant: %s",
    (operations, pathPattern, isMatch) => {
      const returnedBy = errorCodesConfigSchema.parse({
        ...config,
        returnedBy: [{ codes: "Shop.*", api: "b2c", operations }],
      }).returnedBy;
      const scoped = scopeErrorCodes(findings, {
        returnedBy: returnedBy ?? [],
        clients: config.clients,
        calls: [
          {
            client: "mobile",
            api: "b2c",
            ref: "2.0.1",
            operations: [{ method: "get", path: pathPattern.replace("{=}", "{}"), pathPattern }],
          },
        ],
        results: [],
      });
      const finding = scoped.findings.find(
        ({ scope, subject }) => scope === "mobile" && subject === "Shop.Cart.NotFound",
      );
      expect(finding?.class).toBe(isMatch ? "needs-action" : "safe");
    },
  );

  it("matches a client path with a query string glued to its end", () => {
    expect(scope("POST /api/carts", "/api/carts{}")?.class).toBe("needs-action");
    expect(scope("POST /api/carts/{cartId}", "/api/carts/{}{}")?.class).toBe("needs-action");
  });

  it("does not take a call for one of an added operation the entry does not name", () => {
    const run = (operations: string) =>
      scopeErrorCodes(cart === undefined ? [] : [cart], {
        returnedBy: [{ codes: ["Shop.*"], api: "b2c", operations: [operations] }],
        clients,
        calls: [
          { client: "mobile", api: "b2c", ref: "2.0.1", operations: [{ method: "post", path: "/carts" }] },
        ],
        results: [
          {
            layer: "openapi",
            status: "ran",
            notes: [],
            findings: [
              createFinding("safe", {
                layer: "openapi",
                scope: "b2c",
                id: "endpoint-added",
                subject: "POST /api/v2/carts",
              }),
            ],
          },
        ],
      }).findings[0]?.class;
    expect(run("POST /api/v1/carts")).toBe("needs-action");
    expect(run("POST /api/v2/carts")).toBe("safe");
  });

  it.each<[string, string[], string, string, string]>([
    [
      "an admin twin",
      ["POST /carts/{id}/items", "POST /admin/carts/{id}/items"],
      "/carts/{}/items",
      "/admin/carts/{id}/items",
      "needs-action",
    ],
    ["a new version", ["* /carts", "* /v2/carts"], "/carts", "/v2/carts", "needs-action"],
    ["a new version, named by a glob", ["POST /**/carts"], "/carts", "/v2/carts", "needs-action"],
    ["the operation itself", ["POST /**/carts"], "/v2/carts", "/v2/carts", "safe"],
    ["the only operation it can be", ["POST /api/v2/carts"], "/carts", "/api/v2/carts", "safe"],
  ])(
    "takes a call for a new operation only when it can be no other: %s",
    (_, operations, called, added, expected) => {
      const subject = `POST ${added}`;
      const finding = createFinding("safe", {
        layer: "openapi",
        scope: "b2c",
        id: "endpoint-added",
        subject,
      });
      const scoped = scopeErrorCodes(cart === undefined ? [] : [cart], {
        returnedBy: [{ codes: ["Shop.*"], api: "b2c", operations }],
        clients,
        calls: [
          { client: "mobile", api: "b2c", ref: "2.0.1", operations: [{ method: "post", path: called }] },
        ],
        results: [{ layer: "openapi", status: "ran", notes: [], findings: [finding] }],
      });
      expect(scoped.findings[0]?.class).toBe(expected);
    },
  );

  it("does not drop a path parameter of the glob to match another resource", () => {
    expect(scope("POST /api/carts/{cartId}/items", "/wishlist/items")?.class).toBe("safe");
    expect(scope("POST /api/carts/{cartId}/items", "/carts/{}/items")?.class).toBe("needs-action");
  });

  it.each([
    ["a slash at the end, as the spec writes it", "POST /api/carts/", "/api/carts"],
    ["a slash after a parameter", "POST /api/carts/{cartId}/items/", "/carts/{}/items"],
    ["the root of a tree", "* /api/carts/**", "/api/carts"],
    ["the root of a tree without the prefix", "* /api/carts/**", "/carts"],
    ["a wildcard in the prefix", "POST /api/*/carts/{cartId}", "/carts/{}"],
    ["a parameter in the prefix", "POST /{tenant}/carts/{cartId}", "/carts/{}"],
    ["a parameter where the client path starts", "POST /api/{cartId}/items", "/{}/items"],
    ["a tree in the middle", "POST /api/**/items", "/carts/{}/items"],
    ["an alternation without the prefix", "POST /api/{carts,orders}/{id}", "/orders/{}"],
    ["an alternation in the prefix", "POST /{api,v1/api}/carts/{id}", "/carts/{}"],
    ["an alternation of the end", "POST /api/carts{,/**}", "/carts/{}/items"],
  ])("matches %s", (_, operations, path) => {
    expect(scope(operations, path)?.class).toBe("needs-action");
  });

  it.each([
    ["a tree of another resource", "* /api/carts/**", "/api/cartoons"],
    ["a tree that names nothing but the prefix", "* /shop/**", "/orders/{}"],
    ["a wildcard at the start by chance", "POST /api/*/items", "/wishlist/items"],
    ["another part of an alternation", "POST /api/{carts,orders}/{id}", "/pets/{}"],
    ["a longer path", "POST /api/carts/", "/api/carts/{}"],
  ])("does not match %s", (_, operations, path) => {
    expect(scope(operations, path)?.class).toBe("safe");
  });

  it("still makes the code safe when the client calls another operation", () => {
    expect(scope("POST /api/carts/{cartId}/items", "/api/carts/{}")?.class).toBe("safe");
    expect(scope("POST /api/carts/{cartId}/items", "/api/orders/{}/items")?.class).toBe("safe");
    expect(scope("POST /api/carts/{cartId}", "/api/pets/{}")?.class).toBe("safe");
    expect(scope("* /api/shop/**", "/api/pets/{}")?.class).toBe("safe");
    expect(scope("* /api/notification-broadcasts{,/**}", "/api/pets")?.class).toBe("safe");
    expect(scope("* /api/notification-broadcasts{,/**}", "/api/notification-broadcasts/{}")?.class).toBe(
      "needs-action",
    );
  });
});

describe("error-codes returnedBy config", () => {
  it("rejects an operation without a method and path", () => {
    const parsed = errorCodesConfigSchema.safeParse({
      codes: [{ name: "api", files: ["a.cs"], pattern: "(?<code>x)" }],
      clients: [{ name: "m", refs: ["v1"], files: ["a.ts"], pattern: "(?<code>x)" }],
      returnedBy: [{ codes: "Shop.*", api: "b2c", operations: "/api/shop/**" }],
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`)).toEqual([
      'returnedBy.0.operations.0: use "METHOD /path/glob", for example "* /api/shop/**"',
    ]);
  });
});

it("keeps the finding of a client that passes on a file nobody finds", () => {
  const getClass = (isIncomplete: boolean) =>
    scopeErrorCodes(findings, {
      returnedBy: config.returnedBy ?? [],
      clients: config.clients,
      calls: calls.map((call) => ({ ...call, operations: [], isIncomplete })),
      results: [openapi],
    }).findings.find(({ scope, subject }) => scope === "mobile" && subject === "Shop.Cart.NotFound")?.class;
  expect(getClass(false)).toBe("safe");
  expect(getClass(true)).toBe("needs-action");
});
