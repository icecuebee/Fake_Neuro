/**
 * 语音合成（浏览器 SpeechSynthesis，零依赖零费用）
 *
 * 为什么这一版不接真 TTS：
 *   换 CosyVoice2 / GPT-SoVITS 是为了「音色」和「韵律」，但接口形状和这里一样：
 *   给文本 → 出音频 + （理想情况下）音素时间戳。
 *   所以先用浏览器自带的把链路跑通，把 pitch/rate/volume 的映射关系定下来，
 *   以后换后端只改这个文件。
 *
 * ⚠ 已知限制（别指望它）：
 *   - 拿不到音素，所以口型只能是「音节包络」的伪同步（见 compile/visemes.js）
 *   - Chrome 的 zh-CN 音色很机械，只能用来验证时序
 *   - onboundary 在中文下基本不触发，这里只用来打日志
 */

export function listVoices() {
  if (!('speechSynthesis' in window)) return [];
  return window.speechSynthesis.getVoices();
}

/** 挑一个中文音色；挑不到就返回 null（用系统默认） */
function pickChineseVoice(preferFemale = true) {
  const voices = listVoices();
  if (!voices.length) return null;
  const zh = voices.filter((v) => /^zh(-|_)?/i.test(v.lang) || /chinese|中文|普通话/i.test(v.name));
  if (!zh.length) return null;
  if (preferFemale) {
    const bright = zh.find(v=>/yaoyao|遥遥|瑶瑶/i.test(v.name) && v.localService)
      ?? zh.find(v=>/huihui|慧慧|晓晓|xiaoxiao/i.test(v.name) && v.localService);
    if(bright)return bright;
    const female = zh.find((v) => /female|女|Xiaoxiao|Yaoyao|Huihui|Tingting/i.test(v.name));
    if (female) return female;
  }
  return zh[0];
}

/**
 * 创建一个 TTS 会话。
 * @param {object} [opts]
 * @param {boolean} [opts.enabled]
 */
