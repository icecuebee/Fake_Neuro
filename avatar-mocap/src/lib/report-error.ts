/**
 * 前端报错回传：页面里一旦出异常，就把错误发回本地语义服务，写进
 * bridge/logs/frontend-error.jsonl。这样不用打开浏览器控制台也能知道哪儿坏了。
 */

export interface ClientError {
  kind: string;
  message: string;
  stack?: string;
  extra?: unknown;
}

export function reportClientError(error: ClientError): void {
  try {
    const body = JSON.stringify({
      ...error,
      url: typeof location !== "undefined" ? location.href : "",
      ua: typeof navigator !== "undefined" ? navigator.userAgent : "",
      at: new Date().toISOString(),
    });
    void fetch("/api/client-error", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: true,
    }).catch(() => {});
  } catch {
    /* 回传本身失败就算了，别再抛异常 */
  }
}

/** 装上全局兜底：任何没人接的异常都回传一份 */
export function installGlobalErrorReporting(): void {
  window.addEventListener("error", (event) => {
    reportClientError({
      kind: "window.error",
      message: event.message || String(event.error) || "未知错误",
      stack: event.error instanceof Error ? event.error.stack : undefined,
    });
  });

  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason as unknown;
    const err = reason instanceof Error ? reason : undefined;
    reportClientError({
      kind: "unhandledrejection",
      message: err ? err.message : String(reason),
      stack: err?.stack,
    });
  });
}
