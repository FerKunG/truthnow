import { isRelevantEvidence } from "@/lib/evidence";
import type { AiExplanation, AnalysisResult } from "@/lib/types";

export const AI_PROVIDER_LABEL = "Google Gemini";

export interface AiRequestPayload {
  claim: string;
  verdict: AnalysisResult["verdict"];
  basis: NonNullable<AnalysisResult["basis"]>;
  context: NonNullable<AnalysisResult["context"]>;
  riskScore: number;
  sensitivity: AnalysisResult["sensitivity"];
  signals: {
    label: string;
    detail: string;
    direction: string;
    weight: number;
  }[];
  evidence: {
    title: string;
    publisher: string;
    rating: string;
    ratingGroup: string;
    reviewDate?: string;
    similarity: number;
  }[];
}

/**
 * Only the data the result page already shows is sent to the AI layer:
 * the claim text, the local signals and the fact-check articles that were
 * actually used (similarity ≥ threshold). History, image files, metadata and
 * user settings are never included.
 */
export function buildAiPayload(result: AnalysisResult): AiRequestPayload {
  return {
    claim: result.claim,
    verdict: result.verdict,
    basis: result.basis ?? "language",
    context: result.context ?? "claim",
    riskScore: result.riskScore,
    sensitivity: result.sensitivity,
    signals: result.signals.map((signal) => ({
      label: signal.label,
      detail: signal.detail,
      direction: signal.direction,
      weight: signal.weight,
    })),
    evidence: (result.evidence?.items ?? [])
      .filter(isRelevantEvidence)
      .map((item) => ({
        title: item.title,
        publisher: item.publisher,
        rating: item.rating,
        ratingGroup: item.ratingGroup,
        reviewDate: item.reviewDate,
        similarity: item.similarity,
      })),
  };
}

function makeAiError(message: string): AiExplanation {
  return {
    status: "error",
    provider: "google-gemini",
    generatedAt: new Date().toISOString(),
    note: "เรียกผู้ช่วย AI ไม่สำเร็จ ผลการตรวจด้านบนไม่ได้เปลี่ยนแปลง",
    error: message,
  };
}

export async function requestAiExplanation(
  payload: AiRequestPayload,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<AiExplanation> {
  const controller = new AbortController();
  const timeout = window.setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? 16000,
  );
  const abortFromCaller = () => controller.abort();
  options.signal?.addEventListener("abort", abortFromCaller, { once: true });

  try {
    const response = await fetch("/api/ai-analysis", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const data = (await response.json().catch(() => null)) as
      | (AiExplanation & { error?: string })
      | null;
    if (!response.ok) {
      return makeAiError(
        data?.error ?? `เซิร์ฟเวอร์ตอบกลับสถานะ ${response.status}`,
      );
    }
    if (!data || typeof data.status !== "string") {
      return makeAiError("รูปแบบผลตอบกลับจากเซิร์ฟเวอร์ไม่ถูกต้อง");
    }
    return data;
  } catch {
    return makeAiError(
      controller.signal.aborted
        ? "หมดเวลาหรือคำขอถูกยกเลิก"
        : "เชื่อมต่อบริการ AI ไม่ได้",
    );
  } finally {
    window.clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abortFromCaller);
  }
}
