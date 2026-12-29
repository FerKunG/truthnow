"use client";

import { useEffect, useRef, useState } from "react";
import {
  Bot,
  ExternalLink,
  Lightbulb,
  LoaderCircle,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  TriangleAlert,
} from "lucide-react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InlineHint } from "@/components/shared";
import {
  AI_PROVIDER_LABEL,
  buildAiPayload,
  requestAiExplanation,
} from "@/lib/ai";
import type { AiExplanation, AnalysisResult } from "@/lib/types";

export function AiExplainer({
  result,
  scanId,
}: {
  result: AnalysisResult;
  scanId: string;
}) {
  const [ai, setAi] = useState<AiExplanation | null>(null);
  const [loading, setLoading] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setAi(null);
    setLoading(false);
    abortRef.current?.abort();
    abortRef.current = null;
    return () => {
      abortRef.current?.abort();
    };
  }, [scanId]);

  async function run() {
    if (loading) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    const next = await requestAiExplanation(buildAiPayload(result), {
      signal: controller.signal,
    });
    if (controller.signal.aborted) return;
    setAi(next);
    setLoading(false);
  }

  return (
    <Card className="p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-secondary text-primary">
            <Bot className="size-4" aria-hidden="true" />
          </span>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-[16px] font-bold tracking-[-0.015em] text-ink">
                ผู้ช่วย AI อธิบายผล
              </h2>
              <InlineHint label="เกี่ยวกับผู้ช่วย AI">
                AI จะได้รับเฉพาะข้อความข้อกล่าวอ้าง สัญญาณภาษา และรายชื่อบทความ
                Fact Check ที่ใช้ประกอบผลนี้ — ไม่ได้รับประวัติ ไฟล์ภาพ หรือการตั้งค่าของคุณ
                และ AI ไม่ได้เป็นผู้ตัดสินว่าข้อความจริงหรือเท็จ
              </InlineHint>
            </div>
            <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
              ให้ AI ช่วยเรียบเรียงคำอธิบายและเสนอคำค้นสำหรับไปตรวจต่อ — ไม่เปลี่ยนสถานะผล
            </p>
          </div>
        </div>
        <Badge variant="outline" className="shrink-0 gap-1 text-[9.5px]">
          <Sparkles className="size-3" aria-hidden="true" />
          AI ช่วยอธิบาย · ไม่ใช่คำตัดสิน
        </Badge>
      </div>

      <div className="mt-3" aria-live="polite">
        {!ai && !loading && (
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-dashed border-border bg-subtle/50 px-3.5 py-3">
            <div className="min-w-0">
              <p className="text-[11.5px] font-medium text-ink">
                อยากได้คำอธิบายที่อ่านง่ายขึ้นหรือคำค้นสำหรับตรวจต่อ?
              </p>
              <p className="mt-0.5 text-[10.5px] leading-relaxed text-muted">
                ระบบจะส่งข้อกล่าวอ้าง สัญญาณภาษา และบทความที่ใช้ประกอบผลไปยัง {AI_PROVIDER_LABEL}{" "}
                เมื่อคุณกดปุ่ม — ผลการตรวจด้านบนจะไม่ถูกแก้ไข
              </p>
            </div>
            <Button variant="outline" size="sm" onClick={run}>
              <Sparkles aria-hidden="true" />
              ให้ AI อธิบายผลนี้
            </Button>
          </div>
        )}

        {loading && (
          <div className="flex items-center gap-2.5 rounded-lg border border-border bg-subtle/50 px-3.5 py-3 text-[11.5px] text-muted">
            <LoaderCircle className="size-4 animate-spin text-primary" aria-hidden="true" />
            กำลังให้ AI เรียบเรียงคำอธิบาย…
          </div>
        )}

        {ai && !loading && ai.status === "unconfigured" && (
          <div className="flex items-start gap-2.5 rounded-lg border border-unverified-border bg-unverified-bg/60 px-3.5 py-3">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-unverified-strong" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-[11.5px] font-semibold text-unverified-strong">
                ยังไม่ได้เชื่อมต่อผู้ช่วย AI
              </p>
              <p className="mt-0.5 text-[10.5px] leading-relaxed text-ink-soft">{ai.note}</p>
              <p className="mt-1 text-[10px] leading-relaxed text-muted">
                ผู้ดูแล deployment ต้องตั้งค่า{" "}
                <code className="font-display text-[9.5px]">GEMINI_API_KEY</code>{" "}
                (ไม่บังคับ — ถ้าไม่ตั้ง ระบบจะยังใช้กติกาในเครื่องและหลักฐาน Fact Check ได้ตามปกติ)
              </p>
            </div>
          </div>
        )}

        {ai && !loading && ai.status === "error" && (
          <div className="flex items-start gap-2.5 rounded-lg border border-misleading-border bg-misleading-bg/50 px-3.5 py-3">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-misleading-strong" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-[11.5px] font-semibold text-misleading-strong">
                เรียกผู้ช่วย AI ไม่สำเร็จ
              </p>
              <p className="mt-0.5 text-[10.5px] leading-relaxed text-ink-soft">
                {ai.error ?? ai.note}
              </p>
              <Button variant="outline" size="xs" className="mt-2" onClick={run}>
                <RefreshCw aria-hidden="true" />
                ลองอีกครั้ง
              </Button>
            </div>
          </div>
        )}

        {ai && !loading && ai.status === "ok" && (
          <div className="mt-3 space-y-3">
            {ai.summary && (
              <p className="rounded-lg border border-border bg-white px-3.5 py-3 text-[12.5px] leading-relaxed text-ink">
                {ai.summary}
              </p>
            )}

            {ai.reasoning && ai.reasoning.length > 0 && (
              <div>
                <p className="flex items-center gap-1.5 text-[11px] font-semibold text-ink-soft">
                  <Lightbulb className="size-3.5 text-primary" aria-hidden="true" />
                  คำอธิบายประกอบผล
                </p>
                <ul className="mt-1.5 space-y-1.5">
                  {ai.reasoning.map((line, index) => (
                    <li
                      key={`${index}-${line.slice(0, 24)}`}
                      className="flex items-start gap-2 rounded-md border border-border/70 bg-subtle/40 px-3 py-2 text-[11.5px] leading-relaxed text-ink-soft"
                    >
                      <span className="num mt-0.5 text-[9.5px] text-muted">
                        {String(index + 1).padStart(2, "0")}
                      </span>
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {ai.suggestedQueries && ai.suggestedQueries.length > 0 && (
              <div>
                <p className="flex items-center gap-1.5 text-[11px] font-semibold text-ink-soft">
                  <Search className="size-3.5 text-primary" aria-hidden="true" />
                  คำค้นที่ควรลองตรวจต่อ
                </p>
                <ul className="mt-1.5 flex flex-wrap gap-1.5">
                  {ai.suggestedQueries.map((query) => (
                    <li key={query}>
                      <a
                        href={`https://www.google.com/search?q=${encodeURIComponent(query)}`}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="inline-flex items-center gap-1.5 rounded-md border border-border bg-white px-2.5 py-1.5 text-[10.5px] font-medium text-ink transition-colors hover:border-blue-200 hover:bg-subtle hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {query}
                        <ExternalLink className="size-3 shrink-0 text-muted" aria-hidden="true" />
                      </a>
                    </li>
                  ))}
                </ul>
                <p className="mt-1.5 text-[10px] leading-relaxed text-muted">
                  คำค้นเหล่านี้ AI เสนอเป็นแนวทางให้คุณไปค้นเอง ระบบไม่ได้ยืนยันผลลัพธ์ที่จะพบ
                </p>
              </div>
            )}

            {ai.caveats && ai.caveats.length > 0 && (
              <div>
                <p className="flex items-center gap-1.5 text-[11px] font-semibold text-ink-soft">
                  <ShieldAlert className="size-3.5 text-unverified-strong" aria-hidden="true" />
                  ข้อจำกัดของคำอธิบายนี้
                </p>
                <ul className="mt-1.5 space-y-1">
                  {ai.caveats.map((line, index) => (
                    <li
                      key={`${index}-${line.slice(0, 24)}`}
                      className="flex items-start gap-2 text-[10.5px] leading-relaxed text-muted"
                    >
                      <span className="mt-1.5 size-1 shrink-0 rounded-full bg-muted-light" aria-hidden="true" />
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
              <p className="text-[10px] leading-relaxed text-muted">
                {ai.note}
                {ai.model ? ` (โมเดล: ${ai.model})` : ""}
              </p>
              <Button variant="ghost" size="xs" onClick={run}>
                <RefreshCw aria-hidden="true" />
                อธิบายใหม่
              </Button>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
