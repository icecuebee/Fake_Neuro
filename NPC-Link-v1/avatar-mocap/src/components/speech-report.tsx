import type { Analysis } from "@/lib/fusion";
const time = (n: number) => (n / 1000).toFixed(2);
export function SpeechReport({ report }: { report: Analysis }) {
  const s = report.speech;
  return (
    <div className="mt-2 rounded-xl bg-white/5 p-3 text-xs leading-relaxed">
      <div className="flex justify-between text-white/60">
        <span>综合理解</span>
        <span>{report.model}</span>
      </div>
      <div className="mt-1 text-sm leading-relaxed text-emerald-200">
        {report.interpretation || "暂不推测意图"}
      </div>
      {report.evidence.length > 0 && (
        <div className="mt-1 text-white/80">{report.evidence.join("，")}。</div>
      )}
      {s && (
        <>
          <div className="mt-1">
            音高中位数 {s.pitch ?? "—"} Hz　音量 {s.level ?? "—"} dBFS　语速 {s.rate ?? "—"} 字/秒
          </div>

          <details className="mt-2">
            <summary className="cursor-pointer text-sky-200">
              展开语音和动作时间线 · {time(s.duration)} 秒
            </summary>
            <div className="mt-2 text-white/60">蓝色为音高，绿色为音量。时间从录音开始计算。</div>
            <svg
              viewBox="0 0 500 72"
              className="my-1 w-full rounded bg-black/40"
              aria-label="音高和音量随时间变化"
            >
              {s.pauses.map((p) => (
                <rect
                  key={p.start}
                  x={(500 * p.start) / s.duration}
                  width={(500 * (p.end - p.start)) / s.duration}
                  height="72"
                  fill="#94a3b82a"
                />
              ))}
              {s.curve.map((p) => (
                <g key={p.ms}>
                  <line
                    x1={(500 * p.ms) / s.duration}
                    x2={(500 * p.ms) / s.duration}
                    y1="72"
                    y2={72 - Math.max(0, 70 + p.db) * 0.6}
                    stroke="#34d399"
                    strokeWidth="1.6"
                  />
                  {p.hz && (
                    <circle
                      cx={(500 * p.ms) / s.duration}
                      cy={70 - p.hz * 0.15}
                      r="1.5"
                      fill="#7dd3fc"
                    />
                  )}
                </g>
              ))}
            </svg>
            {report.timeline.map((w, i) => (
              <div key={i} className="flex gap-2 border-t border-white/10 py-1">
                <span className="text-white/55">
                  {time(w.start)}–{time(w.end)} s
                </span>
                <strong className={w.stress ? "text-amber-300" : ""}>{w.word}</strong>
                <span>
                  {w.hz ? w.hz + " Hz" : ""} {w.stress ? "可能重读" : ""}
                </span>
                <span className="ml-auto text-emerald-200">{w.actions.join("、")}</span>
              </div>
            ))}
            {s.pauses.map((p) => (
              <div key={p.start}>
                停顿 {time(p.start)}–{time(p.end)} 秒
              </div>
            ))}
            {report.spans.map((a, i) => (
              <div key={i}>
                {time(a.start)}–{time(a.end)} 秒 · {a.action}
              </div>
            ))}
          </details>
        </>
      )}
    </div>
  );
}
