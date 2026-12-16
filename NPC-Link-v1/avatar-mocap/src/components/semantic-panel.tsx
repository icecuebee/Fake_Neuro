import { observer } from "@/lib/observe";
import {PersonalPanel} from "./personal-panel";
import { PlayerInput } from "./player-input";
import { legacy, depthMode } from "@/lib/preview";
import { useEffect, useState } from "react";
import { useMotionSampler, useSemanticStore } from "@/hooks";
import { getHandDepth, getHandForward } from "@/lib/motion-bus";
import { isDepthActive } from "@/lib/depth-client";

const providerLabel = (p: string) => {
  if (p.includes("Warudo")) return "Warudo 骨骼";
  if (p === "deepseek") return "DeepSeek 润色";
  if (p.startsWith("rules")) return p === "rules" ? "规则版（免费）" : "规则版（DeepSeek 掉线）";
  return p || "等待中";
};

interface Props {
  /** 字幕模式：只显示这句话，不要 3D、不要其它控件（用来贴在 Warudo 旁边） */
  lite?: boolean;
}

export const SemanticPanel: React.FC<Props> = ({ lite = false }) => {
  useMotionSampler();

  const text = useSemanticStore((s) => s.text);
  const provider = useSemanticStore((s) => s.provider);
  const seq = useSemanticStore((s) => s.seq);
  const error = useSemanticStore((s) => s.error);
  const history = useSemanticStore((s) => s.history);
  const [depth, setDepth] = useState({ left: 0, right: 0, active: false, fwL: 0, fwR: 0 });

  useEffect(() => {
    const id = window.setInterval(() => {
      const d = getHandDepth();
      const f = getHandForward();
      setDepth({
        left: d.left,
        right: d.right,
        active: isDepthActive(),
        fwL: f.left,
        fwR: f.right,
      });
    }, 300);
    return () => window.clearInterval(id);
  }, []);

  if (lite) {
    return (
      <div className="w-[min(92vw,760px)] rounded-2xl bg-black/70 px-7 py-6 text-white">
        <div className="text-[13px] tracking-wide text-emerald-300">她看到的你</div>
        <div className="mt-3 min-h-[4rem] text-[40px] leading-tight font-semibold">
          {text || (error ? "…" : "等待玩家输入…")}
        </div>
        {error && <div className="mt-2 text-[13px] text-amber-200">{error}</div>}
        <div className="mt-3 flex items-center justify-between text-[11px] text-white/45">
          <span>
            {providerLabel(provider)} · 第 {seq} 句
          </span>
          <a href="/" className="text-white/45 underline hover:text-white/70">
            回到 3D 预览
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed top-4 left-4 z-[70] max-h-[90vh] overflow-y-auto w-[min(50vw,610px)] rounded-2xl bg-black/72 p-4 text-white shadow-2xl ring-1 ring-white/15 backdrop-blur-md">
      <div className="flex items-center justify-between gap-2">
        <div className="text-xs tracking-wide text-emerald-300">
          实时动作 · {legacy ? "兼容模式" : depthMode ? "深度模式" : "彩色摄像头"}{" "}
          {!legacy && (
            <>
              {" "}
              · {observer.modelStatus} ·{" "}
              {performance.now() - observer.last < 850 && observer.handStatus}
            </>
          )}
        </div>
        <button
          onClick={() =>
            window.open(
              location.search ? location.search + "&lite=1" : "/?lite=1",
              "_blank",
              "width=800,height=260",
            )
          }
          className="rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-medium text-white/80 transition-colors hover:bg-white/20"
        >
          字幕模式
        </button>
      </div>

      <div className="mt-3 min-h-[4.5rem] text-[28px] leading-tight font-semibold break-words">
        {legacy
          ? text
          : performance.now() - observer.last > 850
            ? "等待摄像头画面"
            : observer.actions.join("，") ||
              (observer.faceVisible
                ? observer.expression.base
                  ? "未检测到明显动作"
                  : "请正对镜头，放松嘴角并轻闭双唇"
                : "未检测到面部")}
      </div>
      {!legacy && text && (
        <div className="text-sm break-words text-white/75">上次输入 · {text}</div>
      )}

      {error && (
        <div className="mt-2 rounded-lg bg-amber-400/15 px-2 py-1.5 text-[12px] text-amber-200">
          {error}
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-white/55">
        <span>来源：{providerLabel(provider)}</span>
        <span>第 {seq} 句</span>
        {depth.active && (
          <span className="text-sky-300">
            前伸 {Math.round(depth.fwL * 100)}cm / {Math.round(depth.fwR * 100)}cm
          </span>
        )}
      </div>

      {!legacy && <PlayerInput />}
      {!legacy && <PersonalPanel />}
      {history.length > 1 && (
        <details className="mt-3 border-t border-white/10 pt-2 text-[12px] text-white/60">
          <summary className="cursor-pointer text-white/70 select-none">
            刚才的 {history.length} 句
          </summary>
          <ul className="mt-1.5 space-y-1">
            {history.slice(1).map((h) => (
              <li key={h.at} className="flex gap-2">
                <span className="shrink-0 text-white/35">
                  {new Date(h.at).toLocaleTimeString("zh-CN", { hour12: false })}
                </span>
                <span className="text-white/80">{h.text}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      <div className="mt-3 text-[11px] leading-relaxed text-white/40">
        点击右下角摄像头开始识别。可单独做动作、打字或说话。
      </div>
    </div>
  );
};
