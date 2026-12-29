import type {
  AiExplanation,
  EvidenceRating,
  Verdict,
} from "@/lib/types";

export const dynamic = "force-dynamic";

const GOOGLE_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";
const DEFAULT_MODEL = "gemini-2.5-flash";
const CACHE_TTL_MS = 10 * 60 * 1000;
const RATE_LIMIT = 15;
const RATE_WINDOW_MS = 60 * 1000;
const MAX_CLAIM_LENGTH = 1200;

interface IncomingSignal {
  label?: unknown;
  detail?: unknown;
  direction?: unknown;
  weight?: unknown;
}

interface IncomingEvidence {
  title?: unknown;
  publisher?: unknown;
  rating?: unknown;
  ratingGroup?: unknown;
  reviewDate?: unknown;
  similarity?: unknown;
}

interface Payload {
  claim: string;
  verdict: Verdict;
  basis: string;
  context: string;
  riskScore: number;
  sensitivity: string;
  signals: { label: string; detail: string; direction: string; weight: number }[];
  evidence: {
    title: string;
    publisher: string;
    rating: string;
    ratingGroup: string;
    reviewDate: string;
    similarity: number;
  }[];
}

interface CacheEntry {
  expiresAt: number;
  result: AiExplanation;
}

const globalState = globalThis as typeof globalThis & {
  __tnAiCache?: Map<string, CacheEntry>;
  __tnAiRate?: Map<string, { count: number; resetAt: number }>;
};

const cache = (globalState.__tnAiCache ??= new Map());
const rateBuckets = (globalState.__tnAiRate ??= new Map());

const VERDICT_LABEL: Record<Verdict, string> = {
  verified: "พบแหล่งอ้างอิง",
  misleading: "ชวนเข้าใจผิด",
  unverified: "ยังตรวจสอบไม่ได้",
  insufficient: "ข้อมูลไม่พอ",
};

function getApiKey(): string | undefined {
  return (
    process.env.GEMINI_API_KEY?.trim() ||
    process.env.GOOGLE_AI_API_KEY?.trim() ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() ||
    undefined
  );
}

function getModel(): string {
  return process.env.GEMINI_MODEL?.trim() || DEFAULT_MODEL;
}

function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]?.trim() || "unknown";
  return request.headers.get("x-real-ip")?.trim() || "local";
}

function isRateLimited(request: Request): boolean {
  const now = Date.now();
  if (rateBuckets.size > 500) {
    for (const [key, value] of rateBuckets) {
      if (value.resetAt < now) rateBuckets.delete(key);
    }
  }
  const key = clientIp(request);
  const bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt < now) {
    rateBuckets.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return false;
  }
  if (bucket.count >= RATE_LIMIT) return true;
  bucket.count += 1;
  return false;
}

