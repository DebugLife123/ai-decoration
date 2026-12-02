import { setTimeout as delay } from "node:timers/promises";

export type AiGatewayConfig = { baseUrl: string; apiKey: string; model: string; timeoutMs?: number };

const DEFAULT_TIMEOUT_MS = 90_000;
const RETRYABLE_STATUSES = new Set([408, 429, 502, 503, 504, 524]);
const TIMEOUT_STATUSES = new Set([408, 504, 524]);

class AiTimeoutError extends Error {}

export function isAiTimeoutError(error: unknown) {
    return error instanceof AiTimeoutError
        || (error instanceof Error && "status" in error && TIMEOUT_STATUSES.has(Number(error.status)));
}

export function parseAiJsonObject(text: string): Record<string, unknown> {
    const raw = text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "").trim();
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start === -1 || end < start || raw.startsWith("[")) throw new SyntaxError("AI 未返回可解析的 JSON 对象。");
    return JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
}

function baseUrl(value: string) { return value.replace(/\/+$/, "").replace(/\/v1$/, ""); }

export function upstreamErrorMessage(status: number) {
    if (TIMEOUT_STATUSES.has(status)) return `模型服务响应超时（${status}），本次请求未完成，请稍后重试。`;
    if ([401, 403].includes(status)) return "AI 服务鉴权失败，请检查服务端密钥或模型权限。";
    if (status === 429) return "AI 服务当前繁忙，请稍后重试。";
    return `AI 服务暂时不可用（${status}），请稍后重试。`;
}

export async function callAiChat(config: AiGatewayConfig, body: unknown, signal?: AbortSignal) {
    const timeoutMs = config.timeoutMs || DEFAULT_TIMEOUT_MS;
    let lastError: unknown;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
        signal?.throwIfAborted();
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), timeoutMs);
        let responseReceived = false;
        try {
            const response = await fetch(`${baseUrl(config.baseUrl)}/v1/chat/completions`, {
                method: "POST",
                headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
                body: JSON.stringify(body),
                signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
            });
            responseReceived = true;
            if (!response.ok) {
                await response.body?.cancel();
                const error = new Error(upstreamErrorMessage(response.status));
                (error as Error & { status?: number }).status = response.status;
                throw error;
            }
            return await response.json();
        } catch (error) {
            signal?.throwIfAborted();
            lastError = error;
            const status = typeof error === "object" && error && "status" in error ? Number((error as { status?: unknown }).status) : undefined;
            const retryable = attempt < 2 && (status !== undefined ? RETRYABLE_STATUSES.has(status) : !responseReceived && !(error instanceof Error && error.name === "AbortError"));
            if (retryable) {
                await delay(700 * attempt, undefined, { signal });
                continue;
            }
            if (error instanceof Error && error.name === "AbortError") throw new AiTimeoutError(`AI 请求超过 ${Math.round(timeoutMs / 1000)} 秒，本次请求未完成，请稍后重试。`);
            throw error instanceof Error ? error : new Error("AI 请求失败，请稍后重试。");
        } finally {
            clearTimeout(timeout);
        }
    }
    throw lastError instanceof Error ? lastError : new Error("AI 请求失败，请稍后重试。");
}
