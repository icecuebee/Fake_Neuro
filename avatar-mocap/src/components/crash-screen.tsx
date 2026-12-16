import { reportClientError } from "@/lib/report-error";

interface Props {
  title?: string;
  hint?: string;
  error?: unknown;
}

function errorText(error: unknown): string {
  if (!error) return "";
  if (error instanceof Error) return `${error.name}: ${error.message}\n${error.stack ?? ""}`;
  return String(error);
}

/**
 * 出问题时给人看的一屏，而不是白屏。
 * 大白话 + 一个「安全模式」按钮，够老太太自己救回来。
 */
export const CrashScreen: React.FC<Props> = ({
  title = "页面没能启动",
  hint = "这多半不是你的错，是显卡、浏览器或网络其中一环没配合上。",
  error,
}) => {
  const detail = errorText(error);

  return (
    <div className="flex h-screen w-screen items-center justify-center bg-[#1b1f24] p-6 text-[#e8eaed]">
      <div className="max-w-[640px]">
        <div className="text-[26px] font-semibold">😵 {title}</div>
        <p className="mt-3 text-[15px] leading-relaxed text-white/70">{hint}</p>

        <div className="mt-5 space-y-2 text-[15px] leading-relaxed">
          <div>
            <b className="text-emerald-300">① 先点这个按钮</b>：用「安全模式」重开（关掉花哨特效）
          </div>
          <div>
            <b className="text-emerald-300">② 还不行</b>：点「重新加载」，或者换 Chrome / Edge 最新版再试
          </div>
          <div>
            <b className="text-emerald-300">③ 都不行</b>：把下面这段文字复制发出去，就能定位
          </div>
        </div>

        <div className="mt-5 flex flex-wrap gap-3">
          <a
            href="?safe=1"
            className="rounded-xl bg-emerald-500 px-4 py-2 text-[15px] font-medium text-black no-underline hover:bg-emerald-400"
          >
            用安全模式重开
          </a>
          <button
            onClick={() => location.reload()}
            className="cursor-pointer rounded-xl bg-white/12 px-4 py-2 text-[15px] font-medium text-white hover:bg-white/20"
          >
            重新加载
          </button>
          {detail && (
            <button
              onClick={() => {
                void navigator.clipboard?.writeText(detail).catch(() => {
                  reportClientError({ kind: "clipboard", message: "复制失败" });
                });
              }}
              className="cursor-pointer rounded-xl bg-white/12 px-4 py-2 text-[15px] font-medium text-white hover:bg-white/20"
            >
              复制错误信息
            </button>
          )}
        </div>

        {detail && (
          <pre className="mt-5 max-h-[220px] overflow-auto rounded-xl bg-black/50 p-3 text-[11px] leading-relaxed whitespace-pre-wrap text-white/60">
            {detail}
          </pre>
        )}

        <p className="mt-4 text-[12px] text-white/35">
          错误信息也会自动记到 avatar-mocap&#92;bridge&#92;logs&#92;frontend-error.jsonl
        </p>
      </div>
    </div>
  );
};