function text(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

function parsePayload(body: unknown): Payload | null {
  if (!body || typeof body !== "object") return null;
  const raw = body as Record<string, unknown>;
  const claim = text(raw.claim, MAX_CLAIM_LENGTH);
  if (claim.length < 8) return null;

  const verdict = raw.verdict;
  if (
    verdict !== "verified" &&
    verdict !== "misleading" &&
    verdict !== "unverified" &&
    verdict !== "insufficient"
  ) {
    return null;
  }

  const signals = (Array.isArray(raw.signals) ? raw.signals : [])
    .slice(0, 20)
    .map((item) => item as IncomingSignal)
    .filter((item) => item && typeof item === "object")
    .map((item) => ({
      label: text(item.label, 120),
      detail: text(item.detail, 320),
      direction: item.direction === "support" ? "support" : "risk",
      weight: typeof item.weight === "number" && Number.isFinite(item.weight) ? item.weight : 0,
    }))
    .filter((item) => item.label);

  const evidence = (Array.isArray(raw.evidence) ? raw.evidence : [])
    .slice(0, 8)
    .map((item) => item as IncomingEvidence)
    .filter((item) => item && typeof item === "object")
    .map((item) => {
      const group = item.ratingGroup;
      const ratingGroup: EvidenceRating =
        group === "refutes" || group === "supports" || group === "mixed"
          ? group
          : "unrated";
      return {
        title: text(item.title, 200),
        publisher: text(item.publisher, 100),
        rating: text(item.rating, 80),
        ratingGroup,
        reviewDate: text(item.reviewDate, 20),
        similarity:
          typeof item.similarity === "number" && Number.isFinite(item.similarity)
            ? Math.round(item.similarity)
            : 0,
      };
    })
    .filter((item) => item.title && item.publisher);

  return {
    claim,
    verdict,
    basis: text(raw.basis, 30) || "language",
    context: raw.context === "debunk" ? "debunk" : "claim",
    riskScore:
      typeof raw.riskScore === "number" && Number.isFinite(raw.riskScore)
        ? Math.round(raw.riskScore)
        : 0,
    sensitivity: text(raw.sensitivity, 20) || "balanced",
    signals,
    evidence,
  };
}

const SYSTEM_PROMPT = `คุณคือผู้ช่วยอธิบายผลของ TruthNOW ซึ่งเป็นเครื่องมือตรวจข้อความที่ใช้กติกาภาษาในเครื่องและฐานข้อมูล Fact Check ภายนอก
หน้าที่ของคุณคือ "อธิบาย" ผลที่มีอยู่แล้วให้ผู้อ่านเข้าใจง่ายขึ้นเท่านั้น คุณไม่ใช่ผู้ตัดสินข้อเท็จจริง

กฎที่ห้ามละเมิดเด็ดขาด:
1. ห้ามตัดสินว่าข้อความจริงหรือเท็จ และห้ามเปลี่ยนสถานะผล (verdict) ที่ได้รับ
2. ห้ามเพิ่มข้อเท็จจริง ตัวเลข ชื่อบุคคล หน่วยงาน วันที่ หรือแหล่งข่าวที่ไม่มีอยู่ในข้อมูลที่ให้มา
3. ห้ามสร้าง URL หรือลิงก์ใด ๆ
4. ถ้าอ้างถึงบทความ Fact Check ต้องระบุชื่อผู้เผยแพร่และคำตัดสินดิบตามที่ให้มา และพูดถึงในฐานะ "คำตัดสินของผู้เผยแพร่" ไม่ใช่ของ TruthNOW
5. ถ้าไม่มีบทความ Fact Check ให้บอกชัดว่าผลมาจากสัญญาณภาษาในข้อความเท่านั้น ไม่ใช่การยืนยันข้อเท็จจริง
6. ถ้าข้อมูลไม่พอให้พูดว่าข้อมูลไม่พอ ไม่ต้องเดา
7. ตอบเป็นภาษาไทย กระชับ เป็นกลาง และเข้าใจง่าย

ตอบเป็น JSON ตามรูปแบบนี้เท่านั้น:
{
  "summary": "สรุปสถานะผลและเหตุผลหลัก 1-3 ประโยค",
  "reasoning": ["ประเด็นอธิบาย 2-5 ข้อ แต่ละข้ออ้างอิงสัญญาณหรือบทความที่ให้มา"],
  "suggestedQueries": ["คำค้นภาษาไทย 3-5 คำค้นที่ช่วยให้ผู้ใช้ไปตรวจต่อด้วยตนเอง (ห้ามเป็น URL)"],
  "caveats": ["ข้อจำกัดหรือสิ่งที่ยังยืนยันไม่ได้ 1-3 ข้อ"]
}`;

function buildUserPrompt(payload: Payload): string {
  const data = {
    claim: payload.claim,
    engineResult: {
      verdictCode: payload.verdict,
      verdictLabel: VERDICT_LABEL[payload.verdict],
      basis: payload.basis,
      context: payload.context === "debunk" ? "debunk_or_warning_post" : "claim_post",
      riskScoreOutOf100: payload.riskScore,
      sensitivity: payload.sensitivity,
    },
    languageSignals: payload.signals,
    factCheckArticlesFound: payload.evidence,
  };
  return `นี่คือข้อมูลจริงจากระบบ ให้คุณอธิบายตามกฎ:\n\n${JSON.stringify(data, null, 2)}`;
}

async function callGemini(
  payload: Payload,
  apiKey: string,
  model: string,
): Promise<string> {
  const url = `${GOOGLE_ENDPOINT}/${encodeURIComponent(model)}:generateContent`;
  const response = await fetch(url, {
    method: "POST",
    signal: AbortSignal.timeout(12000),
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{ role: "user", parts: [{ text: buildUserPrompt(payload) }] }],
      generationConfig: {
        responseMimeType: "application/json",
        temperature: 0.2,
        maxOutputTokens: 1200,
      },
    }),
  });

  if (!response.ok) {
    const error = new Error(`upstream-${response.status}`);
    (error as Error & { status?: number }).status = response.status;
    throw error;
  }

  const data = (await response.json()) as {
    candidates?: { content?: { parts?: { text?: unknown }[] } }[];
  };
  const parts = data.candidates?.[0]?.content?.parts ?? [];
  return parts
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .join("")
    .trim();
}

function stripUrls(value: string): string {
  return value.replace(/https?:\/\/\S+/gi, "").replace(/\s+/g, " ").trim();
}

function stringList(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => stripUrls(item).slice(0, maxLength))
    .filter(Boolean)
    .slice(0, maxItems);
}

function parseModelJson(raw: string): {
  summary?: string;
  reasoning?: string[];
  suggestedQueries?: string[];
  caveats?: string[];
} | null {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const value = parsed as Record<string, unknown>;
  const summary =
    typeof value.summary === "string" ? stripUrls(value.summary).slice(0, 700) : "";
  const reasoning = stringList(value.reasoning, 5, 400);
  const suggestedQueries = stringList(value.suggestedQueries, 5, 140);
  const caveats = stringList(value.caveats, 3, 300);
  if (!summary && reasoning.length === 0) return null;
  return {
    summary: summary || undefined,
    reasoning,
    suggestedQueries,
    caveats,
  };
}

