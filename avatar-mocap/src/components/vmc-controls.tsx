import { useEffect, useState } from "react";
import { debugStats, fingerTuning } from "@/lib/debug-stats";
import { getDepthSource, setDepthSource, setFlipOverride, type DepthSource } from "@/lib/depth-client";

import {
  cycleVariant,
  getVariantLabel,

  isSwapped,
  subscribeVmcSettings,

  toggleSwap,
} from "@/lib/vmc-client";

/**
 * “对不上就点我”的三个开关。
 * Warudo 发来的骨骼是 Unity 坐标系，套到不同 VRM 模型上可能需要不同的换算，
 * 与其猜，不如让用户点两下——选择会记在浏览器里。
 */
export const VmcControls: React.FC = () => {
  const [, force] = useState(0);
  const [calibrated, setCalibrated] = useState(false);
  const [stats, setStats] = useState({ arms: 0, fingers: 0 });
  const [depthSrc, setDepthSrc] = useState<DepthSource>("realsense");
  const [flipState, setFlipState] = useState(false);

  useEffect(() => subscribeVmcSettings(() => force((n) => n + 1)), []);

  // 页面打开时问一下服务端有没有校准过
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const res = await fetch("/api/vmc/calibration", { cache: "no-store" });
        const data = await res.json();
        if (alive) setCalibrated(Boolean(data?.calibrated));
      } catch {
        /* 服务没开就算了 */
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => {
      setStats({ ...debugStats });
      setDepthSrc(getDepthSource());
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const calibrate = async () => {
    try {
      const res = await fetch("/api/vmc/calibrate", { method: "POST" });
      const data = await res.json();
      setCalibrated(Boolean(data?.ok));
    } catch {
      setCalibrated(false);
    }
  };

  const btn =
    "cursor-pointer rounded-lg bg-black/70 px-3 py-2 text-[12px] text-white/85 ring-1 ring-white/15 backdrop-blur hover:bg-black/85";
  const green =
    "cursor-pointer rounded-lg bg-emerald-500/90 px-3 py-2 text-[12px] font-medium text-black hover:bg-emerald-400";
  const done =
    "cursor-pointer rounded-lg bg-emerald-900/70 px-3 py-2 text-[12px] text-emerald-200 ring-1 ring-emerald-500/30";

  return (
    <div className="fixed bottom-4 left-4 z-[70] flex flex-wrap gap-2">
      <button className={btn} onClick={cycleVariant} title="点一次换一种坐标换算">
        手臂方向：{getVariantLabel()}（点我换）
      </button>
      <span className="rounded-lg bg-black/50 px-3 py-2 text-[11px] text-white/50">
        手臂 {stats.arms} · 手指 {stats.fingers}
      </span>
      <button
        className={btn}
        onClick={() => {
          fingerTuning.rollEnabled = !fingerTuning.rollEnabled;
          force((n) => n + 1);
        }}
      >
        手腕旋转：{fingerTuning.rollEnabled?"开":"关"}
      </button>
      <button className={btn} onClick={()=>{fingerTuning.thumbEnabled=!fingerTuning.thumbEnabled;force(n=>n+1);}}>
        拇指驱动：{fingerTuning.thumbEnabled ? "开" : "关"}（点我切）
      </button>
      <button
        className={btn}
        onClick={() => {
          setFlipOverride(!flipState);
          setFlipState(!flipState);
        }}
      >
        深度镜像：{flipState ? "翻" : "不翻"}（点我切）
      </button>
      <button
        className={btn}
        onClick={async () => {
          const next: DepthSource = depthSrc === "astra" ? "realsense" : "astra";
          await setDepthSource(next);
          // 画面也要跟着换摄像头，所以整页刷新一次
          window.location.search = "?cam=" + next;
        }}
      >
        深度源：{depthSrc === "astra" ? "Astra" : "RealSense"}（点我切）
      </button>
      <button
        className={btn}
        onClick={() => {
          fingerTuning.handFlip.left = fingerTuning.handFlip.left ? 0 : 1;
          force((n) => n + 1);
        }}
      >
        左手方向：{fingerTuning.handFlip.left ? "反" : "正"}（点我翻）
      </button>
      <button
        className={btn}
        onClick={() => {
          fingerTuning.handFlip.right = fingerTuning.handFlip.right ? 0 : 1;
          force((n) => n + 1);
        }}
      >
        右手方向：{fingerTuning.handFlip.right ? "反" : "正"}（点我翻）
      </button>
      <button className={btn} onClick={toggleSwap}>
        左右手互换：{isSwapped() ? "开" : "关"}
      </button>

      <button
        className={calibrated ? done : green}
        onClick={calibrate}
        title="先把手臂自然垂下来，再点这个"
      >
        {calibrated ? "✓ 下垂基准已记录" : "校准：手臂自然下垂（点我）"}
      </button>
    </div>
  );
};