export function createTTS(opts = {}) {
  const supported = 'speechSynthesis' in window;
  let enabled = opts.enabled ?? true;
  let speaking = false;
  let current = null;
  /** 上一次真正说完的时长（onstart → onend）。用来对照"估算时长"差多少 */
  let lastDurationMs = null;
  let lastBoundaryCount = 0;

  // 有些浏览器要先触发一次 getVoices 才会填充列表
  if (supported) {
    window.speechSynthesis.getVoices();
    window.speechSynthesis.onvoiceschanged = () => {
      window.speechSynthesis.getVoices();
    };
  }

  /**
   * 朗读。
   *
   * @param {string} text
   * @param {{rate?:number, pitch?:number, volume?:number}} [prosody]
   * @param {{queue?:boolean, onStart?:Function, onEnd?:Function, onBoundary?:Function}} [opts]
   *   queue   true = **不打断**前面那条，接在它后面播。垫音用的就是这个：
   *           先说「嗯……」再等真话，两条要连上，不能互相 cancel ——
   *           否则听起来是「嗯！（掐掉）」。
   *   onStart 真正出声（onstart）那一刻回调。P4 的「首次出声」只能这样量：
   *           调用 speak() 到引擎真发声之间还有一段（首次要加载引擎）。
   *           **口型的时间原点也在这里** —— 不是 speak() 被调用的时刻。
   *   onBoundary 逐词边界。`{charIndex, charLength, atMs}`，atMs 是页面时钟。
   *           中文下 Windows SAPI 会**逐字**报（实测 Huihui/Yaoyao/Kangkang），
   *           Chromium 桌面版也是。这是本版口型能"对得上"的唯一来源。
   *   onEnd   真的说完了（onend）。被 cancel 不会回调它 —— 打断和说完要分开。
   * @returns {Promise<void>} 说完（或被取消）时 resolve
   */
  function speak(text, prosody = {}, opts = {}) {
    if (!supported || !enabled || !text.trim()) return Promise.resolve();

    if (opts.queue !== true) cancel();

    return new Promise((resolve) => {
      const u = new SpeechSynthesisUtterance(text);
      const voice = pickChineseVoice();
      if (voice) u.voice = voice;
      u.lang = voice?.lang ?? 'zh-CN';

      // 浏览器 rate 的可用范围比我们的 0.5~2 窄，夹一下
      u.rate = Math.min(1.6, Math.max(0.6, (prosody.rate ?? 1)*1.06));
      // pitch_shift ∈ [-1,1] → 浏览器 pitch ∈ [0.4, 1.8]
      u.pitch = Math.min(1.8, Math.max(0.4, 1.13 + (prosody.pitch_shift ?? 0) * 0.65));
      u.volume = Math.min(1, Math.max(0, prosody.volume ?? 0.95));

      let settled = false;
      let startedAt = null;
      let bounds = 0;
      const done = () => {
        if (settled) return;
        settled = true;
        speaking = false;
        current = null;
        if (startedAt != null) {
          lastDurationMs = Math.round(performance.now() - startedAt);
          lastBoundaryCount = bounds;
        }
        resolve();
      };

      u.onstart = () => {
        speaking = true;
        startedAt = performance.now();
        try { opts.onStart?.(); } catch (e) {}
      };
      u.onend = () => {
        /* 把**这一次**的时长和边界数交给调用方。
         * 不能用实例上的 lastDurationMs：垫音也在说话，它会把值覆盖成
         * 最后一条垫音的时长 —— 于是"估算 vs 实测"的账全部算错
         * （lipsync:e2e 第一次跑就是这样：真话 3.2 s，读出来 1.3 s）。 */
        const own = {
          durationMs: startedAt == null ? null : Math.round(performance.now() - startedAt),
          boundaryCount: bounds,
        };
        try { opts.onEnd?.(own); } catch (e) {}
        done();
      };
      u.onerror = (e) => {
        // 'interrupted' / 'canceled' 是正常打断，不当错误
        if (e.error && !/interrupt|cancel/i.test(e.error)) {
          console.warn('[tts] 朗读失败：', e.error);
        }
        done();
      };
      u.onboundary = (e) => {
        // 只关心词/字级边界；`sentence` 这种标点级的不带字，口型用不上
        if (e.name !== 'word' && e.name !== 'syllable') return;
        bounds += 1;
        try {
          opts.onBoundary?.({
            charIndex: e.charIndex ?? 0,
            charLength: e.charLength ?? 1,
            atMs: performance.now(),
          });
        } catch (err) {}
        if (import.meta.env?.DEV) {
          // 只在开发期打第一条，免得把控制台刷满
          if (bounds === 1) console.debug('[tts] 首条边界', e.name, e.charIndex, e.charLength);
        }
      };

      current = u;
      window.speechSynthesis.speak(u);

      // 兜底：某些浏览器 onend 不触发（尤其被打断后）。
      // 用「按字数估时 + 3 秒」做上限，宁可多等也不要卡住整条链路。
      const guardMs = Math.max(4000, text.length * 260 + 2000);
      setTimeout(() => {
        if (!settled) {
          console.warn('[tts] onend 未触发，强制收尾');
          done();
        }
      }, guardMs);
    });
  }

  function cancel() {
    if (!supported) return;
    try {
      window.speechSynthesis.cancel();
    } catch {
      /* 忽略 */
    }
    speaking = false;
    current = null;
  }

  /**
   * 预热语音引擎。
   *
   * Chrome 的 speechSynthesis 在**第一次** speak 时才加载引擎，首次出声因此
   * 多出 100~300 ms。垫音的全部意义是「0 延迟出声」，如果第一条垫音自己
   * 就要等引擎，等于没做。所以页面加载后先无声地说一个字，把引擎叫醒。
   */
  let warmedUp = false;
  function warmup() {
    if (!supported || !enabled || warmedUp) return;
    warmedUp = true;
    try {
      // volume 0 + 极短：听不到，但足以让引擎把音色加载进来
      const u = new SpeechSynthesisUtterance('嗯');
      const voice = pickChineseVoice();
      if (voice) u.voice = voice;
      u.lang = voice?.lang ?? 'zh-CN';
      u.volume = 0;
      u.rate = 1.6;
      window.speechSynthesis.speak(u);
      // ⚠ 不要 cancel：warmup 可能因为 VRM 加载阻塞而晚于第一次对话才执行，
      //   这时队列里已经排着垫音，cancel 会把「那个……」当场掐断。
      //   volume 0 的「嗯」自己会播完，代价只是占用队列 ~200 ms。
    } catch (e) {}
  }

  return {
    supported,
    speak,
    warmup,
    cancel,
    get speaking() {
      return speaking;
    },
    /** 系统里可用音色数量。为 0 时说明这台机器没有语音，口型要回退到文本时间轴 */
    get voiceCount() {
      return supported ? listVoices().length : 0;
    },
    get enabled() {
      return enabled;
    },
    set enabled(v) {
      enabled = !!v;
      if (!enabled) cancel();
    },
    get voiceName() {
      return pickChineseVoice()?.name ?? '(系统默认)';
    },
    /** 上一次真正说完的时长（onstart → onend）。null = 还没说完过 */
    get lastDurationMs() {
      return lastDurationMs;
    },
    /** 上一次说了多少个词边界。0 = 这个引擎不报（口型只能退回估算） */
    get lastBoundaryCount() {
      return lastBoundaryCount;
    },
  };
}
