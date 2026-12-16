import { describe, expect, test } from "bun:test";
import { CookieJar } from "../../src/core/cookies";
import { runSandboxedScript } from "../../src/core/scripting";
import { createDefaultRequest, type HttpResponse } from "../../src/shared/models";

describe("Pre/Post JavaScript Scripting Sandbox", () => {
  test("mutates request headers/params/body, updates env, logs output, and runs expect/assert tests", async () => {
    const req = createDefaultRequest({ method: "POST", url: "http://localhost/items" });
    const envStore = new Map<string, string>([["base", "42"]]);
    const jar = new CookieJar();

    const preOut = await runSandboxedScript({
      phase: "pre",
      request: req,
      cookieJar: jar,
      env: {
        activeName: "Dev",
        get: (k) => envStore.get(k),
        set: (k, v) => {
          envStore.set(k, String(v));
        },
        unset: (k) => {
          envStore.delete(k);
        },
        interpolate: (t) => t.replace("{{base}}", envStore.get("base") ?? ""),
      },
      code: `
        tupa.request.setHeader("X-Auth", btoa("user:" + tupa.env.get("base")));
        tupa.request.setParam("source", "script");
        tupa.request.setBody({ hello: "world" });
        tupa.env.set("computed", "ok");
        await tupa.cookies.set("http://localhost/", "c1", "v1");
        console.log("pre ran", tupa.request.getHeader("X-Auth"));
      `,
    });

    expect(preOut.error).toBeUndefined();
    expect(req.headers.find((h) => h.name === "X-Auth")?.value).toBe(
      Buffer.from("user:42").toString("base64"),
    );
    expect(req.queryParams.find((p) => p.name === "source")?.value).toBe("script");
    expect(req.body.type).toBe("json");
    expect(envStore.get("computed")).toBe("ok");
    expect(jar.getMatchingCookies("http://localhost/")[0]?.value).toBe("v1");
    expect(preOut.logs[0]?.message).toContain("pre ran");

    // Post-response script with sync + async tests + visualization
    const bodyText = JSON.stringify({ id: 99, items: ["a", "b"] });
    const response: HttpResponse = {
      status: 201,
      statusText: "Created",
      httpVersion: "HTTP/1.1",
      headers: [{ name: "Content-Type", value: "application/json" }],
      cookies: [],
      contentType: "application/json",
      bodySizeBytes: bodyText.length,
      isBinary: false,
      isTruncatedForDisplay: false,
      bodyText,
      timing: { totalMs: 12 },
      redirects: [],
    };

    const postOut = await runSandboxedScript({
      phase: "post",
      request: req,
      response,
      rawBodyBuffer: Buffer.from(bodyText, "utf8"),
      env: {
        activeName: "Dev",
        get: (k) => envStore.get(k),
        set: (k, v) => {
          envStore.set(k, String(v));
        },
        unset: (k) => {
          envStore.delete(k);
        },
        interpolate: (t) => t,
      },
      code: `
        tupa.test("Status is 201", () => {
          expect(tupa.response.status).to.equal(201);
          assert.equal(tupa.response.json.id, 99);
        });
        tupa.test("Async check", async () => {
          await tupa.delay(5);
          expect(tupa.response.json.items).to.have.lengthOf(2);
        });
        tupa.test("Intentional failure", () => {
          expect(1).to.equal(2);
        });
        tupa.visualize("<h1>Item {{id}}</h1>", { id: tupa.response.json.id });
      `,
    });

    expect(postOut.error).toBeUndefined();
    expect(postOut.tests).toHaveLength(3);
    expect(postOut.tests[0]?.passed).toBe(true);
    expect(postOut.tests[1]?.passed).toBe(true);
    expect(postOut.tests[2]?.passed).toBe(false);
    expect(postOut.visualization).toEqual({
      htmlTemplate: "<h1>Item {{id}}</h1>",
      data: { id: 99 },
    });
  });

  test("enforces timeout guard on infinite loops and hanging async scripts", async () => {
    const req = createDefaultRequest();
    const env = {
      activeName: "",
      get: () => undefined,
      set: () => undefined,
      unset: () => undefined,
      interpolate: (t: string) => t,
    };

    const syncTimeout = await runSandboxedScript({
      phase: "pre",
      request: req,
      env,
      timeoutMs: 80,
      code: "while (true) {}",
    });
    expect(syncTimeout.error).toBeDefined();
    expect(syncTimeout.error?.timedOut).toBe(true);

    const asyncTimeout = await runSandboxedScript({
      phase: "pre",
      request: req,
      env,
      timeoutMs: 80,
      code: "await new Promise(() => {});",
    });
    expect(asyncTimeout.error).toBeDefined();
    expect(asyncTimeout.error?.timedOut).toBe(true);
  });
});
