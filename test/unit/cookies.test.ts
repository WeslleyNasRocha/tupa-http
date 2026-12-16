import { describe, expect, test } from "bun:test";
import { CookieJar } from "../../src/core/cookies";

describe("RFC 6265 Cookie Jar", () => {
  test("captures Set-Cookie, matches domain/path/Secure/expiry, and supports dotted cookie names", () => {
    const jar = new CookieJar();
    const now = new Date("2026-06-01T12:00:00.000Z");

    jar.storeSetCookies(
      "https://api.example.com/v1/login",
      [
        ".AspNetCore.Session=abc.123; Path=/; HttpOnly",
        "shared=yes; Domain=example.com; Path=/v1",
        "secureOnly=topsecret; Path=/; Secure",
        "shortLived=bye; Max-Age=60; Path=/",
      ],
      now,
    );

    // Matching HTTPS request on /v1/profile gets all 4 cookies
    const httpsMatches = jar.getMatchingCookies("https://api.example.com/v1/profile", now);
    expect(httpsMatches.map((c) => c.name).sort()).toEqual([
      ".AspNetCore.Session",
      "secureOnly",
      "shared",
      "shortLived",
    ]);

    // HTTP request excludes Secure cookie
    const httpMatches = jar.getMatchingCookies("http://api.example.com/v1/profile", now);
    expect(httpMatches.some((c) => c.name === "secureOnly")).toBe(false);

    // Sibling subdomain gets domain cookie `shared`, NOT host-only `.AspNetCore.Session`
    const subMatches = jar.getMatchingCookies("https://sub.example.com/v1/data", now);
    expect(subMatches.map((c) => c.name)).toEqual(["shared"]);

    // Non-matching path `/v2` excludes `Path=/v1`
    const v2Matches = jar.getMatchingCookies("https://api.example.com/v2/data", now);
    expect(v2Matches.some((c) => c.name === "shared")).toBe(false);

    // After 61 seconds `shortLived` expires
    const later = new Date(now.getTime() + 61_000);
    expect(
      jar.getMatchingCookies("https://api.example.com/v1/profile", later).some((c) => c.name === "shortLived"),
    ).toBe(false);

    // Max-Age=0 deletes cookie immediately
    jar.storeSetCookies("https://api.example.com/v1/logout", [".AspNetCore.Session=; Max-Age=0; Path=/"], later);
    expect(
      jar.getMatchingCookies("https://api.example.com/v1/profile", later).some((c) => c.name === ".AspNetCore.Session"),
    ).toBe(false);
  });

  test("merges manual Cookie header overriding same-named jar cookies while keeping others", () => {
    const jar = new CookieJar();
    jar.storeSetCookies("http://localhost:3000/", ["a=fromJar; Path=/", "b=keepMe; Path=/"]);

    const merged = jar.buildCookieHeader("http://localhost:3000/api", "a=fromManual; c=extra");
    expect(merged).toBe("a=fromManual; b=keepMe; c=extra");
  });
});
