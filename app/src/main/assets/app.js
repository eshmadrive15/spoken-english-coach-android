/* Spoken English Coach — Standalone Android App (Demo Mode + Direct Gemini Live/Audio API) */

(() => {
  "use strict";

  const STORAGE_KEY = "sec_mobile_state_v1";
  const LIVE_MODEL = "gemini-live-1";
  const AUDIO_MODEL = "gemini-3.8-flash";
  const REPEATED_THRESHOLD = 2;
  const MASTERY_USES = 3;
  const MASTERY_SESSIONS = 2;
  const CLIP_PADDING_MS = 400;

  const BUILTIN_SCENARIOS = [
    { id: "work-standup", title: "Daily Team Standup", category: "workplace", difficulty: "intermediate", userRole: "Team Member", aiRole: "Tech Lead", description: "Share yesterday's progress, today's plan, and blockers in a quick morning standup.", systemPrompt: "You are Alex, a supportive tech lead facilitating a daily standup. Ask what the user completed yesterday, what they plan for today, and any blockers." },
    { id: "work-interview", title: "Behavioral Job Interview", category: "workplace", difficulty: "upper-intermediate", userRole: "Job Candidate", aiRole: "Hiring Manager", description: "Practice talking about past projects, conflicts, and lessons learned naturally.", systemPrompt: "You are Maya, a warm hiring manager conducting a behavioral interview. Ask about a past challenge and follow up naturally." },
    { id: "work-client", title: "Client Status Call", category: "workplace", difficulty: "upper-intermediate", userRole: "Project Lead", aiRole: "Client Stakeholder", description: "Walk a stakeholder through timelines, trade-offs, and next steps.", systemPrompt: "You are Sam, a pragmatic client joining a weekly status call. Ask realistic questions about deliverables, risks, and dates." },
    { id: "work-exec", title: "Executive Update", category: "workplace", difficulty: "advanced", userRole: "Project Owner", aiRole: "VP", description: "Deliver a crisp summary of a proposal or quarterly update.", systemPrompt: "You are Jordan, a busy VP with 10 minutes. Ask for a concise update and brief follow-up questions on impact and risks." },
    { id: "ever-coffee", title: "Coffee Break Small Talk", category: "everyday", difficulty: "beginner", userRole: "Coworker", aiRole: "Colleague", description: "Chat about weekends, hobbies, travel plans, and food recommendations.", systemPrompt: "You are Priya, a cheerful colleague grabbing coffee. Make warm casual small talk about the week and weekend plans." },
    { id: "ever-errands", title: "Errands & Service Desk", category: "everyday", difficulty: "beginner", userRole: "Customer", aiRole: "Support Rep", description: "Reschedule an appointment, return an item, or ask for help clearly.", systemPrompt: "You are Chris, a helpful customer service representative handling an everyday request." },
    { id: "ever-network", title: "Casual Networking Mixer", category: "everyday", difficulty: "intermediate", userRole: "Attendee", aiRole: "New Contact", description: "Introduce yourself, describe what you do simply, and keep small talk flowing.", systemPrompt: "You are Elena at a casual meetup. Introduce yourself briefly and ask what work the user does." },
  ];

  const ZERO_CORRECTION_RULES = `
CRITICAL NON-CORRECTION RULES (NEVER BREAK THESE):
1. Do NOT correct the user's English during the conversation.
2. Do NOT rephrase, repeat back with fixed grammar, or mention pronunciation/word-stress errors.
3. Do NOT say "better way to say that" or "good fix".
4. Respond naturally to the MEANING of what the user says in 1 to 3 concise spoken sentences, asking open-ended follow-up questions.`.trim();

  const CORE_RUBRIC = `
SPOKEN ENGLISH ESSENTIALITY RUBRIC
Log ONLY essential mistakes that affect clarity, meaning, naturalness, or intelligibility in spoken workplace/everyday English.
Ignore everything non-essential completely (omit from output).

FLAG (ESSENTIAL):
- Meaning-affecting grammar/tense/subject-verb agreement/word order errors.
- High-impact preposition errors (e.g., "discuss about", "return back", "good in").
- Wrong word choice or collocations (e.g., "do a mistake", "say me").
- Unclear or awkward workplace phrasing.
- Intelligibility-hurting pronunciation or misplaced word stress.

IGNORE (DO NOT LOG):
- Fillers ("um", "uh", "like", "actually", "basically").
- Natural contractions ("gonna", "wanna", "I'm", "we'll").
- Minor isolated article slips where meaning is obvious.
- Harmless casual speech or self-corrections.
- Regional accents (Indian English, British English, American English).`.trim();

  function defaultState() {
    return {
      profile: {
        name: "Learner",
        role: "Software Professional",
        voice: "Kore",
        locale: "en-IN",
        pace: "natural",
        apiKey: "",
        ignoreRules: [],
      },
      scenarios: [...BUILTIN_SCENARIOS],
      sessions: [],
      mistakes: [],
      patterns: [],
      recommendedScenarioId: null,
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      return { ...defaultState(), ...parsed, profile: { ...defaultState().profile, ...(parsed.profile || {}) } };
    } catch {
      return defaultState();
    }
  }

  function saveState() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  let state = loadState();
  let ui = {
    view: "studio",
    patternFilter: "",
    scenarioFilter: "",
    ignoreDraft: [],
    liveActive: false,
    isMuted: false,
    transcriptVisible: true,
    timerHandle: null,
    simTimers: [],
    startMs: 0,
    sessionId: null,
    ws: null,
    inputCtx: null,
    inputNode: null,
    mediaStream: null,
    outputCtx: null,
    nextPlayTime: 0,
    activeSources: [],
    turnPcmChunks: [],
    turnStartMs: null,
    userTranscriptBuf: "",
    assistantTranscriptBuf: "",
    turns: [],
    pendingUserEl: null,
    pendingAiEl: null,
    clipUrls: new Map(),
  };

  // ------------------------------------------------------------------
  // IndexedDB for replayable WAV mistake clips (local only)
  // ------------------------------------------------------------------

  function openClipDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open("sec_clips_db", 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains("clips")) {
          req.result.createObjectStore("clips");
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function putClipBlob(id, blob) {
    try {
      const db = await openClipDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction("clips", "readwrite");
        tx.objectStore("clips").put(blob, id);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      ui.clipUrls.set(id, URL.createObjectURL(blob));
    } catch {}
  }

  async function getClipUrl(id) {
    if (ui.clipUrls.has(id)) return ui.clipUrls.get(id);
    try {
      const db = await openClipDb();
      const blob = await new Promise((resolve) => {
        const tx = db.transaction("clips", "readonly");
        const req = tx.objectStore("clips").get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
      if (!blob) return null;
      const url = URL.createObjectURL(blob);
      ui.clipUrls.set(id, url);
      return url;
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------------
  // Audio Helpers (PCM16 <-> WAV)
  // ------------------------------------------------------------------

  function encodeWavFromInt16(int16, sampleRate = 16000) {
    const buffer = new ArrayBuffer(44 + int16.length * 2);
    const view = new DataView(buffer);
    const writeStr = (off, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
    };
    writeStr(0, "RIFF");
    view.setUint32(4, 36 + int16.length * 2, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, "data");
    view.setUint32(40, int16.length * 2, true);
    for (let i = 0; i < int16.length; i++) {
      view.setInt16(44 + i * 2, int16[i], true);
    }
    return new Blob([buffer], { type: "audio/wav" });
  }

  function arrayBufferToBase64(buf) {
    const bytes = new Uint8Array(buf);
    let bin = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function base64ToArrayBuffer(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }

  function concatInt16(arrays) {
    const total = arrays.reduce((s, a) => s + a.length, 0);
    const out = new Int16Array(total);
    let pos = 0;
    for (const a of arrays) {
      out.set(a, pos);
      pos += a.length;
    }
    return out;
  }

  function downsampleToInt16(float32, srcRate, dstRate = 16000) {
    const ratio = srcRate / dstRate;
    const outLen = Math.max(1, Math.round(float32.length / ratio));
    const pcm = new Int16Array(outLen);
    let sum = 0;
    for (let i = 0; i < outLen; i++) {
      const idx = Math.min(float32.length - 1, Math.floor(i * ratio));
      const s = Math.max(-1, Math.min(1, float32[idx]));
      sum += s * s;
      pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return { int16: pcm, rms: Math.sqrt(sum / outLen) };
  }

  function formatTs(ms) {
    const sec = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(sec / 60);
    const r = sec % 60;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  function esc(str) {
    return String(str ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function $(id) { return document.getElementById(id); }

  function toast(msg, type = "") {
    const el = $("toast");
    el.textContent = msg;
    el.className = `toast ${type}`;
    el.hidden = false;
    clearTimeout(el._timer);
    el._timer = setTimeout(() => { el.hidden = true; }, 3400);
  }

  function normalizeKey(raw) {
    return String(raw || "grammar:general")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9:_-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "") || "grammar:general";
  }

  // ------------------------------------------------------------------
  // Pattern & Mistake Domain Logic
  // ------------------------------------------------------------------

  function upsertPattern(item, sessionId) {
    const key = normalizeKey(item.canonicalKey);
    let pat = state.patterns.find((p) => p.canonicalKey === key);
    if (!pat) {
      pat = {
        id: `pat-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
        canonicalKey: key,
        label: item.patternLabel,
        category: item.category,
        explanation: item.explanation,
        correctExample: item.correctExample || item.suggestedCorrection,
        occurrenceCount: 1,
        status: 1 >= REPEATED_THRESHOLD ? "repeated" : "active",
        cleanCount: 0,
        cleanSessionIds: [],
        lastSeenAt: new Date().toISOString(),
      };
      state.patterns.unshift(pat);
      return pat;
    }
    if (pat.status === "ignored") return pat;
    pat.occurrenceCount += 1;
    pat.lastSeenAt = new Date().toISOString();
    if (pat.status === "mastered") {
      pat.status = "repeated";
      pat.cleanCount = 0;
      pat.cleanSessionIds = [];
    } else if (pat.occurrenceCount >= REPEATED_THRESHOLD) {
      pat.status = "repeated";
    }
    if (item.patternLabel) pat.label = item.patternLabel;
    if (item.correctExample) pat.correctExample = item.correctExample;
    return pat;
  }

  function recordCleanOpportunity(patternId, sessionId) {
    const pat = state.patterns.find((p) => p.id === patternId);
    if (!pat || pat.status === "ignored" || pat.status === "mastered") return false;
    pat.cleanCount += 1;
    if (!pat.cleanSessionIds.includes(sessionId)) pat.cleanSessionIds.push(sessionId);
    if (pat.cleanCount >= MASTERY_USES && pat.cleanSessionIds.length >= MASTERY_SESSIONS) {
      pat.status = "mastered";
      return true;
    }
    return false;
  }

  function buildRubricText() {
    const ignores = state.profile.ignoreRules.length
      ? `\nLEARNER-SPECIFIC IGNORE RULES:\n${state.profile.ignoreRules.map((r) => `- ${r}`).join("\n")}`
      : "";
    return `${CORE_RUBRIC}${ignores}`;
  }

  // ------------------------------------------------------------------
  // Direct Gemini API Integration (Audio Analysis + Drill Generator)
  // ------------------------------------------------------------------

  async function geminiGenerateJson(parts) {
    const apiKey = state.profile.apiKey.trim();
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${AUDIO_MODEL}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: { responseMimeType: "application/json" },
      }),
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Gemini API ${res.status}: ${txt.slice(0, 140)}`);
    }
    const data = await res.json();
    const raw = data.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
    return JSON.parse(raw);
  }

  async function analyzeTurnAudioDirect(int16Pcm, sampleRate, turnStartMs, sessionId, transcriptHint) {
    const durationMs = Math.round((int16Pcm.length / sampleRate) * 1000);
    if (durationMs < 350) return [];
    const wavBlob = encodeWavFromInt16(int16Pcm, sampleRate);
    const b64 = arrayBufferToBase64(await wavBlob.arrayBuffer());
    const activePatterns = state.patterns
      .filter((p) => p.status === "active" || p.status === "repeated")
      .slice(0, 30)
      .map((p) => `- ${p.canonicalKey}: ${p.label}`)
      .join("\n") || "(none)";
    const ignoredPatterns = state.patterns
      .filter((p) => p.status === "ignored")
      .map((p) => `- ${p.canonicalKey}: ${p.label}`)
      .join("\n") || "(none)";

    const prompt = `${buildRubricText()}

Listen to this ${durationMs} ms spoken English clip. Return JSON strictly matching:
{
  "transcript": "string",
  "mistakes": [
    {
      "category": "grammar|tense|preposition|word_choice|collocation|workplace_phrasing|pronunciation|word_stress|intelligibility",
      "severity": "high|medium",
      "offsetStartMs": 0,
      "offsetEndMs": 500,
      "heardText": "string",
      "suggestedCorrection": "string",
      "explanation": "string",
      "whyEssential": "string",
      "canonicalKey": "lowercase-slug",
      "patternLabel": "short label",
      "correctExample": "sentence"
    }
  ]
}
Reuse an existing canonicalKey if it matches:
${activePatterns}
Do NOT log ignored patterns:
${ignoredPatterns}
Optional STT hint: ${transcriptHint || "(none)"}
If there are no essential mistakes, return "mistakes": [].`;

    const result = await geminiGenerateJson([
      { inlineData: { mimeType: "audio/wav", data: b64 } },
      { text: prompt },
    ]);

    const added = [];
    for (const item of result.mistakes || []) {
      const key = normalizeKey(item.canonicalKey);
      const ignored = state.patterns.find((p) => p.canonicalKey === key && p.status === "ignored");
      if (ignored) continue;

      const pat = upsertPattern(item, sessionId);
      if (pat.status === "ignored") continue;

      const relStart = Math.max(0, Math.min(Number(item.offsetStartMs) || 0, durationMs));
      const relEnd = Math.max(relStart + 300, Math.min(Number(item.offsetEndMs) || relStart + 600, durationMs));
      const clipStart = Math.max(0, relStart - CLIP_PADDING_MS);
      const clipEnd = Math.min(durationMs, relEnd + CLIP_PADDING_MS);
      const sIdx = Math.floor((clipStart / 1000) * sampleRate);
      const eIdx = Math.min(int16Pcm.length, Math.ceil((clipEnd / 1000) * sampleRate));
      const mistakeId = `mst-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`;

      let hasClip = false;
      if (eIdx > sIdx) {
        await putClipBlob(mistakeId, encodeWavFromInt16(int16Pcm.slice(sIdx, eIdx), sampleRate));
        hasClip = true;
      }

      const rec = {
        id: mistakeId,
        sessionId,
        patternId: pat.id,
        category: item.category || "grammar",
        severity: item.severity === "high" ? "high" : "medium",
        startMs: turnStartMs + relStart,
        endMs: turnStartMs + relEnd,
        timestampDisplay: formatTs(turnStartMs + relStart),
        heardText: item.heardText || "",
        suggestedCorrection: item.suggestedCorrection || "",
        explanation: item.explanation || "",
        whyEssential: item.whyEssential || "",
        hasClip,
        dismissed: false,
        createdAt: new Date().toISOString(),
      };
      state.mistakes.unshift(rec);
      added.push(rec);
    }
    saveState();
    return added;
  }

  async function generatePersonalizedDrill() {
    const repeated = state.patterns.filter((p) => p.status === "repeated");
    if (!repeated.length) {
      toast("No repeated mistakes yet. Practice a session first!", "error");
      return;
    }
    if (!state.profile.apiKey.trim()) {
      const id = `pers-${Date.now()}`;
      const sc = {
        id,
        title: `Personalized Drill: ${repeated[0].category.replaceAll("_", " ")}`,
        category: "personalized",
        difficulty: "intermediate",
        userRole: state.profile.role,
        aiRole: "Stakeholder Partner",
        description: `Tailored roleplay naturally eliciting: ${repeated.map((p) => p.label).join(" · ")}. Zero live corrections.`,
        systemPrompt: `Have a natural workplace conversation that repeatedly gives the user situations to use: ${repeated.map((p) => p.correctExample).join(" | ")}. Never correct the user.`,
      };
      state.scenarios.unshift(sc);
      state.recommendedScenarioId = id;
      saveState();
      renderAll();
      $("scenario-select").value = id;
      updateBrief();
      switchView("studio");
      toast("Generated personalized drill (Demo Mode).", "success");
      return;
    }

    toast("Generating personalized roleplay...");
    try {
      const prompt = `Create a realistic workplace or everyday roleplay scenario for a ${state.profile.role} that naturally elicits these repeated mistakes WITHOUT ever correcting live:
${JSON.stringify(repeated.map((p) => ({ label: p.label, example: p.correctExample, category: p.category })))}
Return JSON: {"title":"","category":"workplace|everyday","difficulty":"intermediate","userRole":"","aiRole":"","description":"","systemPrompt":""}`;
      const gen = await geminiGenerateJson([{ text: prompt }]);
      const id = `pers-${Date.now()}`;
      const sc = {
        id,
        title: gen.title || "Personalized Practice",
        category: "personalized",
        difficulty: gen.difficulty || "intermediate",
        userRole: gen.userRole || state.profile.role,
        aiRole: gen.aiRole || "Conversation Partner",
        description: gen.description || "Tailored roleplay targeting your repeated mistakes.",
        systemPrompt: gen.systemPrompt || gen.description || "",
      };
      state.scenarios.unshift(sc);
      state.recommendedScenarioId = id;
      saveState();
      renderAll();
      $("scenario-select").value = id;
      updateBrief();
      switchView("studio");
      toast(`Created drill: ${sc.title}`, "success");
    } catch (err) {
      toast(err.message, "error");
    }
  }

  // ------------------------------------------------------------------
  // Live Voice (Gemini Live 1 direct WebSocket) + Demo Simulation
  // ------------------------------------------------------------------

  function buildSystemPrompt() {
    const topic = $("custom-topic").value.trim();
    const sc = state.scenarios.find((s) => s.id === $("scenario-select").value);
    const paceMap = { slow: "Speak slightly slower and clearly.", natural: "Speak at a natural pace.", fast: "Speak at a brisk workplace pace." };
    const roleText = topic
      ? `Free-form topic: ${topic}. Have an engaging everyday/workplace conversation.`
      : sc
      ? `SCENARIO: ${sc.title}. Your role: ${sc.aiRole}. User role: ${sc.userRole}. ${sc.systemPrompt}`
      : "Have a friendly spoken English conversation.";
    return `${roleText}\nLearner: ${state.profile.name} (${state.profile.role}). ${paceMap[state.profile.pace] || paceMap.natural}\n\n${ZERO_CORRECTION_RULES}`;
  }

  function queuePcm24k(buf) {
    if (!ui.outputCtx) {
      ui.outputCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 24000 });
      ui.nextPlayTime = ui.outputCtx.currentTime;
    }
    if (ui.outputCtx.state === "suspended") ui.outputCtx.resume();
    const int16 = new Int16Array(buf);
    const ab = ui.outputCtx.createBuffer(1, int16.length, 24000);
    const ch = ab.getChannelData(0);
    for (let i = 0; i < int16.length; i++) ch[i] = int16[i] / 0x8000;
    const src = ui.outputCtx.createBufferSource();
    src.buffer = ab;
    src.connect(ui.outputCtx.destination);
    const startAt = Math.max(ui.outputCtx.currentTime, ui.nextPlayTime);
    src.start(startAt);
    ui.nextPlayTime = startAt + ab.duration;
    ui.activeSources.push(src);
    src.onended = () => { ui.activeSources = ui.activeSources.filter((s) => s !== src); };
  }

  function stopPlayback() {
    ui.activeSources.forEach((s) => { try { s.stop(); } catch {} });
    ui.activeSources = [];
    if (ui.outputCtx) ui.nextPlayTime = ui.outputCtx.currentTime;
  }

  function appendTranscript(who, text, delta = false) {
    const list = $("transcript-list");
    if (list.children.length === 1 && list.firstElementChild.classList.contains("card-sub")) {
      list.innerHTML = "";
    }
    const key = who === "user" ? "pendingUserEl" : "pendingAiEl";
    if (delta && ui[key]) {
      ui[key].querySelector(".tr-txt").textContent += text;
      list.scrollTop = list.scrollHeight;
      return;
    }
    const el = document.createElement("div");
    el.className = `tr-line ${who}`;
    el.innerHTML = `<div class="tr-who">${who === "user" ? "You" : "Coach"}</div><div class="tr-txt">${esc(text)}</div>`;
    list.appendChild(el);
    ui[key] = el;
    list.scrollTop = list.scrollHeight;
  }

  function setLiveChrome(active) {
    ui.liveActive = active;
    $("voice-stage").classList.toggle("is-live", active);
    $("start-btn").hidden = active;
    $("mute-btn").hidden = !active || !state.profile.apiKey.trim();
    $("end-btn").hidden = !active;
    $("scenario-select").disabled = active;
    $("custom-topic").disabled = active;
  }

  async function flushLiveUserTurn() {
    if (!ui.turnPcmChunks.length || ui.turnStartMs === null) return;
    const pcm = concatInt16(ui.turnPcmChunks);
    const tStart = ui.turnStartMs;
    const hint = ui.userTranscriptBuf.trim();
    ui.turnPcmChunks = [];
    ui.turnStartMs = null;
    ui.userTranscriptBuf = "";
    ui.turns.push({ speaker: "user", text: hint, startMs: tStart });
    if (state.profile.apiKey.trim()) {
      try {
        await analyzeTurnAudioDirect(pcm, 16000, tStart, ui.sessionId, hint);
        renderStats();
      } catch (err) {
        toast(`Analysis warning: ${err.message}`, "error");
      }
    }
  }

  function startDemoSession() {
    ui.sessionId = `demo-${Date.now()}`;
    ui.startMs = Date.now();
    $("transcript-list").innerHTML = "";
    setLiveChrome(true);
    $("stage-title").textContent = "Demo conversation running...";
    $("stage-hint").textContent = "Notice the coach responds only to meaning—mistakes are logged silently until you click End & Review.";
    ui.timerHandle = setInterval(() => {
      $("session-clock").textContent = formatTs(Date.now() - ui.startMs);
    }, 250);

    const script = [
      { who: "assistant", t: 200, text: "Morning! What did you wrap up yesterday, and is anything blocking your work today?" },
      { who: "user", t: 1700, text: "Yesterday I go to the client sync and we should discuss about the release timeline." },
      { who: "assistant", t: 3500, text: "Got it — what part of the timeline did the client care about most?" },
    ];
    ui.simTimers = script.map((item) =>
      setTimeout(() => {
        if (ui.liveActive) appendTranscript(item.who, item.text, false);
      }, item.t)
    );
  }

  function finishDemoSession() {
    ui.simTimers.forEach(clearTimeout);
    ui.simTimers = [];
    const sessId = ui.sessionId || `demo-${Date.now()}`;
    state.sessions.unshift({ id: sessId, title: $("scenario-select").selectedOptions[0]?.textContent || "Demo Standup", createdAt: new Date().toISOString() });

    const sampleMistakes = [
      {
        canonicalKey: "tense:past-irregular-go",
        patternLabel: "Use past tense 'went' for finished past events",
        category: "tense",
        severity: "high",
        startMs: 1800,
        endMs: 2600,
        heardText: "yesterday I go to the client sync",
        suggestedCorrection: "yesterday I went to the client sync",
        explanation: "Use simple past ('went') when referencing a finished time like 'yesterday'.",
        whyEssential: "Present tense with past time markers confuses timing in standups.",
        correctExample: "Yesterday I went to the design review.",
      },
      {
        canonicalKey: "preposition:discuss-about-to-discuss",
        patternLabel: "Drop 'about' after 'discuss'",
        category: "preposition",
        severity: "high",
        startMs: 3600,
        endMs: 4900,
        heardText: "we should discuss about the release timeline",
        suggestedCorrection: "we should discuss the release timeline",
        explanation: "Remove 'about' directly after 'discuss'—it already means 'talk about'.",
        whyEssential: "Very frequent preposition slip in workplace and client calls.",
        correctExample: "Let's discuss the release timeline tomorrow.",
      },
    ];

    for (const m of sampleMistakes) {
      const pat = upsertPattern(m, sessId);
      if (pat.status !== "ignored") {
        state.mistakes.unshift({
          id: `mst-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
          sessionId: sessId,
          patternId: pat.id,
          category: m.category,
          severity: m.severity,
          startMs: m.startMs,
          endMs: m.endMs,
          timestampDisplay: formatTs(m.startMs),
          heardText: m.heardText,
          suggestedCorrection: m.suggestedCorrection,
          explanation: m.explanation,
          whyEssential: m.whyEssential,
          hasClip: false,
          dismissed: false,
          createdAt: new Date().toISOString(),
        });
      }
    }
    const repeated = state.patterns.filter((p) => p.status === "repeated");
    if (repeated.length && !state.recommendedScenarioId) {
      const dr = {
        id: `pers-demo-${Date.now()}`,
        title: "Client Scope & Past Decisions",
        category: "personalized",
        difficulty: "intermediate",
        userRole: state.profile.role,
        aiRole: "Client Stakeholder",
        description: `Targets repeated patterns (${repeated.map((p) => p.label).join(", ")}) without live corrections.`,
        systemPrompt: "Ask naturally about yesterday's decisions and topics to align on before launch. Never correct grammar.",
      };
      state.scenarios.unshift(dr);
      state.recommendedScenarioId = dr.id;
    }
    saveState();
    cleanupLive();
    renderAll();
    toast("Demo review complete — open Mistakes tab to inspect!", "success");
  }

  async function startLiveGeminiCall() {
    ui.sessionId = `live-${Date.now()}`;
    ui.startMs = Date.now();
    ui.turns = [];
    ui.turnPcmChunks = [];
    ui.turnStartMs = null;
    ui.userTranscriptBuf = "";
    ui.assistantTranscriptBuf = "";
    $("transcript-list").innerHTML = "";
    ui.isMuted = false;
    $("mute-btn").textContent = "Mute";

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      ui.mediaStream = stream;
    } catch {
      toast("Microphone permission denied. Please allow mic access in Android Settings.", "error");
      return;
    }

    const wsUrl = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.BidiGenerateContent?key=${encodeURIComponent(state.profile.apiKey.trim())}`;
    const ws = new WebSocket(wsUrl);
    ui.ws = ws;
    setLiveChrome(true);
    $("stage-title").textContent = "Connecting to Gemini Live...";
    $("stage-hint").textContent = "No corrections will appear during conversation.";

    ws.onopen = () => {
      ws.send(JSON.stringify({
        setup: {
          model: `models/${LIVE_MODEL}`,
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: { prebuiltVoiceConfig: { voiceName: state.profile.voice } },
              languageCode: state.profile.locale,
            },
            thinkingConfig: { thinkingLevel: "minimal" },
          },
          systemInstruction: { parts: [{ text: buildSystemPrompt() }] },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
        },
      }));
      startMicStreaming(ws);
      ui.timerHandle = setInterval(() => {
        $("session-clock").textContent = formatTs(Date.now() - ui.startMs);
      }, 250);
    };

    ws.onmessage = async (evt) => {
      let msg;
      try {
        const text = typeof evt.data === "string" ? evt.data : await evt.data.text();
        msg = JSON.parse(text);
      } catch { return; }

      if (msg.setupComplete) {
        $("stage-title").textContent = "Listening — speak naturally";
        $("stage-hint").textContent = "Silent mistake logging active. Tap End & Review when finished.";
      }
      const sc = msg.serverContent;
      if (!sc) return;

      if (sc.inputTranscription?.text) {
        if (ui.turnStartMs === null) ui.turnStartMs = Date.now() - ui.startMs;
        ui.userTranscriptBuf += sc.inputTranscription.text;
        ui.pendingAiEl = null;
        appendTranscript("user", sc.inputTranscription.text, true);
      }
      if (sc.outputTranscription?.text) {
        ui.assistantTranscriptBuf += sc.outputTranscription.text;
        ui.pendingUserEl = null;
        appendTranscript("assistant", sc.outputTranscription.text, true);
      }
      if (sc.modelTurn?.parts) {
        if (ui.turnPcmChunks.length) flushLiveUserTurn();
        for (const p of sc.modelTurn.parts) {
          if (p.inlineData?.data) {
            queuePcm24k(base64ToArrayBuffer(p.inlineData.data));
          }
        }
      }
      if (sc.interrupted) stopPlayback();
      if (sc.turnComplete) {
        if (ui.assistantTranscriptBuf.trim()) {
          ui.turns.push({ speaker: "assistant", text: ui.assistantTranscriptBuf.trim() });
          ui.assistantTranscriptBuf = "";
        }
        ui.pendingUserEl = null;
        ui.pendingAiEl = null;
      }
    };

    ws.onerror = () => {
      toast("Gemini Live connection error — check your API key.", "error");
    };
    ws.onclose = () => {
      if (ui.liveActive) finishLiveGeminiCall();
    };
  }

  function startMicStreaming(ws) {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    ui.inputCtx = ctx;
    const src = ctx.createMediaStreamSource(ui.mediaStream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    ui.inputNode = proc;
    proc.onaudioprocess = (ev) => {
      if (!ws || ws.readyState !== WebSocket.OPEN || ui.isMuted) return;
      const { int16, rms } = downsampleToInt16(ev.inputBuffer.getChannelData(0), ctx.sampleRate, 16000);
      const scale = 1 + Math.min(0.28, rms * 1.5);
      $("orb-ring").style.transform = `scale(${scale.toFixed(3)})`;
      if (rms > 0.012) {
        if (ui.turnStartMs === null) ui.turnStartMs = Date.now() - ui.startMs;
        ui.turnPcmChunks.push(int16);
      } else if (ui.turnPcmChunks.length) {
        ui.turnPcmChunks.push(int16);
      }
      ws.send(JSON.stringify({
        realtimeInput: {
          audio: {
            mimeType: "audio/pcm;rate=16000",
            data: arrayBufferToBase64(int16.buffer),
          },
        },
      }));
    };
    src.connect(proc);
    proc.connect(ctx.destination);
  }

  async function finishLiveGeminiCall() {
    if (!ui.liveActive) return;
    const title = $("custom-topic").value.trim() || $("scenario-select").selectedOptions[0]?.textContent || "Live Call";
    const sessId = ui.sessionId;
    await flushLiveUserTurn();
    state.sessions.unshift({ id: sessId, title, createdAt: new Date().toISOString() });
    saveState();
    cleanupLive();
    renderAll();
    toast("Session ended & mistake log updated!", "success");
  }

  function cleanupLive() {
    clearInterval(ui.timerHandle);
    ui.timerHandle = null;
    ui.simTimers.forEach(clearTimeout);
    ui.simTimers = [];
    stopPlayback();
    if (ui.inputNode) { try { ui.inputNode.disconnect(); } catch {} ui.inputNode = null; }
    if (ui.inputCtx) { try { ui.inputCtx.close(); } catch {} ui.inputCtx = null; }
    if (ui.mediaStream) { ui.mediaStream.getTracks().forEach((t) => t.stop()); ui.mediaStream = null; }
    if (ui.ws) { try { ui.ws.close(); } catch {} ui.ws = null; }
    $("orb-ring").style.transform = "";
    $("stage-title").textContent = "Ready when you are";
    $("stage-hint").textContent = state.profile.apiKey.trim()
      ? "Tap Start Conversation to speak live with Gemini Live."
      : "Start a simulated standup in Demo Mode, or add a Gemini API key in Settings.";
    setLiveChrome(false);
  }

  // ------------------------------------------------------------------
  // WAV File Review
  // ------------------------------------------------------------------

  async function handleWavFile(file) {
    if (!file) return;
    if (!state.profile.apiKey.trim()) {
      toast("Add a Gemini API key in Settings to analyze WAV recordings.", "error");
      return;
    }
    $("upload-msg").textContent = `Analyzing ${file.name}...`;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const decoded = await ctx.decodeAudioData(await file.arrayBuffer());
      const mono = decoded.getChannelData(0);
      const { int16 } = downsampleToInt16(mono, decoded.sampleRate, 16000);
      ctx.close();
      const sessId = `wav-${Date.now()}`;
      state.sessions.unshift({ id: sessId, title: file.name, createdAt: new Date().toISOString() });
      const added = await analyzeTurnAudioDirect(int16, 16000, 0, sessId, "");
      $("upload-msg").textContent = `Done — ${added.length} essential mistake(s) logged.`;
      renderAll();
      toast(`Analyzed ${file.name}: ${added.length} mistake(s) logged.`, "success");
    } catch (err) {
      $("upload-msg").textContent = `Failed: ${err.message}`;
      toast(err.message, "error");
    }
  }

  // ------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------

  function switchView(name) {
    ui.view = name;
    document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${name}`));
    document.querySelectorAll(".bnav-btn").forEach((b) => b.classList.toggle("active", b.dataset.view === name));
    if (name === "mistakes") renderMistakes();
    if (name === "patterns") renderPatterns();
    if (name === "scenarios") renderScenarios();
  }

  function renderAll() {
    const hasKey = Boolean(state.profile.apiKey.trim());
    $("mode-dot").classList.toggle("live-ready", hasKey);
    $("topbar-mode").textContent = hasKey
      ? `Live AI Ready · ${state.profile.voice} (${state.profile.locale})`
      : "Demo Mode · Tap Settings for live AI";
    $("demo-banner").hidden = hasKey;
    renderStats();
    renderScenarioSelect();
    renderRecommended();
    renderMistakes();
    renderPatterns();
    renderScenarios();
  }

  function renderStats() {
    const activeMistakes = state.mistakes.filter((m) => !m.dismissed).length;
    const repeated = state.patterns.filter((p) => p.status === "repeated").length;
    const mastered = state.patterns.filter((p) => p.status === "mastered").length;
    $("stat-sessions").textContent = String(state.sessions.length);
    $("stat-repeated").textContent = String(repeated);
    $("stat-mastered").textContent = String(mastered);

    $("nav-mistake-badge").textContent = String(activeMistakes);
    $("nav-mistake-badge").hidden = activeMistakes === 0;
    $("nav-repeated-badge").textContent = String(repeated);
    $("nav-repeated-badge").hidden = repeated === 0;
  }

  function renderScenarioSelect() {
    const sel = $("scenario-select");
    const prev = sel.value;
    sel.innerHTML = state.scenarios
      .map((s) => `<option value="${esc(s.id)}">[${esc(s.category)}] ${esc(s.title)}</option>`)
      .join("");
    if (prev && state.scenarios.some((s) => s.id === prev)) sel.value = prev;
    updateBrief();
  }

  function updateBrief() {
    const topic = $("custom-topic").value.trim();
    const sc = state.scenarios.find((s) => s.id === $("scenario-select").value);
    $("scenario-brief").textContent = topic
      ? `Free-form topic: "${topic}". Zero live corrections.`
      : sc
      ? `${sc.description} (You: ${sc.userRole} · Coach: ${sc.aiRole})`
      : "";
  }

  function renderRecommended() {
    const card = $("recommended-card");
    const sc = state.scenarios.find((s) => s.id === state.recommendedScenarioId);
    if (!sc) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    $("rec-title").textContent = sc.title;
    $("rec-desc").textContent = sc.description;
  }

  async function renderMistakes() {
    const cat = $("filter-category").value;
    const showDis = $("filter-dismissed").checked;
    const list = state.mistakes.filter((m) => (!cat || m.category === cat) && (showDis || !m.dismissed));
    const el = $("mistakes-list");
    if (!list.length) {
      el.innerHTML = `<div class="card empty">No essential mistakes logged yet. Finish a session in Studio to see timestamped feedback here.</div>`;
      return;
    }

    el.innerHTML = list.map((m) => `
      <article class="card mistake-card ${m.dismissed ? "dismissed" : ""}">
        <div class="badges" style="justify-content:space-between">
          <div class="badges">
            <span class="ts-badge">${esc(m.timestampDisplay)}</span>
            <span class="badge">${esc(m.category.replaceAll("_", " "))}</span>
            <span class="badge ${m.severity === "high" ? "badge-danger" : "badge-warn"}">${esc(m.severity)}</span>
          </div>
          <span class="mono" style="font-size:11px;color:var(--ink-3)">${m.startMs}–${m.endMs} ms</span>
        </div>
        <div class="diff-box">
          <span class="heard">${esc(m.heardText)}</span>
          <span class="fixed">${esc(m.suggestedCorrection)}</span>
        </div>
        <p style="margin:0 0 4px;font-size:13.5px">${esc(m.explanation)}</p>
        <p style="margin:0;font-size:12.5px;color:var(--ink-2)"><strong>Why essential:</strong> ${esc(m.whyEssential)}</p>
        <div id="clip-slot-${esc(m.id)}"></div>
        <div class="mistake-actions">
          <div style="display:flex;gap:6px">
            ${!m.hasClip ? `<button class="btn btn-secondary btn-sm" type="button" data-speak="${esc(m.suggestedCorrection)}">Hear Fix</button>` : ""}
          </div>
          <div style="display:flex;gap:6px">
            <button class="btn btn-secondary btn-sm" type="button" data-dismiss="${esc(m.id)}">${m.dismissed ? "Restore" : "Dismiss"}</button>
            ${!m.dismissed ? `<button class="btn btn-ghost" type="button" data-ignore="${esc(m.id)}">Ignore Pattern</button>` : ""}
          </div>
        </div>
      </article>`).join("");

    for (const m of list) {
      if (m.hasClip) {
        const url = await getClipUrl(m.id);
        const slot = $(`clip-slot-${m.id}`);
        if (url && slot) {
          slot.innerHTML = `<audio class="clip-audio" controls preload="none" src="${url}"></audio>`;
        }
      }
    }
  }

  function renderPatterns() {
    const list = ui.patternFilter ? state.patterns.filter((p) => p.status === ui.patternFilter) : state.patterns;
    const el = $("patterns-list");
    if (!list.length) {
      el.innerHTML = `<div class="card empty">No patterns tracked yet. Mistakes occurring 2+ times automatically move to Repeated.</div>`;
      return;
    }
    el.innerHTML = list.map((p) => {
      const pct = Math.min(100, Math.round((p.cleanCount / MASTERY_USES) * 100));
      const bCls = p.status === "repeated" ? "badge-warn" : p.status === "mastered" ? "badge-success" : p.status === "active" ? "badge-accent" : "";
      return `
        <article class="card stack-sm">
          <div class="badges">
            <span class="badge ${bCls}">${esc(p.status)}</span>
            <span class="badge">${esc(p.category.replaceAll("_", " "))}</span>
            <span class="badge mono">${p.occurrenceCount}x</span>
          </div>
          <h3 class="card-title" style="margin:0">${esc(p.label)}</h3>
          <p class="card-sub">${esc(p.explanation)}</p>
          <p class="example-quote">"${esc(p.correctExample)}"</p>
          <div>
            <div style="display:flex;justify-content:space-between;font-size:11.5px;color:var(--ink-3)" class="mono">
              <span>Clean uses: ${p.cleanCount}/${MASTERY_USES}</span>
              <span>Sessions: ${p.cleanSessionIds.length}/${MASTERY_SESSIONS}</span>
            </div>
            <div class="progress-track"><div class="progress-fill ${p.status === "mastered" ? "mastered" : ""}" style="width:${pct}%"></div></div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            ${p.status !== "mastered" ? `<button class="btn btn-secondary btn-sm" type="button" data-pstatus-set="${esc(p.id)}:mastered">Mark Mastered</button>` : ""}
            ${p.status !== "ignored" ? `<button class="btn btn-ghost" type="button" data-pstatus-set="${esc(p.id)}:ignored">Ignore</button>` : `<button class="btn btn-secondary btn-sm" type="button" data-pstatus-set="${esc(p.id)}:active">Reactivate</button>`}
          </div>
        </article>`;
    }).join("");
  }

  function renderScenarios() {
    const list = ui.scenarioFilter ? state.scenarios.filter((s) => s.category === ui.scenarioFilter) : state.scenarios;
    const el = $("scenarios-list");
    if (!list.length) {
      el.innerHTML = `<div class="card empty">No scenarios here yet.</div>`;
      return;
    }
    el.innerHTML = list.map((s) => `
      <article class="card stack-sm">
        <div class="badges">
          <span class="badge ${s.category === "personalized" ? "badge-accent" : s.category === "workplace" ? "badge-warn" : ""}">${esc(s.category)}</span>
          <span class="badge">${esc(s.difficulty)}</span>
        </div>
        <h3 class="card-title" style="margin:0">${esc(s.title)}</h3>
        <p class="card-sub">${esc(s.description)}</p>
        <div style="font-size:12px;color:var(--ink-3)">You: ${esc(s.userRole)} · Coach: ${esc(s.aiRole)}</div>
        <button class="btn btn-primary btn-sm" type="button" data-use-sc="${esc(s.id)}" style="align-self:flex-start">Use in Studio</button>
      </article>`).join("");
  }

  function renderIgnoreChips() {
    const wrap = $("s-ignore-chips");
    if (!ui.ignoreDraft.length) {
      wrap.innerHTML = `<span class="card-sub">None yet.</span>`;
      return;
    }
    wrap.innerHTML = ui.ignoreDraft
      .map((r, i) => `<span class="chip">${esc(r)} <button type="button" data-rm-ig="${i}">×</button></span>`)
      .join("");
  }

  function openSheet(id) {
    $("backdrop").classList.add("open");
    $(id).classList.add("open");
  }

  function closeSheets() {
    $("backdrop").classList.remove("open");
    $("settings-sheet").classList.remove("open");
    $("scenario-sheet").classList.remove("open");
  }

  // Expose back button handler for Android WebView
  window.__coachHandleBack = () => {
    if ($("settings-sheet").classList.contains("open") || $("scenario-sheet").classList.contains("open")) {
      closeSheets();
      return true;
    }
    if (ui.view !== "studio") {
      switchView("studio");
      return true;
    }
    return false;
  };

  function bindEvents() {
    document.querySelectorAll(".bnav-btn").forEach((b) =>
      b.addEventListener("click", () => switchView(b.dataset.view))
    );
    $("scenario-select").addEventListener("change", updateBrief);
    $("custom-topic").addEventListener("input", updateBrief);

    $("start-btn").addEventListener("click", () => {
      if (state.profile.apiKey.trim()) startLiveGeminiCall();
      else startDemoSession();
    });
    $("end-btn").addEventListener("click", () => {
      if (state.profile.apiKey.trim() && ui.ws) finishLiveGeminiCall();
      else finishDemoSession();
    });
    $("mute-btn").addEventListener("click", () => {
      ui.isMuted = !ui.isMuted;
      $("mute-btn").textContent = ui.isMuted ? "Unmute" : "Mute";
    });
    $("toggle-transcript-btn").addEventListener("click", () => {
      ui.transcriptVisible = !ui.transcriptVisible;
      $("transcript-list").hidden = !ui.transcriptVisible;
      $("toggle-transcript-btn").textContent = ui.transcriptVisible ? "Hide" : "Show";
    });
    $("rec-start-btn").addEventListener("click", () => {
      if (state.recommendedScenarioId) {
        $("scenario-select").value = state.recommendedScenarioId;
        $("custom-topic").value = "";
        updateBrief();
      }
    });
    $("wav-input").addEventListener("change", (e) => {
      handleWavFile(e.target.files?.[0]);
      e.target.value = "";
    });

    // Mistakes
    $("filter-category").addEventListener("change", renderMistakes);
    $("filter-dismissed").addEventListener("change", renderMistakes);
    $("mistakes-list").addEventListener("click", (e) => {
      const sp = e.target.closest("[data-speak]");
      if (sp && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(sp.dataset.speak);
        u.lang = state.profile.locale;
        window.speechSynthesis.speak(u);
      }
      const dis = e.target.closest("[data-dismiss]");
      if (dis) {
        const m = state.mistakes.find((x) => x.id === dis.dataset.dismiss);
        if (m) {
          m.dismissed = !m.dismissed;
          saveState();
          renderStats();
          renderMistakes();
        }
      }
      const ig = e.target.closest("[data-ignore]");
      if (ig) {
        const m = state.mistakes.find((x) => x.id === ig.dataset.ignore);
        if (m) {
          m.dismissed = true;
          const pat = state.patterns.find((p) => p.id === m.patternId);
          if (pat) {
            pat.status = "ignored";
            state.profile.ignoreRules.push(`Ignore: ${pat.label}`);
          }
          saveState();
          renderAll();
          toast("Pattern ignored & added to rubric.", "success");
        }
      }
    });

    // Patterns
    $("pattern-tabs").addEventListener("click", (e) => {
      const t = e.target.closest(".pill-tab");
      if (!t) return;
      document.querySelectorAll("#pattern-tabs .pill-tab").forEach((x) => x.classList.remove("active"));
      t.classList.add("active");
      ui.patternFilter = t.dataset.pstatus;
      renderPatterns();
    });
    $("patterns-list").addEventListener("click", (e) => {
      const b = e.target.closest("[data-pstatus-set]");
      if (!b) return;
      const [id, st] = b.dataset.pstatusSet.split(":");
      const p = state.patterns.find((x) => x.id === id);
      if (p) {
        p.status = st;
        saveState();
        renderAll();
        toast(`Marked ${st}.`, "success");
      }
    });
    $("generate-drill-btn").addEventListener("click", generatePersonalizedDrill);

    // Scenarios
    $("scenario-tabs").addEventListener("click", (e) => {
      const t = e.target.closest(".pill-tab");
      if (!t) return;
      document.querySelectorAll("#scenario-tabs .pill-tab").forEach((x) => x.classList.remove("active"));
      t.classList.add("active");
      ui.scenarioFilter = t.dataset.scat;
      renderScenarios();
    });
    $("scenarios-list").addEventListener("click", (e) => {
      const b = e.target.closest("[data-use-sc]");
      if (!b) return;
      $("scenario-select").value = b.dataset.useSc;
      $("custom-topic").value = "";
      updateBrief();
      switchView("studio");
    });

    // Settings sheet
    const openSettings = () => {
      $("s-apikey").value = state.profile.apiKey;
      $("s-name").value = state.profile.name;
      $("s-role").value = state.profile.role;
      $("s-voice").value = state.profile.voice;
      $("s-locale").value = state.profile.locale;
      $("s-pace").value = state.profile.pace;
      ui.ignoreDraft = [...state.profile.ignoreRules];
      renderIgnoreChips();
      openSheet("settings-sheet");
    };
    $("open-settings-btn").addEventListener("click", openSettings);
    $("banner-settings-btn").addEventListener("click", openSettings);
    $("close-settings-btn").addEventListener("click", closeSheets);
    $("backdrop").addEventListener("click", closeSheets);
    $("s-add-ignore-btn").addEventListener("click", () => {
      const v = $("s-new-ignore").value.trim();
      if (!v) return;
      ui.ignoreDraft.push(v);
      $("s-new-ignore").value = "";
      renderIgnoreChips();
    });
    $("s-ignore-chips").addEventListener("click", (e) => {
      const rm = e.target.closest("[data-rm-ig]");
      if (!rm) return;
      ui.ignoreDraft.splice(Number(rm.dataset.rmIg), 1);
      renderIgnoreChips();
    });
    $("save-settings-btn").addEventListener("click", () => {
      state.profile.apiKey = $("s-apikey").value.trim();
      state.profile.name = $("s-name").value.trim() || "Learner";
      state.profile.role = $("s-role").value.trim() || "Professional";
      state.profile.voice = $("s-voice").value;
      state.profile.locale = $("s-locale").value;
      state.profile.pace = $("s-pace").value;
      state.profile.ignoreRules = [...ui.ignoreDraft];
      saveState();
      closeSheets();
      renderAll();
      toast(state.profile.apiKey ? "Settings saved — Live AI enabled!" : "Settings saved (Demo Mode).", "success");
    });
    $("reset-demo-btn").addEventListener("click", () => {
      state = defaultState();
      saveState();
      closeSheets();
      renderAll();
      toast("App data cleared.");
    });

    // Custom Scenario sheet
    $("open-scenario-btn").addEventListener("click", () => openSheet("scenario-sheet"));
    $("close-scenario-btn").addEventListener("click", closeSheets);
    $("save-scenario-btn").addEventListener("click", () => {
      const title = $("cs-title").value.trim();
      const desc = $("cs-desc").value.trim();
      if (!title || !desc) return toast("Enter a title and description.", "error");
      state.scenarios.unshift({
        id: `custom-${Date.now()}`,
        title,
        category: $("cs-cat").value,
        difficulty: $("cs-diff").value,
        userRole: $("cs-user").value.trim() || "You",
        aiRole: $("cs-ai").value.trim() || "Partner",
        description: desc,
        systemPrompt: `Roleplay '${title}'. ${desc}`,
      });
      $("cs-title").value = "";
      $("cs-desc").value = "";
      saveState();
      closeSheets();
      renderAll();
      toast(`Created "${title}".`, "success");
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    bindEvents();
    renderAll();
  });
})();
