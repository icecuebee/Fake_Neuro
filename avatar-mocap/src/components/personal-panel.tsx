import { useEffect, useRef, useState } from "react";
import { observer } from "@/lib/observe";
import {
  profile, profileStatus,
  talking,
  talkingCount,
  poses,
  count,
  learn,
  saveProfile,
  enabled,
  enablePersonal,
  type Row,
} from "@/lib/personal";

const btn = "rounded-lg bg-white/10 px-3 py-2 text-sm hover:bg-white/20 disabled:opacity-40";
export function PersonalPanel() {
  const [stored,setStored]=useState(profileStatus);
  useEffect(()=>{
    const update=()=>setStored(profileStatus);
    window.addEventListener("profile-status",update);
    return ()=>window.removeEventListener("profile-status",update);
  },[]);
  const [open, setOpen] = useState(false);
  const [i, select] = useState(0);
  const [pair, setPair] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [n, progress] = useState(0);
  const [message, notify] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [on, setOn] = useState(enabled);
  const timer = useRef<number | undefined>(undefined);
  const isFace = i < 5 || i === talking;
  const target = i === talking ? talkingCount : count;
  const total = Object.keys(profile).length;
  function stop() {
    window.clearInterval(timer.current);
    setBusy(false);
    progress(0);
  }
  useEffect(() => {
    if (!open) return;
    const sync = () => {
      observer.calibrating = true;
    };
    sync();
    const id = window.setInterval(sync, 100);
    return () => {
      window.clearInterval(id);
      window.clearInterval(timer.current);
      observer.calibrating = false;
      observer.since.clear();
      observer.actions = [];
    };
  }, [open]);
  function start() {
    setConfirm(false);
    if (i === 2 && profile[0]?.length !== 16) {
      notify("皱鼻需要鼻翼基准，请先重采自然表情");
      return;
    }
    if (i > 0 && i < 5 && !profile[0]) {
      notify("先采集自然表情，再采其他表情。");
      return;
    }
    const rows: Row[] = [],
      hands: Row[] = [];
    const paired = i < 5 && pair >= 5;
    const ready = performance.now() + 2400;
    let last = 0;
    setBusy(true);
    notify("准备动作…");
    timer.current = window.setInterval(() => {
      const now = performance.now();
      if (now < ready) {
        notify(Math.ceil((ready - now) / 1000) + " 秒后开始，请摆好动作");
        return;
      }
      if (now - observer.last > 800) {
        notify("请点击右下角摄像头按钮，等待画面");
        return;
      }
      const row = isFace ? observer.captureFace : observer.captureHand;
      if (!row || (i === 0 && row[11] > 1.25)) {
        notify(
          isFace
            ? "请正对镜头，保持脸部完整入镜" + (i === 0 ? "，轻闭嘴唇" : "")
            : "只举一只手，手腕和指尖都要入镜",
        );
        return;
      }
      if (paired && !observer.captureHand) {
        notify("请保持表情，并让一只手完整入镜");
        return;
      }
      if (observer.last - last < 100) return;
      if (paired && observer.captureHand) hands.push(observer.captureHand);
      last = observer.last;
      rows.push(row);
      progress(rows.length);
      notify(i === talking ? "请继续自然朗读，直到进度条满" : "保持动作，正在采集");
      if (rows.length < target) return;
      stop();
      let next;
      try {
        next = learn(rows, i, profile);
        if (paired) next = learn(hands, pair, next);
      } catch (e) {
        notify((e as Error).message);
        return;
      }
      try {
        saveProfile(next);
      } catch {
        notify("浏览器无法保存，请允许本地存储后重新采集。");
        return;
      }
      setOn(true);
      const index = poses.findIndex((_, j) => !next[j]);
      select(index < 0 ? i : index);
      setPair(
        paired && index >= 0 && index < 5
          ? poses.findIndex((_, j) => j >= 5 && j < talking && !next[j])
          : -1,
      );
      notify(
        poses[i][0] +
          (paired ? "和" + poses[pair][0] : "") +
          "已保存。" +
          (index < 0 ? "全部完成，点「返回预览」试试。" : "摆好下一项后再点采集。"),
      );
    }, 50);
  }
  if (!open)
    return (
      <button
        className="mt-2 rounded-lg bg-emerald-300/15 px-3 py-2 text-sm text-emerald-200"
        onClick={() => {
          select(
            Math.max(
              0,
              poses.findIndex((_, j) => !profile[j]),
            ),
          );
          setPair(-1);
          notify("");
          setOpen(true);
        }}
      >
        个人动作校准 · {total}/{poses.length} {stored} {total > 0 && (on ? "已启用" : "已暂停")}
      </button>
    );
  return (
    <div className="fixed top-4 left-4 z-[80] max-h-[92vh] w-[min(51vw,620px)] overflow-auto rounded-2xl bg-zinc-950 p-5 text-white shadow-xl ring-1 ring-white/20">
      <div className="flex items-center justify-between">
        <strong>
          个人动作校准 · {total}/{poses.length} {stored}
        </strong>
        <button
          className={btn}
          onClick={() => {
            stop();
            setOpen(false);
            setConfirm(false);
          }}
        >
          返回预览
        </button>
      </div>
      <p className="my-3 text-xs leading-relaxed text-white/70">
        正常说话采集 48 帧，其他动作每项 16 帧。仅保存本地特征统计，不保存照片或录音。
      </p>
      <div className="flex flex-wrap gap-2">
        {poses.map(([name], j) => (
          <button
            key={name}
            disabled={busy}
            className={i === j ? "rounded-lg bg-emerald-300 px-3 py-2 text-sm text-black" : btn}
            onClick={() => {
              select(j);
              setPair(-1);
              notify("");
              setConfirm(false);
            }}
          >
            {profile[j] ? "✓ " : ""}
            {name}
          </button>
        ))}
      </div>
      {i < 5 && (
        <label className="mt-3 flex items-center gap-2 text-sm">
          同时采集
          <select
            disabled={busy}
            value={pair}
            onChange={(e) => setPair(Number(e.target.value))}
            className="rounded-lg bg-zinc-800 p-2"
          >
            <option value={-1}>只采表情</option>
            {poses.map(
              ([name], j) =>
                j >= 5 &&
                j < talking && (
                  <option key={name} value={j}>
                    {name}
                    {profile[j] ? "（重采）" : ""}
                  </option>
                ),
            )}
          </select>
        </label>
      )}
      <div className="my-4 rounded-xl bg-white/5 p-4">
        <div className="text-2xl font-semibold">{poses[i][0]}</div>
        <div className="my-2">{poses[i][1]}</div>
        {i < 5 && pair >= 5 && (
          <div className="text-emerald-200">
            {poses[pair][1]} · {observer.handStatus}
          </div>
        )}
        <div className="text-xs text-white/60">
          {performance.now() - observer.last > 800
            ? "等待摄像头"
            : isFace
              ? observer.captureFace
                ? "正脸已跟踪 · " + observer.modelStatus
                : "请正对镜头"
              : observer.handStatus}
        </div>
        <div className="mt-4 flex items-center gap-3">
          <progress className="w-full accent-emerald-300" max={target} value={n} />
          <span>
            {n}/{target}
          </span>
        </div>
        <p aria-live="polite" className="mt-2 min-h-6 text-sm text-amber-200">
          {message}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          className="rounded-lg bg-emerald-300 px-4 py-2 text-sm font-semibold text-black"
          onClick={
            busy
              ? () => {
                  stop();
                  notify("本次采集已取消，原数据保留。");
                }
              : start
          }
        >
          {busy ? "取消采集" : profile[i] ? "重新采集" : "开始采集"}
        </button>
        {total > 0 && !busy && (
          <>
            <button
              className={btn}
              onClick={() => {
                enablePersonal(!on);
                setOn(!on);
              }}
            >
              {on ? "暂停个人识别" : "启用个人识别"}
            </button>
            <button
              className={btn}
              onClick={() => {
                if (!confirm) {
                  setConfirm(true);
                  return;
                }
                try {
                  saveProfile({});
                  setOn(true);
                  select(0);
                  setPair(-1);
                  setConfirm(false);
                  notify("已恢复通用识别。");
                } catch {
                  notify("清除失败");
                }
              }}
            >
              {confirm ? "确认清除全部样本" : "清除样本"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
