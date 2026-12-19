/**
 * 每秒一次：取一帧骨骼数据 → 发给本地语义服务 → 拿回一句中文
 * 结果放在 zustand 里，界面（SemanticPanel）直接显示。
 */

import { MotionTrack, summarize, type Analysis } from "@/lib/fusion";
import { legacy, subtitles } from "@/lib/preview";
import { observer } from "@/lib/observe";
import { useEffect } from "react";
import { create } from "zustand";

import { sampleMotionFrame } from "@/lib/motion-bus";
import { isWindowReady, pushSnapshot, takeWindow } from "@/lib/frame-window";
import { nextSimFrame } from "@/lib/mocap-sim";
import { isVmcActive } from "@/lib/vmc-client";
import { buildLiveFrame } from "@/lib/live-frame";

export interface HistoryItem {
  text: string;
  provider: string;
  at: number;
}

interface SemanticState {
  text: string;
  provider: string;
  latencyMs: number;
  seq: number;
  error: string | null;
  history: HistoryItem[];
  sim: boolean;
  toggleSim: () => void;
  applyResult: (r: { text: string; provider: string; latencyMs: number; seq: number }) => void;
  setError: (msg: string | null) => void;
}

/** 网址后面加 ?sim=1 就直接进入「模拟动作」模式，适合没有摄像头时试玩 */
const startInSimMode =
  typeof window !== "undefined" && new URLSearchParams(window.location.search).get("sim") === "1";

export const useSemanticStore = create<SemanticState>((set) => ({
  text: "",
  provider: "",
  latencyMs: 0,
  seq: 0,
  error: null,
  history: [],
  sim: startInSimMode,
  toggleSim: () => set((s) => ({ sim: !s.sim, error: null })),
  applyResult: (r) =>
    set((s) => ({
      text: r.text,
      provider: r.provider,
      latencyMs: r.latencyMs,
      seq: r.seq,
      error: null,
      history: [{ text: r.text, provider: r.provider, at: Date.now() }, ...s.history].slice(0, 8),
    })),
  setError: (msg) => set({ error: msg }),
}));

/** 同一时间只允许一条采样循环在跑 */
let running = false;
let inFlight = false;

async function tick() {
  const state = useSemanticStore.getState();
  if (inFlight) return;

  inFlight = true;
  try {
    // 1) 摄像头动捕在跑：每 250ms 记一帧快照；攒满 5 秒（20 帧）再交给 AI 总结
    if (!state.sim) {
      const live = buildLiveFrame();
      if (live) {
        const m = live.metrics;
        pushSnapshot({
          leftRaise: Number(m.leftArmRaise) || 0,
          leftElbow: Number(m.leftElbowBend) || 0,
          leftGesture: String(m.leftGesture || "unknown"),
          rightRaise: Number(m.rightArmRaise) || 0,
          rightElbow: Number(m.rightElbowBend) || 0,
          rightGesture: String(m.rightGesture || "unknown"),
          forward: Number(
            (live as unknown as { forward?: { left: number; right: number } }).forward?.[
              m.leftArmRaise > m.rightArmRaise ? "left" : "right"
            ] ?? 0,
          ),
          smile: Number(m.smile) || 0,
          mouthOpen: Number(m.mouthOpen) || 0,
          wave: Boolean((live as unknown as { sequence?: { wave: boolean } }).sequence?.wave),
          posture: "standing",
          visible: true,
        });

        if (isWindowReady()) {
          const window = takeWindow();
          const res = await fetch("/api/describe/window", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ frames: window, windowSec: 5 }),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = await res.json();
          if (!data || !data.ok) throw new Error(data?.error || "服务返回了奇怪的东西");
          state.applyResult({
            text: String(data.text || ""),
            provider: "近 5 秒" + (data.provider === "deepseek" ? " · DeepSeek" : ""),
            latencyMs: Number(data.latencyMs) || 0,
            seq: Number(data.seq) || 0,
          });
        }
        return;
      }
    }

    // 2) 没有摄像头数据时，退回 Warudo（VMC）
    if (!state.sim && isVmcActive()) {
      const res = await fetch("/api/describe/vmc", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data || !data.ok) throw new Error(data?.error || "服务返回了奇怪的东西");
      state.applyResult({
        text: String(data.text || ""),
        provider: "Warudo 骨骼",
        latencyMs: 0,
        seq: state.seq + 1,
      });
      return;
    }

    const frame = state.sim ? nextSimFrame() : sampleMotionFrame();
    if (!frame) {
      state.setError("还没收到 Warudo 的骨骼：确认 Warudo 里的 VMC Sender 开着（端口 39539）。");
      return;
    }

    const res = await fetch("/api/describe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(frame),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data || !data.ok) throw new Error(data?.error || "服务返回了奇怪的东西");
    state.applyResult({
      text: String(data.text || ""),
      provider: String(data.provider || ""),
      latencyMs: Number(data.latencyMs) || 0,
      seq: Number(data.seq) || 0,
    });
  } catch {
    state.setError("连不上「语义服务」：请确认启动窗口还开着（bridge/server.mjs）。");
  } finally {
    inFlight = false;
  }
}

