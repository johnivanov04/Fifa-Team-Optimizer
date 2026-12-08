/**
 * Endpoint security: loopback binding, Host and Origin checks, CSRF header,
 * content type, CORS, body limits, static serving and directory traversal.
 */
import { request } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertLoopback } from "../../src/server/http.js";
import { startServer, tempDir, WRITE_HEADERS, type TestServer } from "./helpers.js";

let s: TestServer;
let outside: { dir: string; cleanup: () => Promise<void> };
let port = 0;

/** Raw request so Host and paths are sent exactly as given. */
function raw(
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; body: string; headers: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: init.method ?? "GET",
        headers: { Host: `127.0.0.1:${String(port)}`, ...init.headers },
      },
      (res) => {
        let body = "";
        res.on("data", (c: Buffer) => (body += c.toString()));
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, body, headers: res.headers });
        });
      },
    );
    req.on("error", reject);
    if (init.body !== undefined) req.write(init.body);
    req.end();
  });
}

beforeAll(async () => {
  outside = await tempDir();
  const web = join(outside.dir, "web");
  await mkdir(join(web, "assets"), { recursive: true });
  await writeFile(join(web, "index.html"), "<!doctype html><title>app</title>");
  await writeFile(join(web, "assets", "app.js"), "console.log(1)");
  await writeFile(join(outside.dir, "secret.json"), '{"secret":true}');
  s = await startServer({ staticDir: web });
  port = Number(new URL(s.base).port);
});
afterAll(async () => {
  await s.close();
  await outside.cleanup();
});

describe("binding", () => {
  it("only allows loopback hosts", () => {
    expect(() => {
      assertLoopback("127.0.0.1");
    }).not.toThrow();
    expect(() => {
      assertLoopback("::1");
    }).not.toThrow();
    expect(() => {
      assertLoopback("localhost");
    }).not.toThrow();
    for (const h of ["0.0.0.0", "::", "192.168.1.10", "example.com"])
      expect(() => {
        assertLoopback(h);
      }).toThrow(/loopback/);
  });
});

describe("request checks", () => {
  it("rejects non-loopback Host headers (DNS rebinding)", async () => {
    for (const host of ["evil.example", "evil.example:4127", "192.168.0.5"]) {
      const r = await raw("/api/status", { headers: { Host: host } });
      expect(r.status, host).toBe(421);
    }
    expect(
      (await raw("/api/status", { headers: { Host: `localhost:${String(port)}` } })).status,
    ).toBe(200);
  });

  it("rejects untrusted origins, including on reads", async () => {
    const r = await raw("/api/status", { headers: { Origin: "http://evil.example" } });
    expect(r.status).toBe(403);
    const same = await raw("/api/status", {
      headers: { Origin: `http://127.0.0.1:${String(port)}` },
    });
    expect(same.status).toBe(200);
    const xs = await raw("/api/status", { headers: { "Sec-Fetch-Site": "cross-site" } });
    expect(xs.status).toBe(403);
  });

  it("requires the client header and JSON content type on state-changing requests", async () => {
    const body = JSON.stringify({ name: "x", jobId: "0123456789abcdef", rank: 1 });
    const noHeader = await raw("/api/squads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    expect(noHeader.status).toBe(403);
    // A simple cross-site form post (text/plain) is rejected.
    const form = await raw("/api/squads", {
      method: "POST",
      headers: { "Content-Type": "text/plain", "X-FC27-Client": "web" },
      body,
    });
    expect(form.status).toBe(415);
    const del = await raw("/api/squads/0123456789abcdef", { method: "DELETE" });
    expect(del.status).toBe(403);
    const put = await raw("/api/preferences", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(put.status).toBe(403);
  });

  it("never approves CORS preflights or sends CORS headers", async () => {
    const r = await raw("/api/optimize", {
      method: "OPTIONS",
      headers: {
        Origin: `http://127.0.0.1:${String(port)}`,
        "Access-Control-Request-Method": "POST",
      },
    });
    expect(r.status).toBe(405);
    expect(r.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("limits JSON bodies and rejects malformed JSON", async () => {
    const big = await raw("/api/preferences", {
      method: "PUT",
      headers: { ...WRITE_HEADERS },
      body: JSON.stringify({ pad: "x".repeat(300 * 1024) }),
    });
    expect(big.status).toBe(413);
    const bad = await raw("/api/preferences", {
      method: "PUT",
      headers: { ...WRITE_HEADERS },
      body: "{oops",
    });
    expect(bad.status).toBe(400);
  });

  it("returns 404/405 for unknown routes and wrong methods without leaking internals", async () => {
    expect((await raw("/api/nope")).status).toBe(404);
    const m = await raw("/api/status", { method: "DELETE", headers: WRITE_HEADERS });
    expect(m.status).toBe(405);
    expect(m.body).not.toMatch(/at .*\.ts|Error:/);
  });
});

describe("static files", () => {
  it("serves the app with security headers", async () => {
    const r = await raw("/");
    expect(r.status).toBe(200);
    expect(r.body).toMatch(/<title>app<\/title>/);
    expect(String(r.headers["content-security-policy"])).toMatch(/default-src 'self'/);
    expect(String(r.headers["content-security-policy"])).toMatch(/connect-src 'self'/);
    expect(r.headers["x-frame-options"]).toBe("DENY");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["referrer-policy"]).toBe("no-referrer");
    const js = await raw("/assets/app.js");
    expect(js.status).toBe(200);
    expect(String(js.headers["content-type"])).toMatch(/javascript/);
  });

  it("prevents directory traversal in every encoding", async () => {
    const attempts = [
      "/../secret.json",
      "/assets/../../secret.json",
      "/%2e%2e/secret.json",
      "/%2E%2E%2Fsecret.json",
      "/assets/%2e%2e%2f%2e%2e%2fsecret.json",
      "/..%5csecret.json",
      "/%00secret.json",
      "/%c0%ae%c0%ae/secret.json",
    ];
    for (const p of attempts) {
      const r = await raw(p);
      expect(r.body, p).not.toMatch(/secret/);
      expect([400, 404], p).toContain(r.status);
    }
  });

  it("does not serve files outside the build or with unknown types", async () => {
    expect((await raw("/missing.js")).status).toBe(404);
    expect((await raw("/data/snapshots/x.json")).status).toBe(404);
    // Unknown extensionless paths fall back to the app shell (hash routing).
    expect((await raw("/club")).body).toMatch(/<title>app<\/title>/);
    const post = await raw("/index.html", { method: "POST", headers: WRITE_HEADERS, body: "{}" });
    expect(post.status).toBe(405);
  });
});
