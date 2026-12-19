export const poses = [
  ["自然表情", "正对镜头，轻闭双唇，放松眉毛"],
  ["皱眉", "眉头向中间靠拢，嘴巴放松"],
  ["皱鼻", "轻轻提起鼻翼和上唇，尽量放松眉毛"],
  ["撅嘴", "嘴唇向前嘟起，别鼓起脸颊"],
  ["鼓腮", "闭上嘴，给两边脸颊充气"],
  ["握拳（十）", "只举一只手，四指收紧，拇指自然搭在外面"],
  ["比七", "用同一只手，拇指、食指和中指指尖捏在一起"],
  ["竖起大拇指", "拇指向上伸直，其余四指收拢"],
  ["张开手掌（五）", "手掌朝镜头，五指自然展开"],
  ["比耶（二）", "伸出食指和中指，其余手指收拢"],
  [
    "正常说话",
    "正对镜头，自然朗读并重复「你好，我今天想去外面走走，你要一起吗？」请正常张嘴，别刻意皱鼻。只采集面部变化，不录音。",
  ],
] as const;
export const talking = 10;
export const talkingCount = 48;
export const count = 16;
export type Row = number[];
export type Profile = Record<number, Row>;
const key = "hp-gestures-v2";
const oldKey = "hp-gestures-v1";
export function loadProfile(): Profile {
  try {
    const saved = localStorage.getItem(key);
    const data = JSON.parse(saved ?? localStorage.getItem(oldKey) ?? "{}");
    if (!saved) delete data[2]; // old slot measured brow lowering, not nose movement
    if (
      data &&
      Object.entries(data).every(
        ([i, v]) =>
          Number(i) >= 0 &&
          Number(i) < poses.length &&
          Array.isArray(v) &&
          (Number(i) === talking
            ? v.length === 24
            : Number(i) < 5
              ? v.length === 16 || (Number(i) !== 2 && v.length === 12)
              : v.length === 10) &&
          v.every(Number.isFinite),
      )
    )
      return data;
  } catch {
    /* storage unavailable */
  }
  return {};
}
export let profile = loadProfile();
export let enabled = true;
let disk=false;
let writes=Promise.resolve();
export let profileStatus="";
function status(value:string){
  profileStatus=value;
  window.dispatchEvent(new Event("profile-status"));
}
function persist(){
  try{if(Object.keys(profile).length)localStorage.setItem(key+"-enabled",String(enabled));else localStorage.removeItem(key+"-enabled")}catch{}
  if(!disk)return;
  const body=JSON.stringify({profile,enabled});
  writes=writes.then(async()=>{
    const r=await fetch("/local-profile",{method:"POST",headers:{"X-Calibration":"v2","Content-Type":"application/json"},body,keepalive:true,signal:AbortSignal.timeout(4000)});
    if(!r.ok)throw Error();
    status("本机已保存");
  }).catch(()=>status("文件写入失败，请检查本机服务"));
}
export async function restorePersonal(){
  disk=true;
  try{enabled=localStorage.getItem(key+"-enabled")!=="false"}catch{}
  try{
    const r=await fetch("/local-profile",{headers:{"X-Calibration":"v2"},cache:"no-store",signal:AbortSignal.timeout(2500)});
    if(!r.ok)throw Error();
    const data=await r.json();
    if(data.profile){
      profile=data.profile;
      enabled=data.enabled;
      try{
        localStorage.setItem(key,JSON.stringify(profile));
        localStorage.setItem(key+"-enabled",String(enabled));
      }catch{}
      status("本机已恢复");
    }else if(Object.keys(profile).length)persist();
  }catch{status("暂用浏览器样本")}
}
export function enablePersonal(value: boolean) {
  enabled = value;
  persist();
}
export function saveProfile(next: Profile) {
  try {
    if (Object.keys(next).length) localStorage.setItem(key, JSON.stringify(next));
    else {
      localStorage.removeItem(oldKey);
      localStorage.removeItem(key);
    }
  } catch (error) { if(!disk)throw error; }
  profile = next;
  enabled = true;
  persist();
}
export function median(rows: Row[]) {
  return rows[0].map(
    (_, i) => rows.map((r) => r[i]).sort((a, b) => a - b)[Math.floor(rows.length / 2)],
  );
}
function distance(a: Row, b: Row, start: number, end: number) {
  let sum = 0;
  for (let i = start; i < end; i++) sum += (a[i] - b[i]) ** 2;
  return Math.sqrt(sum / (end - start));
}
function range(i: number): [number, number] {
  return i === 2 ? [12, 16] : i >= 5 ? [0, 10] : i >= 3 ? [5, 12] : [0, 5];
}
// Store robust ranges for nose height, width, upper lip and sneer score,
// conditioned on closed, partly open and open mouth. Never retain individual frames.
function speakingRange(rows: Row[]) {
  if (rows.length < talkingCount || rows.some((r) => r.length !== 16 || !r.every(Number.isFinite)))
    throw Error("请重新采集说话样本");
  const sorted = [...rows].sort((a, b) => a[11] - b[11]);
  if (sorted[sorted.length - 5][11] - sorted[4][11] < 0.65)
    throw Error("嘴唇变化太小，请自然读完整句话后重采");
  const result: Row = [];
  for (const gap of [0.35, 1.5, 3.5]) {
    const near = [...rows]
      .sort((a, b) => Math.abs(a[11] - gap) - Math.abs(b[11] - gap))
      .slice(0, 20);
    for (const index of [12, 13, 14, 15]) {
      const values = near.map((r) => r[index]).sort((a, b) => a - b);
      result.push(values[1], values[18]);
    }
  }
  return result;
}
export function resemblesSpeech(row: Row, data = profile) {
  const bounds = data[talking];
  if (!enabled || !bounds || bounds.length !== 24) return false;
  const offset = row[11] < 0.925 ? 0 : row[11] < 2.5 ? 8 : 16;
  const pad = [0.46, 0.42, 0.65, 0.45];
  const inside = (i: number) =>
    row[12 + i] >= bounds[offset + 2 * i] - pad[i] &&
    row[12 + i] <= bounds[offset + 2 * i + 1] + pad[i];
  // Lip lift alone must never count as independent evidence of nose wrinkling.
  return inside(3) && (inside(0) || inside(1)) && (inside(2) || (inside(0) && inside(1)));
}
export function learn(rows: Row[], i: number, existing: Profile): Profile {
  if (i === talking) return { ...existing, [i]: speakingRange(rows) };
  if (
    rows.length < count ||
    !rows.every(
      (r) =>
        (i < 5 ? r.length === 16 || (i !== 2 && r.length === 12) : r.length === 10) &&
        r.every(Number.isFinite),
    )
  )
    throw Error("有效帧不足，请重采");
  if (i === 2 && existing[0]?.length !== 16) throw Error("请先重新采集自然表情，以记录鼻翼基准");
  const center = median(rows);
  const [start, end] = range(i);
  const spread = rows.map((r) => distance(r, center, start, end)).sort((a, b) => a - b)[12];
  if (spread > 1.25) throw Error("动作变化较大，请保持不动再采一次");
  const others = i === 0 ? [1, 2, 3, 4] : i < 3 ? [0, i] : i < 5 ? [0, 3, 4] : [5, 6, 7, 8, 9];
  for (const j of others) {
    if (j === i || !existing[j]) continue;
    if (distance(center, existing[j], ...range(i === 0 ? j : i)) < Math.max(0.44, spread * 1.35))
      throw Error("和「" + poses[j][0] + "」太相似，请把动作做得更明显或跳过");
  }
  return { ...existing, [i]: center };
}
// Abstain on unfamiliar poses or ambiguous matches. Brows and mouth can change independently.
export function predict(row: Row, group: 1 | 2 | 3 | 5, data = profile) {
  if (!enabled || !data[group === 5 ? 5 : 0] || (group === 5 && !data[6])) return -1;
  const [start, end] = range(group);
  if (group === 2 && (row.length < 16 || data[0].length < 16)) return -1;
  const ids = group === 5 ? [5, 6, 7, 8, 9] : group === 3 ? [0, 3, 4] : [0, group];
  const ranked = ids
    .filter((i) => data[i])
    .map((i) => ({ i, d: distance(row, data[i], start, end) }))
    .sort((a, b) => a.d - b.d);
  if (ranked.length < 2) return -1;
  const [best, next] = ranked;
  const separation = distance(data[best.i], data[next.i], start, end);
  if (best.d > Math.min(2.3, Math.max(0.52, separation * 0.78)) || best.d >= next.d * 0.85)
    return -1;
  return best.i;
}
export function handRow(h: { x: number; y: number }[]) {
  const d = (i: number, j: number) => Math.hypot(h[i].x - h[j].x, h[i].y - h[j].y);
  const size = Math.max(d(0, 9), d(5, 17) * 0.82);
  if (size < 0.025) return;
  return [
    [4, 8],
    [4, 12],
    [8, 12],
    [4, 0],
    [8, 0],
    [12, 0],
    [8, 16],
    [12, 16],
    [4, 16],
    [8, 5],
  ].map(([i, j]) => d(i, j) / size / 0.16);
}