const channel =
  typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("player-input-v1") : null;
export function currentActions() {
  return performance.now() - observer.last < 850 ? observer.actions : [];
}

function display(text: string, provider: string) {
  const state = useSemanticStore.getState();
  state.applyResult({ text, provider, seq: state.seq + 1, latencyMs: 0 });
}

let previous = "";
let pending = "";
let changed = 0;
let recording: { track: MotionTrack; start: number } | undefined;
export function canSampleSemantics(){
  return !recording && !observer.calibrating && !document.hidden;
}
export function beginVoice() {
  recording = { track: new MotionTrack(), start: performance.now() };
  recording.track.sample(0, currentActions());
}
export function endVoice() {
  const run = recording;
  recording = undefined;
  if (!run) return [];
  const ms = Math.round(performance.now() - run.start);
  run.track.sample(ms, currentActions());
  previous = currentActions().join();
  return run.track.finish(ms);
}
export function submitInput(
  kind: "voice" | "text" | "motion",
  content = "",
  actions = currentActions(),
  analysis?: Analysis,
) {
  const utterance = content.trim();
  if (!actions.length && !utterance) return;
  const motion = actions.length ? "玩家" + actions.join("，") : "";
  const words = utterance ? (kind === "voice" ? "说" : "输入") + "「" + utterance + "」" : "";
  const info = analysis ?? summarize(utterance, actions, null, [], "本地规则", null);
  const tone = info.cues.length ? "，" + info.cues.join("，") : "";
  const text =
    motion + (motion && words ? "，" : "") + (!motion ? "玩家" : "") + words + tone + "。";
  const provider = { motion: "本地视觉", voice: "语音转写", text: "文字" }[kind];
  if (kind !== "voice") previous = actions.join();
  const detail = {
    version: 1,
    at: Date.now(),
    kind,
    actions,
    utterance,
    text,
    provider,
    analysis: info,
  };
  display(text, provider);
  channel?.postMessage(detail);
  window.dispatchEvent(new CustomEvent("player-input", { detail }));
}

function sampleLocal() {
  if (recording) {
    recording.track.sample(
      Math.round(performance.now() - recording.start),
      observer.calibrating ? [] : currentActions(),
    );
    return;
  }
  if (observer.calibrating) {
    previous = "";
    pending = "";
    return;
  }
  const key = currentActions().join();
  const t = performance.now();
  if (key !== pending) {
    pending = key;
    changed = t;
  }
  if (key === previous || t - changed < (key ? 100 : 350)) return;
  if (key) submitInput("motion");
  else previous = "";
}

export function useMotionSampler(): void {
  useEffect(() => {
    if (!legacy) {
      if (subtitles) {
        const receive = (e: MessageEvent) => display(e.data.text, e.data.provider);
        channel?.addEventListener("message", receive);
        return () => channel?.removeEventListener("message", receive);
      }
      const timer = window.setInterval(sampleLocal, 100);
      return () => window.clearInterval(timer);
    }
    if (running) return;
    running = true;
    void tick();
    const id = window.setInterval(() => void tick(), 250);
    return () => {
      window.clearInterval(id);
      running = false;
    };
  }, []);
}