function errorMessage(status?: number): string {
  if (status === 400 || status === 403) {
    return "API key ของ Gemini ไม่ถูกต้อง หรือยังไม่ได้เปิดใช้ Generative Language API";
  }
  if (status === 429) {
    return "ถึงขีดจำกัดการเรียก AI ชั่วคราว กรุณาลองใหม่ภายหลัง";
  }
  if (status && status >= 500) {
    return "บริการ AI ตอบกลับผิดพลาด กรุณาลองใหม่ภายหลัง";
  }
  return "เชื่อมต่อบริการ AI ไม่ได้ กรุณาตรวจการเชื่อมต่อแล้วลองใหม่";
}

function cacheKey(payload: Payload): string {
  return JSON.stringify([
    payload.claim,
    payload.verdict,
    payload.basis,
    payload.context,
    payload.riskScore,
    payload.evidence.map((item) => [item.title, item.publisher, item.rating]),
  ]);
}

export async function GET() {
  return Response.json(
    {
      configured: Boolean(getApiKey()),
      provider: "google-gemini",
      providerLabel: "Google Gemini",
      model: getModel(),
      note: getApiKey()
        ? "เซิร์ฟเวอร์นี้ตั้งค่าผู้ช่วย AI (Gemini) แล้ว"
        : "ยังไม่ได้ตั้งค่า GEMINI_API_KEY — ปุ่มให้ AI ช่วยอธิบายจะยังใช้ไม่ได้",
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request) {
  if (isRateLimited(request)) {
    return Response.json(
      {
        status: "error",
        provider: "google-gemini",
        generatedAt: new Date().toISOString(),
        note: "คำขอถี่เกินไป กรุณารอสักครู่แล้วลองใหม่",
        error: "rate-limited",
      } satisfies AiExplanation,
      { status: 429, headers: { "Cache-Control": "no-store" } },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { error: "รูปแบบคำขอไม่ถูกต้อง" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const payload = parsePayload(body);
  if (!payload) {
    return Response.json(
      { error: "ข้อมูลสำหรับให้ AI อธิบายไม่ครบหรือไม่ถูกต้อง" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const key = cacheKey(payload);
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return Response.json(cached.result, {
      headers: { "Cache-Control": "no-store", "X-Ai-Cache": "hit" },
    });
  }

  const apiKey = getApiKey();
  if (!apiKey) {
    return Response.json(
      {
        status: "unconfigured",
        provider: "google-gemini",
        generatedAt: new Date().toISOString(),
        note: "เซิร์ฟเวอร์นี้ยังไม่ได้ตั้งค่า GEMINI_API_KEY จึงยังไม่มีผู้ช่วย AI อธิบายผล — ผลการตรวจด้านบนไม่ได้เปลี่ยนแปลง",
      } satisfies AiExplanation,
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  const model = getModel();
  try {
    const raw = await callGemini(payload, apiKey, model);
    const parsed = parseModelJson(raw);
    if (!parsed) {
      return Response.json(
        {
          status: "error",
          provider: "google-gemini",
          model,
          generatedAt: new Date().toISOString(),
          note: "AI ตอบกลับในรูปแบบที่อ่านไม่ได้ ระบบจึงไม่แสดงคำอธิบาย",
          error: "AI ตอบกลับในรูปแบบที่ไม่สามารถอ่านได้",
        } satisfies AiExplanation,
        { status: 502, headers: { "Cache-Control": "no-store" } },
      );
    }

    const result: AiExplanation = {
      status: "ok",
      provider: "google-gemini",
      model,
      generatedAt: new Date().toISOString(),
      summary: parsed.summary,
      reasoning: parsed.reasoning,
      suggestedQueries: parsed.suggestedQueries,
      caveats: parsed.caveats,
      note: "คำอธิบายนี้สร้างโดย AI จากข้อมูลผลตรวจและบทความที่ระบบส่งให้เท่านั้น ไม่ใช่คำตัดสินข้อเท็จจริง",
    };
    cache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, result });
    return Response.json(result, {
      headers: { "Cache-Control": "no-store", "X-Ai-Cache": "miss" },
    });
  } catch (error) {
    const status = (error as Error & { status?: number }).status;
    return Response.json(
      {
        status: "error",
        provider: "google-gemini",
        model,
        generatedAt: new Date().toISOString(),
        note: "เรียกผู้ช่วย AI ไม่สำเร็จ ผลการตรวจด้านบนไม่ได้เปลี่ยนแปลง",
        error: errorMessage(status),
      } satisfies AiExplanation,
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
