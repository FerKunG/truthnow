import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Route handler tests for the AI explainer. Google's Gemini endpoint is
 * stubbed with `global.fetch`, so these tests never call the real API and
 * never need a real key.
 */

const ORIGINAL_KEY = process.env.GEMINI_API_KEY;

async function loadRoute() {
  vi.resetModules();
  return import("@/app/api/ai-analysis/route");
}

const VALID_BODY = {
  claim: "ดื่มน้ำมะนาวอุ่นทุกเช้ารักษามะเร็งได้ 100%",
  verdict: "misleading",
  basis: "language",
  context: "claim",
  riskScore: 100,
  sensitivity: "balanced",
  signals: [
    {
      label: "กล่าวอ้างการรักษาเกินจริง",
      detail: "ข้อกล่าวอ้างทางการแพทย์ที่กว้างและรุนแรง",
      direction: "risk",
      weight: 23,
    },
  ],
  evidence: [],
};

function postRequest(body: unknown, ip = "198.51.100.7"): Request {
  return new Request("http://localhost/api/ai-analysis", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify(body),
  });
}

function geminiReply(payload: unknown): Response {
  return Response.json({
    candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
  });
}

beforeEach(() => {
  vi.unstubAllGlobals();
  delete process.env.GEMINI_API_KEY;
  delete process.env.GOOGLE_AI_API_KEY;
  delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  const state = globalThis as typeof globalThis & {
    __tnAiCache?: Map<string, unknown>;
    __tnAiRate?: Map<string, unknown>;
  };
  state.__tnAiCache?.clear();
  state.__tnAiRate?.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (ORIGINAL_KEY === undefined) {
    delete process.env.GEMINI_API_KEY;
  } else {
    process.env.GEMINI_API_KEY = ORIGINAL_KEY;
  }
});

describe("GET /api/ai-analysis", () => {
  it("reports unconfigured when no Gemini key is present", async () => {
    const { GET } = await loadRoute();
    const data = await (await GET()).json();
    expect(data.configured).toBe(false);
    expect(data.provider).toBe("google-gemini");
  });

  it("reports configured when the key is present", async () => {
    process.env.GEMINI_API_KEY = "test-key";
    const { GET } = await loadRoute();
    const data = await (await GET()).json();
    expect(data.configured).toBe(true);
  });
});

describe("POST /api/ai-analysis", () => {
  it("returns an honest unconfigured state when no key is set", async () => {
    const { POST } = await loadRoute();
    const response = await POST(postRequest(VALID_BODY));
    const data = await response.json();
    expect(response.status).toBe(200);
    expect(data.status).toBe("unconfigured");
    expect(data.note).toContain("GEMINI_API_KEY");
  });

  it("rejects a missing or too-short claim", async () => {
    process.env.GEMINI_API_KEY = "test-key";
    const { POST } = await loadRoute();
    const response = await POST(postRequest({ ...VALID_BODY, claim: "สั้น" }));
    expect(response.status).toBe(400);
  });

  it("rejects an unknown verdict", async () => {
    process.env.GEMINI_API_KEY = "test-key";
    const { POST } = await loadRoute();
    const response = await POST(postRequest({ ...VALID_BODY, verdict: "true" }));
    expect(response.status).toBe(400);
  });

  it("asks Gemini to explain only, sends the key as a header, and strips URLs", async () => {
    process.env.GEMINI_API_KEY = "test-key";
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;
    let capturedBody = "";
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedInit = init;
      capturedBody = String(init?.body ?? "");
      return geminiReply({
        summary: "ข้อความนี้มีสัญญาณชี้นำหลายอย่าง จึงถูกจัดว่าชวนเข้าใจผิด",
        reasoning: [
          "สัญญาณ “กล่าวอ้างการรักษาเกินจริง” มีน้ำหนัก 23",
          "ดูเพิ่มเติมที่ https://fake.example/link",
        ],
        suggestedQueries: [
          "น้ำมะนาวรักษามะเร็ง จริงหรือไม่",
          "https://fake.example/ignored",
        ],
        caveats: ["ยังไม่มีบทความ Fact Check ประกอบ"],
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { POST } = await loadRoute();
    const response = await POST(postRequest(VALID_BODY));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.status).toBe("ok");
    expect(data.summary).toContain("ชวนเข้าใจผิด");
    expect(data.reasoning[0]).toContain("กล่าวอ้างการรักษาเกินจริง");
    // URLs must never survive from model output.
    expect(JSON.stringify(data)).not.toContain("fake.example");
    expect(data.suggestedQueries).toEqual(["น้ำมะนาวรักษามะเร็ง จริงหรือไม่"]);

    // The key travels in a header, never in the URL or the response body.
    expect(capturedUrl).toContain("generativelanguage.googleapis.com");
    expect(capturedUrl).not.toContain("test-key");
    const headers = capturedInit?.headers as Record<string, string>;
    expect(headers["x-goog-api-key"]).toBe("test-key");
    expect(JSON.stringify(data)).not.toContain("test-key");

    // The prompt must carry the guardrail and the data the model may use.
    expect(capturedBody).toContain("ห้ามสร้าง URL");
    expect(capturedBody).toContain("ชวนเข้าใจผิด");
    expect(capturedBody).toContain("กล่าวอ้างการรักษาเกินจริง");
  });

  it("returns an error status without leaking the key when upstream rejects it", async () => {
    process.env.GEMINI_API_KEY = "test-key";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("forbidden", { status: 403 })),
    );
    const { POST } = await loadRoute();
    const response = await POST(postRequest(VALID_BODY));
    const data = await response.json();
    expect(response.status).toBe(502);
    expect(data.status).toBe("error");
    expect(data.error).toContain("API key");
    expect(JSON.stringify(data)).not.toContain("test-key");
  });

  it("refuses to show a malformed model reply as an explanation", async () => {
    process.env.GEMINI_API_KEY = "test-key";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          candidates: [{ content: { parts: [{ text: "ไม่ใช่ JSON" }] } }],
        }),
      ),
    );
    const { POST } = await loadRoute();
    const response = await POST(postRequest(VALID_BODY));
    const data = await response.json();
    expect(response.status).toBe(502);
    expect(data.status).toBe("error");
    expect(data.summary).toBeUndefined();
  });

  it("rate-limits repeated requests from the same client", async () => {
    process.env.GEMINI_API_KEY = "test-key";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        geminiReply({
          summary: "คำอธิบาย",
          reasoning: ["ข้อ 1"],
          suggestedQueries: ["คำค้น"],
          caveats: ["ข้อจำกัด"],
        }),
      ),
    );
    const { POST } = await loadRoute();
    let last: Response | null = null;
    for (let index = 0; index < 20; index += 1) {
      last = await POST(
        postRequest(
          { ...VALID_BODY, claim: `ข้อกล่าวอ้างทดสอบหมายเลข ${index} ที่ยาวพอ` },
          "203.0.113.99",
        ),
      );
    }
    expect(last?.status).toBe(429);
  });
});
