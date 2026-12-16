import { useEffect, useRef, useState } from "react";
import { align, understand, type Speech, type Analysis } from "@/lib/fusion";
import { SpeechReport } from "./speech-report";
import { beginVoice, endVoice, currentActions, submitInput } from "@/hooks/use-motion-sampler";
import { resetFaceBaseline } from "@/lib/face-metrics";
import { openMic } from "@/lib/mic";
import { Expression, observer } from "@/lib/observe";

async function decode(blob: Blob) {
  const context = new OfflineAudioContext(1, 16000, 16000);
  const decoded = await context.decodeAudioData(await blob.arrayBuffer());
  const samples = decoded.getChannelData(0);
  if (samples.length < 4800) throw new Error("录音太短，请说完一句再停止。");
  let peak = 0;
  for (const x of samples) peak = Math.max(peak, Math.abs(x));
  if (peak < 0.004) throw new Error("没有收到声音，请检查麦克风和输入音量。");
  // Preserve the microphone level so dBFS values remain comparable.
  const pcm = Int16Array.from(samples, (x) => Math.max(-32768, Math.min(32767, x * 32767)));
  const res = await fetch("/local-speech", {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: pcm.buffer,
  });
  if (!res.ok) throw new Error("本地语音服务不可用，请用 HP-Preview.bat 重新启动。");
  const { text, speech } = await res.json();
  if (!text) throw new Error("没听清，请靠近麦克风再试一次。");
  return { text: String(text), speech: speech as Speech | null };
}

export function PlayerInput() {
  const [report, setReport] = useState<Analysis | null>(null);
  const [draft, setDraft] = useState("");
  const [state, setState] = useState("idle");
  const [hint, setHint] = useState("");
  const active = useRef<MediaRecorder | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const r = active.current;
      if (r) {
        endVoice();
        r.onstop = null;
        r.stream.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [mic, setMic] = useState("");
  const [actual, setActual] = useState("");
  const [level, setLevel] = useState(0);
  async function speak() {
    if (active.current?.state === "recording") {
      active.current.stop();
      return;
    }
    setState("request");
    let stream: MediaStream | undefined;
    try {
      setHint("正在请求麦克风权限…");
      stream = await openMic(mic, setDevices);
      const label = stream.getAudioTracks()[0].label;
      setActual(
        (!mic && !/新\s*大\s*白/.test(label) ? "未找到新大白，当前使用 " : "当前使用 ") + label,
      );
      if (!mounted.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const r = new MediaRecorder(stream);
      active.current = r;
      const chunks: Blob[] = [];
      const timer = window.setTimeout(() => {
        if (r.state === "recording") r.stop();
      }, 12000);
      r.ondataavailable = (e) => chunks.push(e.data);
      r.onstop = async () => {
        const spans = endVoice();
        window.clearTimeout(timer);
        r.stream.getTracks().forEach((t) => t.stop());
        active.current = null;
        setState("decode");
        setHint("正在本地转写…");
        try {
          const { text: words, speech } = await decode(new Blob(chunks, { type: r.mimeType }));
          const actions = align(speech, spans).actions;
          setHint("正在结合语音和动作…");
          const analysis = await understand(words, actions, speech, spans);
          if (mounted.current) {
            submitInput("voice", words, actions, analysis);
            setReport(analysis);
            setHint("识别到「" + words + "」");
          }
        } catch (e) {
          setHint(e instanceof Error ? e.message : "语音解码失败");
        } finally {
          setState("idle");
        }
      };
      r.start();
      beginVoice();
      setReport(null);
      const ctx = new AudioContext();
      const meter = ctx.createAnalyser();
      ctx.createMediaStreamSource(stream).connect(meter);
      const values = new Float32Array(meter.fftSize);
      const poll = window.setInterval(() => {
        if (r.state === "inactive") {
          clearInterval(poll);
          void ctx.close();
          setLevel(0);
          return;
        }
        meter.getFloatTimeDomainData(values);
        setLevel(
          Math.min(1, Math.sqrt(values.reduce((s, x) => s + x * x, 0) / values.length) * 10),
        );
      }, 100);
      setState("record");
      setHint("正在录音，说完点停止，最长 12 秒。");
    } catch (e) {
      endVoice();
      stream?.getTracks().forEach((t) => t.stop());
      active.current = null;
      setState("idle");
      setHint(
        e instanceof DOMException && e.name === "NotAllowedError"
          ? "麦克风权限被拒绝。请在地址栏的网站设置中允许麦克风，再检查 Windows 麦克风隐私权限。"
          : "麦克风不可用，请检查输入设备是否被占用。",
      );
    }
  }
  const btn = "rounded-lg bg-white/10 px-3 py-2 hover:bg-white/20";
  return (
    <div className="mt-3 text-sm">
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
        <select
          aria-label="麦克风"
          className="max-w-full rounded bg-zinc-800 p-1"
          disabled={state !== "idle"}
          value={mic}
          onChange={(e) => {
            setMic(e.target.value);
            setActual("");
          }}
        >
          <option value="">自动选择 · 优先新大白</option>
          {devices.map((d) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label}
            </option>
          ))}
        </select>
        <span>{actual}</span>
        {state === "record" && <meter aria-label="输入音量" value={level} min={0} max={1} />}
      </div>
      <form
        className="flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if (draft.trim() && state === "idle") {
            const sentence = draft.trim(),
              actions = currentActions();
            setDraft("");
            setState("decode");
            setHint("正在理解文字和动作…");
            const analysis = await understand(sentence, actions, null, []);
            if (!mounted.current) return;
            submitInput("text", sentence, actions, analysis);
            setReport(analysis);
            setState("idle");
            setHint("");
          }
        }}
      >
        <input
          className="min-w-0 flex-1 rounded-lg bg-black/30 px-3 ring-1 ring-white/20"
          value={draft}
          placeholder="输入想说的话，按回车提交"
          onChange={(e) => setDraft(e.target.value)}
        />
        <button disabled={state !== "idle"} className={btn}>
          提交
        </button>
        <button
          type="button"
          onClick={speak}
          disabled={state === "request" || state === "decode"}
          className={state === "record" ? "rounded-lg bg-red-600 px-3" : btn}
        >
          {state === "record" ? "停止录音" : state === "decode" ? "转写中" : "说一句"}
        </button>
      </form>
      {report && <SpeechReport report={report} />}
      <div className="mt-2 flex items-center justify-between gap-2 text-xs text-white/70">
        <span>{hint || "中文离线转写 · 录音只在本机处理"}</span>
        <button
          className={btn}
          onClick={() => {
            resetFaceBaseline();
            observer.expression = new Expression();
            observer.since.clear();
            setHint("");
          }}
        >
          重置放松基准
        </button>
      </div>
    </div>
  );
}
