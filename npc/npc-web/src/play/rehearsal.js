import { MIND_NAMES } from '../plan/mind.js';
import { phrasePoses } from '../brain/phrasePoses.js';
import { describeCompiled } from '../compile/compile.js';
import { validatePlan } from '../plan/validate.js';

const lines = {
  sequence: ['嗨，你看那边，那就是我说的地方。'],
  wave: ['嘿，终于见到你了，快过来！', '终于', '快过来'],
  point_forward: ['你看，前面那棵树，已经开花了。', '前面', '开花'],
  hand_chest: ['这一次，我真的很感谢你。', '我', '感谢'],
  raise_hand: ['等一下，我还有一个问题。', '我', '问题'],
};

export function bindRehearsal({ motor, ui, player, tts, lipsync, director, busy }) {
  const get = name => document.getElementById('motion-' + name);
  const mode = get('enabled'), action = get('action'), accent = get('accent');
  const result = get('result');
  const physical = document.getElementById('motor-mind');
  const strength = document.getElementById('motor-intensity');
  for (const [key,label] of Object.entries(MIND_NAMES)) physical.add(new Option(label,key));
  function updateMotor() {
    document.getElementById('motor-level').hidden = !physical.value;
    document.getElementById('motor-value').value = strength.value + '%';
    motor.preview(physical.value, Number(strength.value)/100);
  }
  physical.onchange = strength.oninput = updateMotor;
  updateMotor();
  const mood = get('mind'), level = get('intensity');
  for (const key of [...Object.keys(MIND_NAMES), 'hesitant-firm', 'guarded-caring', 'eager-hesitant']) {
    mood.add(new Option(key.split('-').map(k => MIND_NAMES[k]).join(' → '), key));
  }
  function updateMind() {
    document.getElementById('mind-level').hidden = !mood.value;
    document.getElementById('mind-change').hidden = !mood.value.includes('-');
    document.getElementById('mind-value').value = level.value + '%';
  }
  level.oninput = mood.onchange = updateMind;
  updateMind();
  function update() {
    for (const name of ['hand', 'style', 'accent', 'energy', 'line', 'compose', 'mind', 'intensity', 'pivot']) get(name).disabled = !mode.checked;
    const [, a, b] = lines[action.value];
    const sequence = action.value === 'sequence';
    accent.previousElementSibling.textContent = sequence ? '间隔' : '重音';
    if (sequence) {
      accent.replaceChildren(new Option('短停顿 0.26 秒','0.26'),new Option('紧接','0'),new Option('长停顿 0.9 秒','0.9'));
      result.textContent = mode.checked ? '观察手臂何时放下' : '原始动作对照';
      return;
    }
    accent.replaceChildren(new Option(a), new Option(b));
    result.textContent = mode.checked ? '选重音后试演' : '原始动作对照';
  }
  update();
  action.onchange = mode.onchange = update;
  get('play').onclick = () => perform(false);
  get('compose').onclick = () => perform(true);
  get('line').addEventListener('keydown', ev => {
    if (ev.key === 'Enter' && !ev.isComposing) perform(true);
  });
  function perform(free) {
    const status = free ? get('count') : result;
    if (busy() || (player.state.source === 'dialogue' && (player.playing || tts.speaking))) {
      status.textContent = '请等当前对话结束';
      return;
    }
    const sem = action.value;
    const text = free ? get('line').value.trim() : lines[sem][0];
    const rate = free ? { soft: 0.9, natural: 1, brisk: 1.15 }[get('style').value] : 1;
    const body = free ? phrasePoses(text, {
      hand: get('hand').value, energy: Number(get('energy').value) / 100, rate,
    }) : [];
    if (free && !body.length) { status.textContent = '请输入有文字的台词'; return; }
    const [state, to] = mood.value.split('-');
    const mind = free && state ? { state, intensity: Number(level.value) / 100 } : undefined;
    if (mind && to) {
      const second = text.match(/[，。！？；、…,.!?;]+\s*([\p{L}\p{N}]{1,2})/u)?.[1];
      const pivot = get('pivot').value.trim() || second;
      if (!pivot || !text.includes(pivot) || !/[\p{L}\p{N}]/u.test(pivot)) {
        status.textContent = '请填写台词里出现的转折词';
        return;
      }
      Object.assign(mind, { to, pivot });
    }
    const sequence = !free && sem === 'sequence';
    const event = (sem,t0,dur) => ({sem,t0,dur,amp:'medium',hand:get('hand').value,style:get('style').value});
    const gap = Number(accent.value);
    const timeline = free ? [] : sequence ? [
      event('wave',0,1.65),event('point_forward',1.65+gap,1.2),event('hand_chest',2.85+2*gap,1.4),
    ] : [{...event(sem,0.15,1.65),accent:accent.value}];
    const v = validatePlan({
      turn_id: 1, intent: '动作试演', self_check: { want_to_convey: ['自然'] },
      utterance: { text, prosody: { rate }, mind }, body,
      timeline,
      gaze: [{ t0: 0, dur: 3, target: 'player' }], expression: [],
    });
    if (!v.ok) { status.textContent = v.errors.join(' '); return; }
    const c = director.prepare(v.plan, { seed: 41, legacy: !mode.checked });
    const g = c.gestures[0];
    status.textContent = sequence ? '3 个动作 · ' + (c.motion?.bridges.length ?? 0) + ' 次衔接'
      : free ? body.length + ' 拍 · ' + c.motion.body.length + ' 条骨骼轨道' : '起手 ' + g.t0.toFixed(2) + ' 秒' + (g.strokes ? ' · 摆动 ' + g.strokes + ' 次' : '');
    director.start(c, 'manual');
    ui.showSpeech(text, '试演', c.durationMs);
    ui.setPlan(v.plan, v, { source: 'manual', compiled: describeCompiled(c) });
    lipsync.stop();
    tts.speak(text, { rate }, {
      onStart: () => lipsync.begin(text, performance.now()),
      onBoundary: ev => { lipsync.word(ev); player.word(c, ev.charIndex); },
      onEnd: () => lipsync.end(),
    });
  }
}
