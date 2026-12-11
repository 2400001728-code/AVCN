(function () {
  "use strict";

  const DATA = window.AVCN_DATA;
  if (!DATA) {
    document.getElementById("main-content").innerHTML =
      '<div class="card"><h2>Lỗi tải dữ liệu</h2><p>Không tìm thấy file <code>data.js</code>.</p></div>';
    return;
  }

  const STORAGE_KEY = "avcn_nttu_progress_v1";

  // Flatten questions & build lookup maps
  const ALL_QUESTIONS = [];
  const QUESTION_MAP = {};
  const MODULE_MAP = {};
  const VOCAB_MAP = {};

  DATA.modules.forEach((mod) => {
    MODULE_MAP[mod.id] = mod;
    mod.questions.forEach((q) => {
      const enriched = {
        ...q,
        moduleId: mod.id,
        moduleTitle: mod.title,
        moduleShort: mod.short,
        moduleColor: mod.color,
      };
      ALL_QUESTIONS.push(enriched);
      QUESTION_MAP[q.id] = enriched;
    });
  });

  // Build inline term matcher from DATA.vocab
  const TERM_MATCHERS = [];
  DATA.vocab.forEach((v) => {
    VOCAB_MAP[v.id] = v;
    const raw = v.term;
    // Extract clean term and acronym if present like "RAM (Random Access Memory)"
    const parenMatch = raw.match(/^(.+?)\s*\((.+?)\)$/);
    const candidates = parenMatch ? [parenMatch[1].trim(), parenMatch[2].trim()] : [raw.trim()];
    candidates.forEach((c) => {
      // Skip ultra-generic 2-char words or slash pairs that won't cleanly regex-match
      if (c.includes("/") || c.length < 2) return;
      TERM_MATCHERS.push({ patternText: c, vocabId: v.id });
    });
  });
  // Sort longest first so multi-word terms match before single words
  TERM_MATCHERS.sort((a, b) => b.patternText.length - a.patternText.length);

  function escapeRegex(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  const TERM_LOOKUP_BY_LOWER = {};
  const uniquePatterns = [];
  TERM_MATCHERS.forEach((m) => {
    const key = m.patternText.toLowerCase();
    if (!TERM_LOOKUP_BY_LOWER[key]) {
      TERM_LOOKUP_BY_LOWER[key] = [];
      uniquePatterns.push(escapeRegex(m.patternText));
    }
    TERM_LOOKUP_BY_LOWER[key].push(m.vocabId);
  });
  const INLINE_TERM_REGEX = new RegExp(`\\b(${uniquePatterns.join("|")})\\b`, "gi");

  function todayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function dateKeyOffset(daysAgo) {
    const d = new Date();
    d.setDate(d.getDate() - daysAgo);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  // Persistent Progress State
  function defaultProgress() {
    return {
      theme: "light",
      speechRate: 0.95,
      chatName: "",
      dailyGoal: 20,
      dailyCounts: {}, // YYYY-MM-DD -> count
      answered: {}, // qid -> { selected, correct, attempts, lastAt }
      mistakes: {}, // qid -> count
      bookmarks: {}, // qid -> true
      notes: {}, // qid -> string
      vocabMastered: {}, // vid -> true
      phrasesMastered: {}, // pid -> true
      puzzlesSolved: {}, // qid -> true
      matchBest: {}, // filterKey -> bestSeconds
      examHistory: [], // [{ date, title, score, total, seconds }]
    };
  }

  function loadProgress() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultProgress();
      const parsed = JSON.parse(raw);
      return { ...defaultProgress(), ...parsed };
    } catch {
      return defaultProgress();
    }
  }

  let progress = loadProgress();

  function saveProgress() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
    } catch {
      // Ignore quota errors
    }
    updateSidebarStats();
  }

  function recordDailyActivity(delta = 1) {
    const key = todayKey();
    progress.dailyCounts[key] = (progress.dailyCounts[key] || 0) + delta;
  }

  function getStreakDays() {
    let streak = 0;
    const todayDone = (progress.dailyCounts[todayKey()] || 0) > 0;
    let offset = todayDone ? 0 : 1;
    while ((progress.dailyCounts[dateKeyOffset(offset)] || 0) > 0) {
      streak += 1;
      offset += 1;
      if (offset > 3650) break;
    }
    return streak;
  }

  // App Transient State
  const state = {
    view: "dashboard", // dashboard | practice | exam | vocab | bank
    practice: {
      mode: "quiz", // quiz | cram
      source: "m1",
      shuffleQ: false,
      shuffleOpts: false,
      alwaysShowVi: false,
      autoNext: false,
      deck: [],
      index: 0,
      showHint: false,
      editingNote: false,
      sessionCorrect: 0,
      sessionTotal: 0,
    },
    exam: {
      phase: "setup",
      selectedModules: DATA.modules.map((m) => m.id),
      questionCount: 40,
      timeMinutes: 25,
      shuffleOpts: true,
      deck: [],
      index: 0,
      secondsLeft: 0,
      totalSeconds: 0,
      timerId: null,
      resultFilter: "all",
      title: "",
    },
    vocab: {
      subtab: "flashcard", // flashcard | match | glossary
      moduleFilter: "all",
      search: "",
      deck: [],
      index: 0,
      flipped: false,
      match: {
        pairs: [], // [{ id, term, vi }]
        leftCards: [],
        rightCards: [],
        selectedLeft: null,
        selectedRight: null,
        matchedIds: {},
        wrongPair: null,
        mistakes: 0,
        seconds: 0,
        timerId: null,
        finished: false,
      },
    },
    bank: {
      moduleFilter: "all",
      statusFilter: "all",
      search: "",
      showAnswers: true,
      showVi: true,
      editingNoteId: null,
    },
    translate: {
      subtab: "frames", // frames | phrases | puzzle
      phraseCat: "all", // all | question | verb | adj | grammar | unmastered
      phraseSearch: "",
      phraseQuiz: {
        active: false,
        items: [],
        idx: 0,
        chosenIdx: null,
        score: 0,
      },
      puzzleModule: "all",
      puzzleDir: "en2vi", // en2vi | vi2en
      puzzleDeck: [],
      puzzleIdx: 0,
      revealedChunks: {},
      shuffledTiles: [],
      placedIndices: [],
      puzzleStatus: "idle", // idle | solved | wrong
    },
    currentTermModal: null,
  };

  // Helpers
  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // Safely render text with clickable inline IT terms (escaped segment by segment)
  function renderWithInlineTerms(text, moduleId) {
    const raw = String(text ?? "");
    let result = "";
    let lastIndex = 0;
    INLINE_TERM_REGEX.lastIndex = 0;
    let match;
    while ((match = INLINE_TERM_REGEX.exec(raw)) !== null) {
      const matchedStr = match[0];
      const candidates = TERM_LOOKUP_BY_LOWER[matchedStr.toLowerCase()];
      if (!candidates || !candidates.length) continue;
      const vid = candidates.find((id) => VOCAB_MAP[id]?.moduleId === moduleId) || candidates[0];
      result += esc(raw.slice(lastIndex, match.index));
      result += `<button type="button" class="inline-term" data-term-id="${vid}" title="Bấm để xem nghĩa thuật ngữ IT">${esc(matchedStr)}</button>`;
      lastIndex = match.index + matchedStr.length;
    }
    result += esc(raw.slice(lastIndex));
    return result;
  }

  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function buildOptionEntries(q, doShuffle) {
    const keys = Object.keys(q.options);
    const shouldShuffle = doShuffle && !q.lockOptionOrder;
    const orderedKeys = shouldShuffle ? shuffleArray(keys) : keys;
    const letters = ["A", "B", "C", "D"];
    return orderedKeys.map((origKey, idx) => ({
      origKey,
      displayKey: letters[idx],
      text: q.options[origKey],
      isCorrect: origKey === q.answer,
    }));
  }

  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add("hidden"), 2400);
  }

  function speakText(text) {
    if (!("speechSynthesis" in window)) {
      showToast("Trình duyệt không hỗ trợ đọc giọng nói.");
      return;
    }
    window.speechSynthesis.cancel();
    const cleaned = String(text)
      .replace(/_{2,}/g, " blank ")
      .replace(/\.{3,}/g, " blank ")
      .replace(/…+/g, " blank ");
    const utter = new SpeechSynthesisUtterance(cleaned);
    utter.lang = "en-US";
    utter.rate = Number(progress.speechRate) || 0.95;
    window.speechSynthesis.speak(utter);
  }

  function formatMMSS(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function openTermModal(vid) {
    const v = VOCAB_MAP[vid];
    if (!v) return;
    state.currentTermModal = v;
    const mod = MODULE_MAP[v.moduleId];
    document.getElementById("term-modal-mod").textContent = mod ? mod.short : `M${v.moduleId}`;
    document.getElementById("term-modal-title").textContent = v.term;
    document.getElementById("term-modal-pos").textContent = ` ${v.pos}`;
    document.getElementById("term-modal-vi").textContent = v.vi;
    document.getElementById("term-modal-def").textContent = v.definition;
    document.getElementById("term-modal-ex").textContent = `"${v.example}"`;
    document.getElementById("term-modal").classList.remove("hidden");
  }

  // Theme
  function applyTheme() {
    const theme = progress.theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", theme);
    const isDark = theme === "dark";
    document.getElementById("theme-icon").textContent = isDark ? "☀️" : "🌙";
    document.getElementById("theme-label").textContent = isDark ? "Chế độ sáng" : "Chế độ tối";
    document.getElementById("btn-theme-toggle-top").textContent = isDark ? "☀️" : "🌙";
  }

  function toggleTheme() {
    progress.theme = progress.theme === "dark" ? "light" : "dark";
    saveProgress();
    applyTheme();
  }

  // Sidebar & Navigation
  function updateSidebarStats() {
    const masteredCount = Object.values(progress.answered).filter((a) => a.correct).length;
    const mistakeCount = Object.keys(progress.mistakes).length;
    const pct = Math.round((masteredCount / ALL_QUESTIONS.length) * 100);
    const streak = getStreakDays();
    document.getElementById("sidebar-mastery").textContent = `${masteredCount} / ${ALL_QUESTIONS.length}`;
    document.getElementById("sidebar-progress-bar").style.width = `${pct}%`;
    document.getElementById("sidebar-mistakes-badge").textContent =
      mistakeCount > 0 ? `⚠️ ${mistakeCount} câu sai` : "✨ Không có câu sai";
    const streakEl = document.getElementById("sidebar-streak-badge");
    if (streakEl) streakEl.textContent = `🔥 ${streak} ngày`;
  }

  const VIEW_TITLES = {
    dashboard: "Tổng quan khóa học AVCN",
    translate: "Tập dịch & Ghép câu (Chuẩn bị trước 9 Modules)",
    practice: "Luyện tập theo Module",
    exam: "Thi thử tính giờ",
    vocab: "Từ vựng, Flashcards & Nối từ",
    bank: `Ngân hàng ${ALL_QUESTIONS.length} câu hỏi`,
  };

  function navigate(view) {
    if (state.view === "exam" && state.exam.phase === "running" && view !== "exam") {
      if (!confirm("Bài thi thử đang chạy. Thoát ra sẽ dừng đồng hồ và mất phiên thi hiện tại?")) {
        return;
      }
      stopExamTimer();
      state.exam.phase = "setup";
    }
    if (state.view === "vocab" && view !== "vocab") {
      stopMatchTimer();
    }
    state.view = view;
    document.querySelectorAll(".nav-item, .mb-nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === view);
    });
    document.getElementById("topbar-title").textContent = VIEW_TITLES[view] || "AVCN Master";
    closeMobileDrawer();
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function closeMobileDrawer() {
    document.getElementById("sidebar").classList.remove("open");
    document.getElementById("drawer-backdrop").classList.add("hidden");
  }

  // =========================
  // VIEW 1: DASHBOARD
  // =========================
  function renderDashboard() {
    const masteredCount = Object.values(progress.answered).filter((a) => a.correct).length;
    const attemptedCount = Object.keys(progress.answered).length;
    const mistakeCount = Object.keys(progress.mistakes).length;
    const bookmarkCount = Object.keys(progress.bookmarks).length;
    const vocabMasteredCount = Object.keys(progress.vocabMastered).length;
    const accuracy = attemptedCount > 0 ? Math.round((masteredCount / attemptedCount) * 100) : 0;

    const todayDone = progress.dailyCounts[todayKey()] || 0;
    const dailyGoal = progress.dailyGoal || 20;
    const dailyPct = Math.min(100, Math.round((todayDone / dailyGoal) * 100));
    const streak = getStreakDays();

    const modulesHtml = DATA.modules
      .map((mod) => {
        const modCorrect = mod.questions.filter((q) => progress.answered[q.id]?.correct).length;
        const modAttempted = mod.questions.filter((q) => progress.answered[q.id]).length;
        const modPct = Math.round((modCorrect / mod.questions.length) * 100);
        const modAcc = modAttempted > 0 ? `${Math.round((modCorrect / modAttempted) * 100)}% đúng` : "Chưa làm";

        return `
          <div class="module-card">
            <div class="module-card-top">
              <span class="mod-badge" style="background:${mod.color}">${esc(mod.short)}</span>
              <span class="mod-acc-pill">${modCorrect}/40 • ${modAcc}</span>
            </div>
            <div>
              <h3 class="module-title">${esc(mod.title)}</h3>
              <div class="module-vi">${esc(mod.titleVi)}</div>
            </div>
            <div class="topic-chips">
              ${mod.topics.map((t) => `<span class="chip">${esc(t)}</span>`).join("")}
            </div>
            <div class="progress-track">
              <div class="progress-fill" style="width:${modPct}%; background:${mod.color}"></div>
            </div>
            <div class="module-actions">
              <button class="btn-primary" data-action="start-practice" data-source="m${mod.id}">⚡ Luyện</button>
              <button class="btn-secondary" data-action="quick-exam" data-mod="${mod.id}">⏱️ Thi</button>
              <button class="btn-secondary" data-action="open-vocab" data-mod="${mod.id}">🗂️ Từ</button>
            </div>
          </div>
        `;
      })
      .join("");

    return `
      <section class="hero-banner">
        <div>
          <div class="hero-badge">🎓 ${esc(DATA.course.author)} • NTTU</div>
          <h1 class="hero-title">Chinh phục Anh Văn Chuyên Ngành CNTT</h1>
          <p class="hero-desc">Trọn bộ ${DATA.modules.length} Modules (${ALL_QUESTIONS.length} câu hỏi gồm 8 học phần gốc + Đề Giữa Kỳ form mới, bấm từ xem nghĩa ngay, phát âm tiếng Anh) cùng ${DATA.vocab.length} Flashcard &amp; Game nối từ.</p>
          <div class="hero-actions">
            <button class="hero-btn" data-action="start-practice" data-source="m9">
              🔥 Ôn Đề Giữa Kỳ (Form mới)
            </button>
            <button class="hero-btn-ghost" data-action="go-translate">
              🔤 Tập dịch &amp; ghép câu
            </button>
            <button class="hero-btn-ghost" data-action="start-practice" data-source="${mistakeCount > 0 ? "mistakes" : "m1"}">
              ${mistakeCount > 0 ? `⚠️ Ôn ${mistakeCount} câu sai` : "⚡ Module 1"}
            </button>
            <button class="hero-btn-ghost" data-action="go-exam">⏱️ Thi thử</button>
            ${bookmarkCount > 0 ? `<button class="hero-btn-ghost" data-action="start-practice" data-source="bookmarks">⭐ Đã lưu (${bookmarkCount})</button>` : ""}
          </div>
        </div>
        <div class="hero-stats-grid">
          <div class="hero-stat-pill">
            <div class="hero-stat-val">${masteredCount}<span style="font-size:14px;opacity:.75">/${ALL_QUESTIONS.length}</span></div>
            <div class="hero-stat-lbl">Câu đã nắm vững</div>
          </div>
          <div class="hero-stat-pill">
            <div class="hero-stat-val">${accuracy}%</div>
            <div class="hero-stat-lbl">Tỷ lệ chính xác</div>
          </div>
          <div class="hero-stat-pill">
            <div class="hero-stat-val">${mistakeCount}</div>
            <div class="hero-stat-lbl">Câu cần ôn lại</div>
          </div>
          <div class="hero-stat-pill">
            <div class="hero-stat-val">${vocabMasteredCount}<span style="font-size:14px;opacity:.75">/${DATA.vocab.length}</span></div>
            <div class="hero-stat-lbl">Từ vựng đã thuộc</div>
          </div>
        </div>
      </section>

      <section class="daily-goal-card">
        <div>
          <div style="font-weight:800;font-size:15px;">
            🔥 Chuỗi học tập: <span style="color:var(--warning);">${streak} ngày liên tiếp</span>
          </div>
          <div class="muted" style="font-size:13px;">
            Hôm nay đã làm <strong>${todayDone} / ${dailyGoal} câu</strong> ${todayDone >= dailyGoal ? "🎉 Đã đạt mục tiêu hôm nay!" : "— cố lên!"}
          </div>
        </div>
        <div class="daily-progress-wrap">
          <div class="progress-track" style="height:10px;">
            <div class="progress-fill" style="width:${dailyPct}%;background:${todayDone >= dailyGoal ? "var(--success)" : "linear-gradient(90deg,var(--primary),#0ea5e9)"}"></div>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          <span class="muted" style="font-size:12.5px;">Mục tiêu/ngày:</span>
          <select class="select-input" id="daily-goal-select" style="padding:5px 10px;font-size:13px;">
            ${[10, 20, 30, 50].map((g) => `<option value="${g}" ${dailyGoal === g ? "selected" : ""}>${g} câu</option>`).join("")}
          </select>
        </div>
      </section>

      <div class="section-header">
        <h2>${DATA.modules.length} Học phần (Modules 1–8 + Đề Giữa Kỳ)</h2>
        <span class="muted" style="font-size:13px">Chọn một module để luyện trắc nghiệm, thi thử 40 câu hoặc học từ vựng</span>
      </div>

      <div class="modules-grid">
        ${modulesHtml}
      </div>
    `;
  }

  // =========================
  // VIEW 2: PRACTICE MODE
  // =========================
  function initPracticeDeck(source) {
    state.practice.source = source || state.practice.source;
    const src = state.practice.source;
    let pool = [];
    if (src === "all") {
      pool = ALL_QUESTIONS.slice();
    } else if (src === "mistakes") {
      pool = ALL_QUESTIONS.filter((q) => progress.mistakes[q.id]);
    } else if (src === "bookmarks") {
      pool = ALL_QUESTIONS.filter((q) => progress.bookmarks[q.id]);
    } else if (src.startsWith("m")) {
      const mid = parseInt(src.slice(1), 10);
      pool = ALL_QUESTIONS.filter((q) => q.moduleId === mid);
    }

    if (state.practice.shuffleQ) {
      pool = shuffleArray(pool);
    }

    state.practice.deck = pool.map((q) => ({
      q,
      optEntries: buildOptionEntries(q, state.practice.shuffleOpts),
      selectedDisplayKey: null,
      revealed: false,
    }));
    state.practice.index = 0;
    state.practice.showHint = state.practice.alwaysShowVi;
    state.practice.editingNote = false;
    state.practice.sessionCorrect = 0;
    state.practice.sessionTotal = 0;
  }

  function renderPractice() {
    const p = state.practice;
    if (!p.deck.length && p.source !== "mistakes" && p.source !== "bookmarks") {
      initPracticeDeck(p.source);
    }

    const mistakeCnt = Object.keys(progress.mistakes).length;
    const bookmarkCnt = Object.keys(progress.bookmarks).length;

    const toolbar = `
      <div class="toolbar-card">
        <div class="toolbar-group">
          <div class="subtab-bar">
            <button class="subtab-btn ${p.mode === "quiz" ? "active" : ""}" data-practice-mode="quiz">📝 Trắc nghiệm</button>
            <button class="subtab-btn ${p.mode === "cram" ? "active" : ""}" data-practice-mode="cram">🎯 Học thuộc nhanh</button>
          </div>
          <select class="select-input" id="practice-source-select" aria-label="Chọn nguồn câu hỏi">
            ${DATA.modules.map((m) => `<option value="m${m.id}" ${p.source === `m${m.id}` ? "selected" : ""}>Module ${m.id}: ${esc(m.title)} (40)</option>`).join("")}
            <option value="all" ${p.source === "all" ? "selected" : ""}>Tất cả ${DATA.modules.length} Modules (${ALL_QUESTIONS.length} câu)</option>
            <option value="mistakes" ${p.source === "mistakes" ? "selected" : ""}>⚠️ Câu làm sai (${mistakeCnt})</option>
            <option value="bookmarks" ${p.source === "bookmarks" ? "selected" : ""}>⭐ Đã đánh dấu (${bookmarkCnt})</option>
          </select>
          <button class="btn-secondary btn-sm" id="btn-practice-restart">🔄 Làm lại</button>
        </div>
        <div class="toolbar-group">
          <label class="toggle-pill"><input type="checkbox" id="chk-shuffle-q" ${p.shuffleQ ? "checked" : ""}/> Trộn câu</label>
          ${p.mode === "quiz" ? `<label class="toggle-pill"><input type="checkbox" id="chk-shuffle-o" ${p.shuffleOpts ? "checked" : ""}/> Trộn đáp án</label>` : ""}
          <label class="toggle-pill"><input type="checkbox" id="chk-always-vi" ${p.alwaysShowVi ? "checked" : ""}/> Luôn hiện dịch</label>
          ${p.mode === "quiz" ? `<label class="toggle-pill"><input type="checkbox" id="chk-auto-next" ${p.autoNext ? "checked" : ""}/> Tự qua câu</label>` : ""}
        </div>
      </div>
    `;

    if (p.deck.length === 0) {
      return `
        ${toolbar}
        <div class="card" style="text-align:center;padding:40px 20px;">
          <div style="font-size:40px;margin-bottom:8px;">🎉</div>
          <h3 style="margin:0 0 8px;">Danh sách trống!</h3>
          <p class="muted" style="margin:0 0 16px;">
            ${p.source === "mistakes" ? "Tuyệt vời, bạn hiện không có câu nào làm sai cần ôn lại." : "Bạn chưa đánh dấu ngôi sao cho câu hỏi nào."}
          </p>
          <button class="btn-primary" data-action="start-practice" data-source="m1">Chuyển sang Module 1</button>
        </div>
      `;
    }

    const item = p.deck[p.index];
    const q = item.q;
    const isBookmarked = !!progress.bookmarks[q.id];
    const isMistake = !!progress.mistakes[q.id];
    const showViBox = p.alwaysShowVi || p.showHint || item.revealed;
    const savedNote = progress.notes[q.id] || "";

    const optsHtml = item.optEntries
      .map((opt) => {
        let cls = "option-btn";
        if (item.revealed) {
          if (opt.isCorrect) cls += " correct";
          else if (opt.displayKey === item.selectedDisplayKey) cls += " wrong";
        }
        return `
          <button class="${cls}" data-opt-key="${opt.displayKey}" ${item.revealed ? "disabled" : ""}>
            <span class="option-main">
              <span class="option-letter">${opt.displayKey}</span>
              <span>${esc(opt.text)}</span>
            </span>
            <span class="opt-speak-btn" role="button" tabindex="-1" data-speak-opt="${esc(opt.text)}" title="Nghe phát âm đáp án">🔊</span>
          </button>
        `;
      })
      .join("");

    const dotsHtml =
      p.deck.length <= 80
        ? `<div class="card" style="max-width:860px;margin:16px auto 0;padding:14px;">
            <div class="q-palette">
              ${p.deck
                .map((d, idx) => {
                  let cls = "q-dot";
                  if (idx === p.index) cls += " current";
                  if (d.revealed) {
                    const picked = d.optEntries.find((o) => o.displayKey === d.selectedDisplayKey);
                    cls += picked && picked.isCorrect ? " res-correct" : " res-wrong";
                  }
                  return `<button class="${cls}" data-jump-idx="${idx}">${idx + 1}</button>`;
                })
                .join("")}
            </div>
          </div>`
        : "";

    const jumpHtml =
      p.deck.length > 40
        ? `<span class="jump-box">
            Đi tới câu
            <input type="number" id="practice-jump-input" class="text-input" min="1" max="${p.deck.length}" value="${p.index + 1}" aria-label="Nhảy tới số câu" />
            <span>/ ${p.deck.length}</span>
          </span>`
        : "";

    const correctText = q.options[q.answer] || "";
    const answerAreaHtml =
      p.mode === "cram"
        ? !item.revealed
          ? `<button type="button" class="cram-reveal-btn" id="btn-cram-reveal">
               👁️ Tự nhớ trong đầu rồi chạm để xem đáp án đúng
             </button>`
          : `<div>
               <div class="cram-answer-card">
                 <div>
                   <div class="muted" style="font-size:12px;font-weight:700;">✅ ĐÁP ÁN ĐÚNG (${esc(q.answer)}):</div>
                   <div class="cram-answer-text">${esc(correctText)}</div>
                 </div>
                 <button type="button" class="btn-icon" data-speak-text="${esc(correctText)}" title="Nghe phát âm đáp án">🔊</button>
               </div>
               <div class="cram-rate-row">
                 <button type="button" class="btn-danger-outline" id="btn-cram-forgot">🔁 Chưa nhớ (Ôn lại)</button>
                 <button type="button" class="btn-primary" id="btn-cram-knew">✓ Đã nhớ</button>
               </div>
             </div>`
        : `<div class="options-list" style="margin-top:12px;">${optsHtml}</div>`;

    return `
      ${toolbar}
      <div class="quiz-card">
        <div class="quiz-meta">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="mod-badge" style="background:${q.moduleColor}">${esc(q.moduleShort)}</span>
            <span class="quiz-qnum">Câu ${p.index + 1} / ${p.deck.length} (Gốc #${q.number})</span>
            ${isMistake ? `<span class="chip" style="color:var(--danger);border-color:var(--danger)">Hay sai</span>` : ""}
            ${q.answerNote ? `<span class="chip" style="color:var(--warning);border-color:var(--warning)">ℹ️ Đáp án 2025</span>` : ""}
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            <span class="muted" style="font-size:12.5px;margin-right:4px;">Phiên này: <strong>${p.sessionCorrect}/${p.sessionTotal}</strong></span>
            <button class="btn-icon" id="btn-practice-note" title="Ghi chú cá nhân (N)">📝</button>
            <button class="btn-icon" id="btn-practice-hint" title="Hiện/Ẩn dịch tiếng Việt (H)">💡</button>
            <button class="btn-icon" id="btn-practice-speak" title="Đọc câu hỏi tiếng Anh (P)">🔊</button>
            <button class="btn-icon" id="btn-practice-star" title="Đánh dấu câu hỏi (S)">${isBookmarked ? "⭐" : "☆"}</button>
          </div>
        </div>

        <div class="quiz-question-row">
          <p class="quiz-question-text">${renderWithInlineTerms(q.question, q.moduleId)}</p>
        </div>

        ${showViBox && q.vi ? `<div class="vi-hint-box"><strong>🇻🇳 Gợi ý / Dịch nghĩa:</strong> ${esc(q.vi)}</div>` : ""}
        ${item.revealed && q.answerNote ? `<div class="answer-note-2025"><strong>⚠️ Cập nhật 2025:</strong> ${esc(q.answerNote)}</div>` : ""}

        <div style="margin-top:12px;">
          ${answerAreaHtml}
        </div>

        ${
          p.editingNote || savedNote
            ? `<div class="personal-note-box">
                <div style="display:flex;justify-content:space-between;align-items:center;">
                  <strong>📝 Ghi chú của bạn:</strong>
                  ${!p.editingNote ? `<button class="btn-ghost btn-sm" id="btn-edit-note-inline">Sửa</button>` : ""}
                </div>
                ${
                  p.editingNote
                    ? `<div class="note-editor-row">
                        <input type="text" class="text-input" id="practice-note-input" placeholder="Nhập mẹo nhớ cho câu này..." value="${esc(savedNote)}" />
                        <button class="btn-primary btn-sm" id="btn-save-note">Lưu</button>
                        <button class="btn-secondary btn-sm" id="btn-cancel-note">Hủy</button>
                      </div>`
                    : `<div style="margin-top:4px;">${esc(savedNote)}</div>`
                }
              </div>`
            : ""
        }

        <div class="quiz-footer">
          <button class="btn-secondary" id="btn-practice-prev" ${p.index === 0 ? "disabled" : ""}>← Câu trước</button>
          ${jumpHtml}
          <div style="display:flex;gap:8px;align-items:center;">
            ${isMistake && item.revealed ? `<button class="btn-ghost btn-sm" id="btn-clear-mistake">✓ Đã nhớ câu này</button>` : ""}
            <button class="btn-primary" id="btn-practice-next" ${p.index >= p.deck.length - 1 ? "disabled" : ""}>Câu tiếp theo →</button>
          </div>
        </div>
      </div>

      ${dotsHtml}

      <div class="shortcuts-bar">
        Bấm vào từ <span style="border-bottom:1.5px dashed var(--primary);padding:0 2px;">gạch chân</span> để xem nghĩa IT •
        Phím tắt: <span class="kbd">A</span>-<span class="kbd">D</span>/<span class="kbd">1</span>-<span class="kbd">4</span> •
        <span class="kbd">H</span> dịch • <span class="kbd">P</span> đọc • <span class="kbd">S</span> sao • <span class="kbd">←</span>/<span class="kbd">→</span>
      </div>
    `;
  }

  function handlePracticeAnswer(displayKey) {
    const p = state.practice;
    const item = p.deck[p.index];
    if (!item || item.revealed) return;

    item.selectedDisplayKey = displayKey;
    item.revealed = true;
    const chosen = item.optEntries.find((o) => o.displayKey === displayKey);
    const isCorrect = !!(chosen && chosen.isCorrect);

    p.sessionTotal += 1;
    if (isCorrect) p.sessionCorrect += 1;

    const prev = progress.answered[item.q.id] || { attempts: 0 };
    progress.answered[item.q.id] = {
      selected: chosen ? chosen.origKey : null,
      correct: isCorrect,
      attempts: prev.attempts + 1,
      lastAt: Date.now(),
    };

    if (!isCorrect) {
      progress.mistakes[item.q.id] = (progress.mistakes[item.q.id] || 0) + 1;
    } else if (p.source === "mistakes") {
      delete progress.mistakes[item.q.id];
    }

    recordDailyActivity(1);
    saveProgress();
    render();

    if (isCorrect && p.autoNext && p.index < p.deck.length - 1) {
      clearTimeout(handlePracticeAnswer._t);
      handlePracticeAnswer._t = setTimeout(() => {
        if (state.view === "practice" && p.index < p.deck.length - 1) {
          p.index += 1;
          p.showHint = p.alwaysShowVi;
          p.editingNote = false;
          render();
        }
      }, 950);
    }
  }

  function handleCramRate(knew) {
    const p = state.practice;
    const item = p.deck[p.index];
    if (!item) return;

    p.sessionTotal += 1;
    if (knew) p.sessionCorrect += 1;

    const prev = progress.answered[item.q.id] || { attempts: 0 };
    progress.answered[item.q.id] = {
      selected: knew ? item.q.answer : null,
      correct: knew,
      attempts: prev.attempts + 1,
      lastAt: Date.now(),
    };

    if (!knew) {
      progress.mistakes[item.q.id] = (progress.mistakes[item.q.id] || 0) + 1;
      // Put a wrong marker on the dot navigator
      item.selectedDisplayKey = "__FORGOT__";
    } else {
      delete progress.mistakes[item.q.id];
      const corrOpt = item.optEntries.find((o) => o.isCorrect);
      item.selectedDisplayKey = corrOpt ? corrOpt.displayKey : item.q.answer;
    }

    recordDailyActivity(1);
    saveProgress();

    if (p.index < p.deck.length - 1) {
      p.index += 1;
      p.showHint = p.alwaysShowVi;
      p.editingNote = false;
    }
    render();
  }

  // =========================
  // VIEW 3: MOCK EXAM MODE
  // =========================
  function stopExamTimer() {
    if (state.exam.timerId) {
      clearInterval(state.exam.timerId);
      state.exam.timerId = null;
    }
  }

  function startExamSession(customMods, count, minutes, title) {
    stopExamTimer();
    const mods = customMods || state.exam.selectedModules;
    const pool = ALL_QUESTIONS.filter((q) => mods.includes(q.moduleId));
    if (pool.length === 0) {
      showToast("Vui lòng chọn ít nhất 1 Module!");
      return;
    }
    const chosen = shuffleArray(pool).slice(0, Math.min(count, pool.length));
    state.exam.deck = chosen.map((q) => ({
      q,
      optEntries: buildOptionEntries(q, state.exam.shuffleOpts),
      chosenKey: null,
      flagged: false,
    }));
    state.exam.index = 0;
    state.exam.totalSeconds = minutes * 60;
    state.exam.secondsLeft = minutes * 60;
    state.exam.phase = "running";
    state.exam.resultFilter = "all";
    state.exam.title =
      title ||
      (mods.length === 8
        ? `Thi thử Tổng hợp (${chosen.length} câu)`
        : `Thi thử ${mods.map((m) => "M" + m).join(", ")} (${chosen.length} câu)`);

    if (minutes > 0) {
      state.exam.timerId = setInterval(() => {
        state.exam.secondsLeft -= 1;
        const timerEl = document.getElementById("exam-timer-display");
        if (timerEl) {
          timerEl.textContent = formatMMSS(Math.max(0, state.exam.secondsLeft));
          timerEl.className = "exam-timer" + (state.exam.secondsLeft < 60 ? " crit" : state.exam.secondsLeft < 300 ? " warn" : "");
        }
        if (state.exam.secondsLeft <= 0) {
          finishExamSession(true);
        }
      }, 1000);
    }
    render();
  }

  function finishExamSession(autoSubmitted) {
    stopExamTimer();
    const ex = state.exam;
    ex.phase = "result";
    let score = 0;
    let answeredCount = 0;
    ex.deck.forEach((d) => {
      const picked = d.optEntries.find((o) => o.displayKey === d.chosenKey);
      if (picked) answeredCount += 1;
      const ok = !!(picked && picked.isCorrect);
      if (ok) {
        score += 1;
      } else {
        progress.mistakes[d.q.id] = (progress.mistakes[d.q.id] || 0) + 1;
      }
      const prev = progress.answered[d.q.id] || { attempts: 0 };
      progress.answered[d.q.id] = {
        selected: picked ? picked.origKey : null,
        correct: ok,
        attempts: prev.attempts + 1,
        lastAt: Date.now(),
      };
    });

    if (answeredCount > 0) recordDailyActivity(answeredCount);

    const elapsed = ex.totalSeconds > 0 ? ex.totalSeconds - Math.max(0, ex.secondsLeft) : 0;
    progress.examHistory.unshift({
      date: new Date().toLocaleString("vi-VN"),
      title: ex.title,
      score,
      total: ex.deck.length,
      seconds: elapsed,
    });
    progress.examHistory = progress.examHistory.slice(0, 15);
    saveProgress();
    if (autoSubmitted) showToast("Hết giờ! Hệ thống đã tự động nộp bài.");
    render();
  }

  function renderExam() {
    const ex = state.exam;
    if (ex.phase === "setup") {
      const historyHtml = progress.examHistory.length
        ? `<div class="card" style="margin-top:18px;">
            <h3 style="margin:0 0 12px;font-size:16px;">📊 Lịch sử thi thử gần đây</h3>
            <div style="display:flex;flex-direction:column;gap:8px;">
              ${progress.examHistory
                .map(
                  (h) => `
                  <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 12px;background:var(--surface-2);border-radius:10px;border:1px solid var(--border);flex-wrap:wrap;gap:8px;">
                    <div>
                      <strong>${esc(h.title)}</strong>
                      <div class="muted" style="font-size:12px;">${esc(h.date)}${h.seconds ? ` • Thời gian: ${formatMMSS(h.seconds)}` : ""}</div>
                    </div>
                    <span class="mod-badge" style="background:${h.score / h.total >= 0.8 ? "var(--success)" : h.score / h.total >= 0.5 ? "var(--warning)" : "var(--danger)"}">
                      ${h.score}/${h.total} (${Math.round((h.score / h.total) * 100)}%)
                    </span>
                  </div>
                `
                )
                .join("")}
            </div>
          </div>`
        : "";

      return `
        <div class="card" style="max-width:820px;margin:0 auto;">
          <h2 style="margin:0 0 6px;">⏱️ Thiết lập bài thi thử</h2>
          <p class="muted" style="margin:0 0 16px;">Chọn các Module muốn thi, số lượng câu hỏi và thời gian làm bài giống thi thật.</p>

          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
            <strong>1. Chọn phạm vi Module:</strong>
            <div style="display:flex;gap:8px;">
              <button class="btn-ghost btn-sm" id="btn-exam-select-all">Chọn tất cả</button>
              <button class="btn-ghost btn-sm" id="btn-exam-clear-all">Bỏ chọn</button>
            </div>
          </div>
          <div class="mod-check-grid">
            ${DATA.modules
              .map(
                (m) => `
                <label class="mod-check-item">
                  <input type="checkbox" class="exam-mod-chk" value="${m.id}" ${ex.selectedModules.includes(m.id) ? "checked" : ""} />
                  <span>M${m.id}: ${esc(m.title)}</span>
                </label>
              `
              )
              .join("")}
          </div>

          <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(200px, 1fr));gap:14px;margin-top:16px;">
            <div>
              <label style="display:block;font-weight:700;font-size:13px;margin-bottom:6px;">2. Số lượng câu hỏi</label>
              <select class="select-input" id="exam-count-select" style="width:100%;">
                ${[20, 40, 60, 80, 120].map((n) => `<option value="${n}" ${ex.questionCount === n ? "selected" : ""}>${n} câu</option>`).join("")}
              </select>
            </div>
            <div>
              <label style="display:block;font-weight:700;font-size:13px;margin-bottom:6px;">3. Thời gian làm bài</label>
              <select class="select-input" id="exam-time-select" style="width:100%;">
                <option value="15" ${ex.timeMinutes === 15 ? "selected" : ""}>15 phút</option>
                <option value="25" ${ex.timeMinutes === 25 ? "selected" : ""}>25 phút</option>
                <option value="40" ${ex.timeMinutes === 40 ? "selected" : ""}>40 phút</option>
                <option value="60" ${ex.timeMinutes === 60 ? "selected" : ""}>60 phút</option>
                <option value="0" ${ex.timeMinutes === 0 ? "selected" : ""}>Không giới hạn</option>
              </select>
            </div>
            <div style="display:flex;align-items:flex-end;">
              <label class="toggle-pill" style="width:100%;justify-content:center;padding:10px;">
                <input type="checkbox" id="exam-shuffle-opts" ${ex.shuffleOpts ? "checked" : ""} /> Trộn thứ tự A/B/C/D
              </label>
            </div>
          </div>

          <div style="margin-top:20px;display:flex;gap:10px;flex-wrap:wrap;">
            <button class="btn-primary" id="btn-start-exam">🚀 Bắt đầu làm bài</button>
          </div>
        </div>
        ${historyHtml ? `<div style="max-width:820px;margin:0 auto;">${historyHtml}</div>` : ""}
      `;
    }

    if (ex.phase === "running") {
      const item = ex.deck[ex.index];
      const q = item.q;
      const answeredCount = ex.deck.filter((d) => d.chosenKey !== null).length;

      return `
        <div class="toolbar-card">
          <div>
            <strong>${esc(ex.title)}</strong>
            <div class="muted" style="font-size:12.5px;">Đã trả lời: <strong>${answeredCount}/${ex.deck.length}</strong> câu</div>
          </div>
          <div style="display:flex;align-items:center;gap:12px;">
            ${ex.totalSeconds > 0 ? `<div id="exam-timer-display" class="exam-timer ${ex.secondsLeft < 60 ? "crit" : ex.secondsLeft < 300 ? "warn" : ""}">⏱️ ${formatMMSS(ex.secondsLeft)}</div>` : `<div class="exam-timer">♾️ Không giới hạn</div>`}
            <button class="btn-primary" id="btn-submit-exam">Nộp bài</button>
          </div>
        </div>

        <div class="exam-layout">
          <div class="quiz-card" style="margin:0;max-width:none;">
            <div class="quiz-meta">
              <div style="display:flex;align-items:center;gap:8px;">
                <span class="mod-badge" style="background:${q.moduleColor}">${esc(q.moduleShort)}</span>
                <span class="quiz-qnum">Câu ${ex.index + 1} / ${ex.deck.length}</span>
              </div>
              <div style="display:flex;gap:6px;">
                <button class="btn-secondary btn-sm" id="btn-exam-flag">${item.flagged ? "🚩 Đã đánh dấu" : "🏳️ Xem lại sau"}</button>
                <button class="btn-icon" id="btn-exam-speak" title="Phát âm câu hỏi">🔊</button>
              </div>
            </div>

            <p class="quiz-question-text" style="margin-bottom:18px;">${esc(q.question)}</p>

            <div class="options-list">
              ${item.optEntries
                .map(
                  (opt) => `
                  <button class="option-btn ${item.chosenKey === opt.displayKey ? "selected" : ""}" data-exam-opt="${opt.displayKey}">
                    <span class="option-main">
                      <span class="option-letter">${opt.displayKey}</span>
                      <span>${esc(opt.text)}</span>
                    </span>
                  </button>
                `
                )
                .join("")}
            </div>

            <div class="quiz-footer">
              <button class="btn-secondary" id="btn-exam-prev" ${ex.index === 0 ? "disabled" : ""}>← Câu trước</button>
              <button class="btn-primary" id="btn-exam-next" ${ex.index >= ex.deck.length - 1 ? "disabled" : ""}>Câu tiếp →</button>
            </div>
          </div>

          <div class="card">
            <h3 style="margin:0 0 10px;font-size:15px;">Bảng câu hỏi</h3>
            <div class="q-palette">
              ${ex.deck
                .map((d, idx) => {
                  let cls = "q-dot";
                  if (idx === ex.index) cls += " current";
                  if (d.chosenKey !== null) cls += " answered";
                  if (d.flagged) cls += " flagged";
                  return `<button class="${cls}" data-exam-jump="${idx}">${idx + 1}</button>`;
                })
                .join("")}
            </div>
            <div class="muted" style="font-size:12px;margin-top:12px;">
              • Màu tím: Đã chọn đáp án<br/>
              • Chấm cam: Đánh dấu xem lại
            </div>
          </div>
        </div>
      `;
    }

    // Exam Result Screen
    let score = 0;
    const byMod = {};
    const wrongItems = [];
    ex.deck.forEach((d, idx) => {
      const picked = d.optEntries.find((o) => o.displayKey === d.chosenKey);
      const ok = !!(picked && picked.isCorrect);
      if (ok) score += 1;
      else wrongItems.push(d.q);

      const mid = d.q.moduleId;
      if (!byMod[mid]) byMod[mid] = { ok: 0, total: 0, title: d.q.moduleTitle, color: d.q.moduleColor, short: d.q.moduleShort };
      byMod[mid].total += 1;
      if (ok) byMod[mid].ok += 1;
      d._isCorrect = ok;
      d._idx = idx;
    });

    const pct = Math.round((score / ex.deck.length) * 100);
    const grade = pct >= 85 ? "Xuất sắc 🏆" : pct >= 70 ? "Khá tốt 👍" : pct >= 50 ? "Đạt yêu cầu ✅" : "Cần ôn tập thêm 📚";

    const filteredReview = ex.deck.filter((d) => {
      if (ex.resultFilter === "wrong") return !d._isCorrect;
      if (ex.resultFilter === "correct") return d._isCorrect;
      return true;
    });

    return `
      <div class="card" style="margin-bottom:18px;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:16px;">
          <div>
            <div class="muted" style="font-size:13px;">Kết quả bài thi • ${esc(ex.title)}</div>
            <h2 style="margin:4px 0;font-size:28px;">${score} / ${ex.deck.length} điểm (${pct}%) — ${grade}</h2>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            ${wrongItems.length > 0 ? `<button class="btn-primary" data-action="start-practice" data-source="mistakes">🔥 Luyện lại các câu sai</button>` : ""}
            <button class="btn-secondary" id="btn-exam-new">🔄 Thi bài mới</button>
          </div>
        </div>

        <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:16px;">
          ${Object.values(byMod)
            .map(
              (m) => `
              <span class="chip" style="padding:6px 10px;font-size:12.5px;">
                <strong style="color:${m.color}">${esc(m.short)}</strong>: ${m.ok}/${m.total} đúng
              </span>
            `
            )
            .join("")}
        </div>
      </div>

      <div class="toolbar-card">
        <strong>Chi tiết bài làm (${filteredReview.length} câu)</strong>
        <div class="toolbar-group">
          <button class="btn-sm ${ex.resultFilter === "all" ? "btn-primary" : "btn-secondary"}" data-res-filter="all">Tất cả (${ex.deck.length})</button>
          <button class="btn-sm ${ex.resultFilter === "wrong" ? "btn-primary" : "btn-secondary"}" data-res-filter="wrong">Làm sai (${ex.deck.length - score})</button>
          <button class="btn-sm ${ex.resultFilter === "correct" ? "btn-primary" : "btn-secondary"}" data-res-filter="correct">Làm đúng (${score})</button>
        </div>
      </div>

      <div class="bank-list">
        ${filteredReview
          .map((d) => {
            const q = d.q;
            return `
              <div class="bank-card" style="border-left:4px solid ${d._isCorrect ? "var(--success)" : "var(--danger)"}">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
                  <div>
                    <span class="mod-badge" style="background:${q.moduleColor}">${esc(q.moduleShort)}</span>
                    <strong style="margin-left:6px;">Câu ${d._idx + 1}</strong>
                    <span class="chip" style="margin-left:6px;color:${d._isCorrect ? "var(--success)" : "var(--danger)"}">${d._isCorrect ? "✓ Đúng" : d.chosenKey ? `✕ Chọn ${d.chosenKey}` : "✕ Bỏ trống"}</span>
                  </div>
                  <button class="btn-icon" data-speak-text="${esc(q.question)}">🔊</button>
                </div>
                <div style="font-weight:700;margin-bottom:8px;">${renderWithInlineTerms(q.question, q.moduleId)}</div>
                <div class="bank-opts">
                  ${d.optEntries
                    .map((o) => {
                      let cls = "bank-opt";
                      if (o.isCorrect) cls += " is-ans";
                      return `<div class="${cls}" style="${!o.isCorrect && o.displayKey === d.chosenKey ? "background:var(--danger-soft);border-color:var(--danger);" : ""}"><strong>${o.displayKey}.</strong> ${esc(o.text)}</div>`;
                    })
                    .join("")}
                </div>
                ${q.vi ? `<div class="vi-hint-box" style="margin-top:10px;margin-bottom:0;"><strong>🇻🇳 Giải thích:</strong> ${esc(q.vi)}</div>` : ""}
                ${q.answerNote ? `<div class="answer-note-2025"><strong>⚠️ Cập nhật 2025:</strong> ${esc(q.answerNote)}</div>` : ""}
              </div>
            `;
          })
          .join("")}
      </div>
    `;
  }

  // =========================
  // VIEW 4: VOCAB, FLASHCARDS & MATCH GAME
  // =========================
  function stopMatchTimer() {
    if (state.vocab.match.timerId) {
      clearInterval(state.vocab.match.timerId);
      state.vocab.match.timerId = null;
    }
  }

  function startMatchGame() {
    stopMatchTimer();
    const v = state.vocab;
    let pool = DATA.vocab.filter((it) => {
      if (v.moduleFilter === "unmastered") return !progress.vocabMastered[it.id];
      if (v.moduleFilter !== "all") return it.moduleId === Number(v.moduleFilter);
      return true;
    });
    if (pool.length < 4) pool = DATA.vocab.slice();
    const chosen = shuffleArray(pool).slice(0, Math.min(6, pool.length));
    const m = v.match;
    m.pairs = chosen;
    m.leftCards = shuffleArray(chosen.map((c) => ({ id: c.id, text: c.term })));
    m.rightCards = shuffleArray(chosen.map((c) => ({ id: c.id, text: c.vi })));
    m.selectedLeft = null;
    m.selectedRight = null;
    m.matchedIds = {};
    m.wrongPair = null;
    m.mistakes = 0;
    m.seconds = 0;
    m.finished = false;

    m.timerId = setInterval(() => {
      if (state.view !== "vocab" || state.vocab.subtab !== "match" || m.finished) return;
      m.seconds += 1;
      const el = document.getElementById("match-timer-display");
      if (el) el.textContent = formatMMSS(m.seconds);
    }, 1000);
  }

  function tryResolveMatch() {
    const m = state.vocab.match;
    if (!m.selectedLeft || !m.selectedRight) return;
    if (m.selectedLeft === m.selectedRight) {
      m.matchedIds[m.selectedLeft] = true;
      m.selectedLeft = null;
      m.selectedRight = null;
      if (Object.keys(m.matchedIds).length === m.pairs.length) {
        m.finished = true;
        stopMatchTimer();
        const fKey = String(state.vocab.moduleFilter);
        const prevBest = progress.matchBest[fKey];
        if (prevBest === undefined || m.seconds < prevBest) {
          progress.matchBest[fKey] = m.seconds;
          saveProgress();
        }
      }
      render();
    } else {
      m.mistakes += 1;
      const badL = m.selectedLeft;
      const badR = m.selectedRight;
      m.wrongPair = { left: badL, right: badR };
      m.selectedLeft = null;
      m.selectedRight = null;
      render();
      setTimeout(() => {
        m.wrongPair = null;
        if (state.view === "vocab" && state.vocab.subtab === "match") render();
      }, 450);
    }
  }

  function rebuildVocabDeck(doShuffle) {
    const v = state.vocab;
    let items = DATA.vocab.filter((item) => {
      if (v.moduleFilter === "unmastered") return !progress.vocabMastered[item.id];
      if (v.moduleFilter !== "all") return item.moduleId === Number(v.moduleFilter);
      return true;
    });
    if (v.search.trim()) {
      const kw = v.search.trim().toLowerCase();
      items = items.filter(
        (it) =>
          it.term.toLowerCase().includes(kw) ||
          it.vi.toLowerCase().includes(kw) ||
          it.definition.toLowerCase().includes(kw)
      );
    }
    v.deck = doShuffle ? shuffleArray(items) : items;
    v.index = 0;
    v.flipped = false;
  }

  function renderVocab() {
    const v = state.vocab;
    if (!v.deck.length && !v.search && v.moduleFilter === "all") {
      rebuildVocabDeck(false);
    }
    const masteredTotal = Object.keys(progress.vocabMastered).length;
    const card = v.deck[v.index];

    let bodyHtml = "";
    if (v.subtab === "flashcard") {
      bodyHtml = card
        ? `
          <div class="flashcard-stage">
            <div class="flashcard ${v.flipped ? "flipped" : ""}" id="flashcard-el">
              <div class="flashcard-face">
                <div style="display:flex;justify-content:space-between;align-items:center;">
                  <span class="mod-badge" style="background:${MODULE_MAP[card.moduleId].color}">M${card.moduleId}: ${esc(MODULE_MAP[card.moduleId].title)}</span>
                  <div style="display:flex;gap:6px;align-items:center;">
                    <span class="muted" style="font-size:12.5px;">Thẻ ${v.index + 1}/${v.deck.length}</span>
                    <button class="btn-icon" data-speak-text="${esc(card.term)}" title="Phát âm thuật ngữ">🔊</button>
                  </div>
                </div>
                <div>
                  <div class="fc-term">${esc(card.term)}</div>
                  <div class="fc-pos">${esc(card.pos)}</div>
                </div>
                <div style="text-align:center;" class="muted">
                  <span style="font-size:12.5px;">Nhấn vào thẻ (hoặc phím <span class="kbd">Space</span>) để lật xem nghĩa tiếng Việt</span>
                </div>
              </div>

              <div class="flashcard-face flashcard-back">
                <div style="display:flex;justify-content:space-between;align-items:center;">
                  <span class="chip">${progress.vocabMastered[card.id] ? "✓ Đã thuộc" : "Đang học"}</span>
                  <button class="btn-icon" data-speak-text="${esc(card.example)}" title="Đọc câu ví dụ">🔊</button>
                </div>
                <div>
                  <div class="fc-vi">${esc(card.vi)}</div>
                  <div class="fc-def">${esc(card.definition)}</div>
                  <div class="fc-example">"${esc(card.example)}"</div>
                </div>
                <div style="text-align:center;" class="muted"><span style="font-size:12px;">Nhấn để lật lại mặt trước</span></div>
              </div>
            </div>
          </div>

          <div style="display:flex;justify-content:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
            <button class="btn-secondary" id="btn-fc-prev" ${v.index === 0 ? "disabled" : ""}>← Trước</button>
            <button class="btn-danger-outline" id="btn-fc-unmaster">🔁 Cần ôn lại</button>
            <button class="btn-primary" id="btn-fc-master">✓ Đã thuộc từ này</button>
            <button class="btn-secondary" id="btn-fc-next" ${v.index >= v.deck.length - 1 ? "disabled" : ""}>Tiếp →</button>
          </div>
        `
        : `<div class="card" style="text-align:center;padding:30px;">Không có thẻ từ vựng nào khớp bộ lọc hiện tại.</div>`;
    } else if (v.subtab === "match") {
      const m = v.match;
      const fKey = String(v.moduleFilter);
      const best = progress.matchBest[fKey];
      if (!m.pairs.length) startMatchGame();

      bodyHtml = `
        <div class="card" style="max-width:820px;margin:0 auto 16px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;padding:14px 18px;">
          <div>
            <strong>🧩 Nối 6 cặp Thuật ngữ ↔ Nghĩa tiếng Việt</strong>
            <div class="muted" style="font-size:12.5px;">
              Đã nối: <strong>${Object.keys(m.matchedIds).length}/${m.pairs.length}</strong> • Sai: <strong>${m.mistakes}</strong>
              ${best !== undefined ? ` • Kỷ lục: <strong>${formatMMSS(best)}</strong>` : ""}
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:10px;">
            <div class="exam-timer" id="match-timer-display" style="font-size:16px;padding:6px 12px;">${formatMMSS(m.seconds)}</div>
            <button class="btn-primary btn-sm" id="btn-match-restart">🔄 Ván mới</button>
          </div>
        </div>

        ${
          m.finished
            ? `<div class="card" style="max-width:820px;margin:0 auto 18px;text-align:center;border-color:var(--success);background:var(--success-soft);">
                <h3 style="margin:0 0 6px;">🎉 Hoàn thành xuất sắc!</h3>
                <p style="margin:0 0 12px;">Thời gian: <strong>${formatMMSS(m.seconds)}</strong> • Số lần nhầm: <strong>${m.mistakes}</strong></p>
                <button class="btn-primary" id="btn-match-restart-2">Chơi tiếp 6 từ mới</button>
              </div>`
            : ""
        }

        <div class="match-board">
          <div class="match-col">
            ${m.leftCards
              .map((c) => {
                const matched = !!m.matchedIds[c.id];
                const selected = m.selectedLeft === c.id;
                const wrong = m.wrongPair && m.wrongPair.left === c.id;
                return `<button class="match-card ${matched ? "matched" : ""} ${selected ? "selected" : ""} ${wrong ? "wrong-flash" : ""}" data-match-left="${c.id}" ${matched ? "disabled" : ""}>
                  <span>${esc(c.text)}</span>
                  <span style="font-size:12px;opacity:.65;">EN</span>
                </button>`;
              })
              .join("")}
          </div>
          <div class="match-col">
            ${m.rightCards
              .map((c) => {
                const matched = !!m.matchedIds[c.id];
                const selected = m.selectedRight === c.id;
                const wrong = m.wrongPair && m.wrongPair.right === c.id;
                return `<button class="match-card ${matched ? "matched" : ""} ${selected ? "selected" : ""} ${wrong ? "wrong-flash" : ""}" data-match-right="${c.id}" ${matched ? "disabled" : ""}>
                  <span>${esc(c.text)}</span>
                  <span style="font-size:12px;opacity:.65;">VI</span>
                </button>`;
              })
              .join("")}
          </div>
        </div>
      `;
    } else {
      bodyHtml = `
        <div class="glossary-grid">
          ${v.deck
            .map(
              (it) => `
              <div class="glossary-item">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
                  <div>
                    <strong style="font-size:15.5px;">${esc(it.term)}</strong>
                    <span class="muted" style="font-family:var(--font-mono);font-size:12px;"> ${esc(it.pos)}</span>
                  </div>
                  <div style="display:flex;gap:4px;">
                    <button class="btn-icon" style="width:30px;height:30px;" data-speak-text="${esc(it.term)}">🔊</button>
                    <button class="btn-icon" style="width:30px;height:30px;" data-toggle-vocab="${it.id}" title="Đánh dấu đã thuộc">${progress.vocabMastered[it.id] ? "✅" : "⬜"}</button>
                  </div>
                </div>
                <div style="color:var(--primary);font-weight:700;font-size:14px;">${esc(it.vi)}</div>
                <div class="muted" style="font-size:13px;">${esc(it.definition)}</div>
              </div>
            `
            )
            .join("")}
        </div>
      `;
    }

    return `
      <div class="toolbar-card">
        <div class="toolbar-group">
          <div class="subtab-bar">
            <button class="subtab-btn ${v.subtab === "flashcard" ? "active" : ""}" data-vocab-subtab="flashcard">🃏 Flashcard</button>
            <button class="subtab-btn ${v.subtab === "match" ? "active" : ""}" data-vocab-subtab="match">🧩 Nối từ</button>
            <button class="subtab-btn ${v.subtab === "glossary" ? "active" : ""}" data-vocab-subtab="glossary">📖 Từ điển (${v.deck.length})</button>
          </div>
          <select class="select-input" id="vocab-module-filter">
            <option value="all" ${v.moduleFilter === "all" ? "selected" : ""}>Tất cả ${DATA.vocab.length} thuật ngữ</option>
            <option value="unmastered" ${v.moduleFilter === "unmastered" ? "selected" : ""}>Chưa thuộc (${DATA.vocab.length - masteredTotal})</option>
            ${DATA.modules.map((m) => `<option value="${m.id}" ${v.moduleFilter === String(m.id) ? "selected" : ""}>Module ${m.id}: ${esc(m.title)}</option>`).join("")}
          </select>
          ${v.subtab !== "match" ? `<input type="search" class="text-input" id="vocab-search-input" placeholder="Tìm thuật ngữ Anh / Việt..." value="${esc(v.search)}" />` : ""}
        </div>
        <div class="toolbar-group">
          <span class="muted" style="font-size:13px;">Đã thuộc: <strong>${masteredTotal}/${DATA.vocab.length}</strong></span>
          ${v.subtab === "flashcard" ? `<button class="btn-secondary btn-sm" id="btn-fc-shuffle">🔀 Trộn thẻ</button>` : ""}
        </div>
      </div>

      ${bodyHtml}
    `;
  }

  // =========================
  // VIEW 5: QUESTION BANK
  // =========================
  function renderBank() {
    const b = state.bank;
    const kw = b.search.trim().toLowerCase();

    const filtered = ALL_QUESTIONS.filter((q) => {
      if (b.moduleFilter !== "all" && q.moduleId !== Number(b.moduleFilter)) return false;
      if (b.statusFilter === "mistakes" && !progress.mistakes[q.id]) return false;
      if (b.statusFilter === "bookmarks" && !progress.bookmarks[q.id]) return false;
      if (b.statusFilter === "unanswered" && progress.answered[q.id]) return false;
      if (kw) {
        const blob = `${q.question} ${Object.values(q.options).join(" ")} ${q.vi} ${progress.notes[q.id] || ""}`.toLowerCase();
        if (!blob.includes(kw)) return false;
      }
      return true;
    });

    return `
      <div class="toolbar-card">
        <div class="toolbar-group" style="flex:1;">
          <input type="search" class="text-input" id="bank-search-input" style="min-width:220px;flex:1;max-width:340px;" placeholder="Tìm trong ${ALL_QUESTIONS.length} câu, dịch Việt, ghi chú..." value="${esc(b.search)}" />
          <select class="select-input" id="bank-mod-filter">
            <option value="all" ${b.moduleFilter === "all" ? "selected" : ""}>Tất cả ${DATA.modules.length} Modules</option>
            ${DATA.modules.map((m) => `<option value="${m.id}" ${b.moduleFilter === String(m.id) ? "selected" : ""}>M${m.id}: ${esc(m.title)}</option>`).join("")}
          </select>
          <select class="select-input" id="bank-status-filter">
            <option value="all" ${b.statusFilter === "all" ? "selected" : ""}>Mọi trạng thái</option>
            <option value="mistakes" ${b.statusFilter === "mistakes" ? "selected" : ""}>⚠️ Hay sai</option>
            <option value="bookmarks" ${b.statusFilter === "bookmarks" ? "selected" : ""}>⭐ Đã đánh dấu</option>
            <option value="unanswered" ${b.statusFilter === "unanswered" ? "selected" : ""}>Chưa làm</option>
          </select>
        </div>
        <div class="toolbar-group">
          <label class="toggle-pill"><input type="checkbox" id="bank-show-ans" ${b.showAnswers ? "checked" : ""}/> Hiện đáp án</label>
          <label class="toggle-pill"><input type="checkbox" id="bank-show-vi" ${b.showVi ? "checked" : ""}/> Hiện dịch Việt</label>
          <button class="btn-secondary btn-sm" id="btn-print-bank" title="In hoặc lưu thành PDF">🖨️ In / Lưu PDF</button>
        </div>
      </div>

      <div class="section-header">
        <h2>📚 Tìm thấy ${filtered.length} câu hỏi</h2>
      </div>

      <div class="bank-list">
        ${
          filtered.length === 0
            ? `<div class="card" style="text-align:center;padding:30px;">Không tìm thấy câu hỏi nào phù hợp với từ khóa.</div>`
            : filtered
                .map((q) => {
                  const note = progress.notes[q.id] || "";
                  const isEditing = b.editingNoteId === q.id;
                  return `
                  <div class="bank-card">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
                      <div>
                        <span class="mod-badge" style="background:${q.moduleColor}">${esc(q.moduleShort)}</span>
                        <strong style="margin-left:6px;">Câu ${q.number}</strong>
                        ${progress.mistakes[q.id] ? `<span class="chip" style="color:var(--danger);margin-left:6px;">Hay sai</span>` : ""}
                        ${q.answerNote ? `<span class="chip" style="color:var(--warning);margin-left:6px;">ℹ️ Đáp án 2025</span>` : ""}
                      </div>
                      <div style="display:flex;gap:6px;">
                        <button class="btn-icon" data-bank-note="${q.id}" title="Thêm/Sửa ghi chú">📝</button>
                        <button class="btn-icon" data-speak-text="${esc(q.question)}" title="Phát âm">🔊</button>
                        <button class="btn-icon" data-toggle-bookmark="${q.id}" title="Đánh dấu">${progress.bookmarks[q.id] ? "⭐" : "☆"}</button>
                      </div>
                    </div>
                    <div style="font-weight:700;font-size:15.5px;">${renderWithInlineTerms(q.question, q.moduleId)}</div>
                    <div class="bank-opts">
                      ${Object.entries(q.options)
                        .map(([k, txt]) => `<div class="bank-opt ${b.showAnswers && k === q.answer ? "is-ans" : ""}"><strong>${k}.</strong> ${esc(txt)}</div>`)
                        .join("")}
                    </div>
                    ${b.showVi && q.vi ? `<div class="vi-hint-box" style="margin-top:10px;margin-bottom:0;"><strong>🇻🇳 Dịch &amp; ghi chú:</strong> ${esc(q.vi)}</div>` : ""}
                    ${b.showAnswers && q.answerNote ? `<div class="answer-note-2025"><strong>⚠️ Cập nhật 2025:</strong> ${esc(q.answerNote)}</div>` : ""}
                    ${
                      isEditing || note
                        ? `<div class="personal-note-box">
                            <strong>📝 Ghi chú của bạn:</strong>
                            ${
                              isEditing
                                ? `<div class="note-editor-row">
                                    <input type="text" class="text-input" id="bank-note-input" placeholder="Nhập ghi chú..." value="${esc(note)}" />
                                    <button class="btn-primary btn-sm" data-bank-save-note="${q.id}">Lưu</button>
                                    <button class="btn-secondary btn-sm" id="btn-bank-cancel-note">Hủy</button>
                                  </div>`
                                : `<div style="margin-top:4px;">${esc(note)}</div>`
                            }
                          </div>`
                        : ""
                    }
                  </div>
                `;
                })
                .join("")
        }
      </div>
    `;
  }

  // =========================
  // VIEW 6: TRANSLATE & SENTENCE BUILDER
  // =========================
  function initPuzzleDeck() {
    const t = state.translate;
    const allPuzzles = DATA.sentencePuzzles || [];
    t.puzzleDeck =
      t.puzzleModule === "all"
        ? allPuzzles.slice()
        : allPuzzles.filter((p) => p.moduleId === Number(t.puzzleModule));
    t.puzzleIdx = 0;
    loadCurrentPuzzle();
  }

  function loadCurrentPuzzle() {
    const t = state.translate;
    const puzzle = t.puzzleDeck[t.puzzleIdx];
    t.revealedChunks = {};
    t.placedIndices = [];
    t.puzzleStatus = "idle";
    if (!puzzle) {
      t.shuffledTiles = [];
      return;
    }
    const targetTokens = t.puzzleDir === "en2vi" ? puzzle.viTokens : puzzle.chunks.map((c) => c.en);
    const indexed = targetTokens.map((txt, idx) => ({ idx, txt }));
    t.shuffledTiles = shuffleArray(indexed);
  }

  function startPhraseQuiz() {
    const allPhrases = DATA.corePhrases || [];
    const pool = shuffleArray(allPhrases).slice(0, Math.min(10, allPhrases.length));
    const items = pool.map((p) => {
      const distractors = shuffleArray(allPhrases.filter((x) => x.id !== p.id)).slice(0, 3);
      const options = shuffleArray([
        { text: p.vi, isCorrect: true },
        ...distractors.map((d) => ({ text: d.vi, isCorrect: false })),
      ]);
      return { phrase: p, options };
    });
    state.translate.phraseQuiz = {
      active: true,
      items,
      idx: 0,
      chosenIdx: null,
      score: 0,
    };
  }

  function renderTranslate() {
    const t = state.translate;
    const frames = DATA.questionFrames || [];
    const phrases = DATA.corePhrases || [];
    const puzzles = DATA.sentencePuzzles || [];
    const solvedCount = Object.keys(progress.puzzlesSolved || {}).length;
    const phraseMasteredCount = Object.keys(progress.phrasesMastered || {}).length;

    if (!t.puzzleDeck.length && puzzles.length) {
      initPuzzleDeck();
    }

    const stepsHeader = `
      <div class="steps-banner">
        <button type="button" class="step-pill-card ${t.subtab === "frames" ? "active" : ""}" data-translate-subtab="frames">
          <div style="font-weight:800;font-size:14px;">📐 Bước 1: ${frames.length} Mẫu câu hỏi tủ</div>
          <div class="muted" style="font-size:12px;">Nắm cấu trúc lặp lại của >80% đề thi</div>
        </button>
        <button type="button" class="step-pill-card ${t.subtab === "phrases" ? "active" : ""}" data-translate-subtab="phrases">
          <div style="font-weight:800;font-size:14px;">🧱 Bước 2: ${phrases.length} Cụm từ gốc (${phraseMasteredCount}/${phrases.length})</div>
          <div class="muted" style="font-size:12px;">Động từ, từ nối &amp; test nhanh 10 câu</div>
        </button>
        <button type="button" class="step-pill-card ${t.subtab === "puzzle" ? "active" : ""}" data-translate-subtab="puzzle">
          <div style="font-weight:800;font-size:14px;">🧩 Bước 3: Ghép câu dịch (${solvedCount}/${puzzles.length})</div>
          <div class="muted" style="font-size:12px;">Thực hành tách cụm &amp; ghép câu thật</div>
        </button>
      </div>
    `;

    let bodyHtml = "";

    if (t.subtab === "frames") {
      bodyHtml = `
        <div class="card" style="margin-bottom:14px;padding:14px 18px;">
          <strong>💡 Mẹo đọc hiểu nhanh cho người mất gốc:</strong> Hầu hết các câu hỏi AVCN đều bắt đầu bằng 14 khung câu dưới đây. Chỉ cần thuộc nghĩa của phần khung là bạn đã hiểu câu đang hỏi cái gì!
        </div>
        <div class="frame-grid">
          ${frames
            .map(
              (f, idx) => `
              <div class="frame-card">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                  <span class="chip">Mẫu #${idx + 1}</span>
                  <button class="btn-icon" style="width:32px;height:32px;" data-speak-text="${esc(f.example)}" title="Nghe câu ví dụ">🔊</button>
                </div>
                <div class="frame-pattern">${esc(f.pattern)}</div>
                <div class="frame-vi">🇻🇳 ${esc(f.vi)}</div>
                <div class="chunk-strip">
                  ${f.chunks
                    .map(
                      (c) => `
                      <div class="chunk-pill">
                        <span class="chunk-en">${esc(c.en)}</span>
                        <span class="chunk-vi">${esc(c.vi)}</span>
                      </div>
                    `
                    )
                    .join("")}
                </div>
                <div class="vi-hint-box" style="margin:0;font-size:12.5px;">
                  <strong>Mẹo:</strong> ${esc(f.tip)}
                </div>
                <div class="muted" style="font-size:12.5px;border-top:1px solid var(--border);padding-top:8px;">
                  <strong>Ví dụ thật (M${f.moduleId}):</strong> "${esc(f.example)}"<br/>
                  <span>→ ${esc(f.exampleVi)}</span>
                </div>
              </div>
            `
            )
            .join("")}
        </div>
      `;
    } else if (t.subtab === "phrases") {
      if (t.phraseQuiz.active) {
        const pq = t.phraseQuiz;
        if (pq.idx >= pq.items.length) {
          bodyHtml = `
            <div class="card" style="max-width:640px;margin:0 auto;text-align:center;padding:30px 20px;">
              <div style="font-size:42px;margin-bottom:8px;">🎯</div>
              <h2 style="margin:0 0 8px;">Hoàn thành Test Cụm Từ: ${pq.score} / ${pq.items.length}</h2>
              <p class="muted" style="margin:0 0 18px;">Chúc mừng bạn đã nắm thêm các cụm từ cốt lõi để đọc hiểu đề thi!</p>
              <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
                <button class="btn-primary" id="btn-start-phrase-quiz">🔄 Thi lại 10 cụm mới</button>
                <button class="btn-secondary" id="btn-pq-exit">← Quay lại danh sách cụm từ</button>
              </div>
            </div>
          `;
        } else {
          const cur = pq.items[pq.idx];
          const revealed = pq.chosenIdx !== null;
          bodyHtml = `
            <div class="quiz-card" style="max-width:680px;">
              <div class="quiz-meta">
                <span class="quiz-qnum">Test cụm từ ${pq.idx + 1} / ${pq.items.length}</span>
                <div style="display:flex;gap:6px;align-items:center;">
                  <span class="muted" style="font-size:12.5px;">Đúng: <strong>${pq.score}</strong></span>
                  <button class="btn-icon" data-speak-text="${esc(cur.phrase.en)}" title="Phát âm">🔊</button>
                  <button class="btn-secondary btn-sm" id="btn-pq-exit">Thoát</button>
                </div>
              </div>
              <div style="text-align:center;padding:12px 0 16px;">
                <div class="muted" style="font-size:12.5px;margin-bottom:4px;">Cụm từ này trong đề AVCN nghĩa là gì?</div>
                <div style="font-size:24px;font-weight:800;color:var(--primary);">${esc(cur.phrase.en)}</div>
                <div class="muted" style="font-size:12.5px;font-style:italic;margin-top:6px;">"${esc(cur.phrase.example)}"</div>
              </div>
              <div class="options-list">
                ${cur.options
                  .map((o, i) => {
                    let cls = "option-btn";
                    if (revealed) {
                      if (o.isCorrect) cls += " correct";
                      else if (i === pq.chosenIdx) cls += " wrong";
                    }
                    return `<button class="${cls}" data-pq-opt="${i}" ${revealed ? "disabled" : ""}>
                      <span class="option-main">
                        <span class="option-letter">${["A", "B", "C", "D"][i]}</span>
                        <span>${esc(o.text)}</span>
                      </span>
                    </button>`;
                  })
                  .join("")}
              </div>
              ${
                revealed
                  ? `<div class="quiz-footer" style="justify-content:flex-end;">
                       <button class="btn-primary" id="btn-pq-next">${pq.idx < pq.items.length - 1 ? "Câu tiếp →" : "Xem kết quả →"}</button>
                     </div>`
                  : ""
              }
            </div>
          `;
        }
      } else {
        const kw = t.phraseSearch.trim().toLowerCase();
        const filteredPhrases = phrases.filter((p) => {
          if (t.phraseCat === "unmastered" && progress.phrasesMastered[p.id]) return false;
          else if (t.phraseCat !== "all" && t.phraseCat !== "unmastered" && p.cat !== t.phraseCat) return false;
          if (kw) {
            const blob = `${p.en} ${p.vi} ${p.example}`.toLowerCase();
            if (!blob.includes(kw)) return false;
          }
          return true;
        });

        bodyHtml = `
          <div class="toolbar-card">
            <div class="toolbar-group">
              <select class="select-input" id="phrase-cat-filter">
                <option value="all" ${t.phraseCat === "all" ? "selected" : ""}>Tất cả ${phrases.length} cụm từ</option>
                <option value="question" ${t.phraseCat === "question" ? "selected" : ""}>❓ Cụm hỏi bài (15)</option>
                <option value="verb" ${t.phraseCat === "verb" ? "selected" : ""}>⚡ Động từ cốt lõi (20)</option>
                <option value="adj" ${t.phraseCat === "adj" ? "selected" : ""}>🏷️ Tính từ &amp; Mô tả (15)</option>
                <option value="grammar" ${t.phraseCat === "grammar" ? "selected" : ""}>🔗 Từ nối &amp; Ngữ pháp (10)</option>
                <option value="unmastered" ${t.phraseCat === "unmastered" ? "selected" : ""}>Chưa thuộc (${phrases.length - phraseMasteredCount})</option>
              </select>
              <input type="search" class="text-input" id="phrase-search-input" placeholder="Tìm cụm từ Anh / Việt..." value="${esc(t.phraseSearch)}" />
            </div>
            <div class="toolbar-group">
              <button class="btn-primary btn-sm" id="btn-start-phrase-quiz">🎯 Test nhanh 10 cụm</button>
            </div>
          </div>

          <div class="glossary-grid">
            ${filteredPhrases
              .map(
                (p) => `
                <div class="glossary-item">
                  <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
                    <div>
                      <strong style="font-size:15.5px;">${esc(p.en)}</strong>
                      <span class="muted" style="font-family:var(--font-mono);font-size:11.5px;"> ${esc(p.pos)}</span>
                    </div>
                    <div style="display:flex;gap:4px;">
                      <button class="btn-icon" style="width:30px;height:30px;" data-speak-text="${esc(p.en)}">🔊</button>
                      <button class="btn-icon" style="width:30px;height:30px;" data-toggle-phrase="${p.id}" title="Đánh dấu đã thuộc">${progress.phrasesMastered[p.id] ? "✅" : "⬜"}</button>
                    </div>
                  </div>
                  <div style="color:var(--primary);font-weight:700;font-size:14px;">${esc(p.vi)}</div>
                  <div class="muted" style="font-size:12.5px;font-style:italic;">"${esc(p.example)}"</div>
                </div>
              `
              )
              .join("")}
          </div>
        `;
      }
    } else {
      // Subtab 3: Sentence Chunk Builder Puzzle
      const puzzle = t.puzzleDeck[t.puzzleIdx];
      const q = puzzle ? QUESTION_MAP[puzzle.qid] : null;
      const targetTokens = puzzle
        ? t.puzzleDir === "en2vi"
          ? puzzle.viTokens
          : puzzle.chunks.map((c) => c.en)
        : [];
      const placedText = t.placedIndices.map((tileIdx) => t.shuffledTiles[tileIdx]?.txt || "").join(" ");

      bodyHtml = `
        <div class="toolbar-card">
          <div class="toolbar-group">
            <select class="select-input" id="puzzle-mod-filter">
              <option value="all" ${t.puzzleModule === "all" ? "selected" : ""}>Tất cả ${DATA.modules.length} Modules (${puzzles.length} câu)</option>
              ${DATA.modules.map((m) => `<option value="${m.id}" ${t.puzzleModule === String(m.id) ? "selected" : ""}>Module ${m.id}: ${esc(m.title)} (5)</option>`).join("")}
            </select>
            <select class="select-input" id="puzzle-dir-select">
              <option value="en2vi" ${t.puzzleDir === "en2vi" ? "selected" : ""}>🇬🇧 → 🇻🇳 Đọc tiếng Anh, ghép nghĩa Việt</option>
              <option value="vi2en" ${t.puzzleDir === "vi2en" ? "selected" : ""}>🇻🇳 → 🇬🇧 Nhìn nghĩa Việt, ghép câu Anh</option>
            </select>
          </div>
          <div class="toolbar-group">
            <span class="muted" style="font-size:13px;">Đã ghép đúng: <strong>${solvedCount}/${puzzles.length}</strong></span>
          </div>
        </div>

        ${
          puzzle && q
            ? `
            <div class="puzzle-card">
              <div class="quiz-meta">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <span class="mod-badge" style="background:${q.moduleColor}">${esc(q.moduleShort)}</span>
                  <span class="quiz-qnum">Bài ghép ${t.puzzleIdx + 1} / ${t.puzzleDeck.length} (Câu #${q.number})</span>
                  ${progress.puzzlesSolved[puzzle.qid] ? `<span class="chip" style="color:var(--success);border-color:var(--success)">✓ Đã ghép đúng</span>` : ""}
                </div>
                <button class="btn-icon" data-speak-text="${esc(q.question)}" title="Nghe cả câu tiếng Anh">🔊</button>
              </div>

              ${
                t.puzzleDir === "en2vi"
                  ? `
                    <div class="muted" style="font-size:13px;">1️⃣ Bấm vào từng cụm tiếng Anh bên dưới nếu bạn chưa biết nghĩa (sẽ hiện gợi ý tiếng Việt):</div>
                    <div class="puzzle-chunks-row">
                      ${puzzle.chunks
                        .map(
                          (c, idx) => `
                          <button type="button" class="puzzle-chunk-btn" data-reveal-chunk="${idx}">
                            <span>${esc(c.en)}</span>
                            ${t.revealedChunks[idx] ? `<span class="puzzle-chunk-hint">↳ ${esc(c.vi)}</span>` : `<span class="muted" style="font-size:11px;">chạm xem nghĩa</span>`}
                          </button>
                        `
                        )
                        .join("")}
                    </div>
                  `
                  : `
                    <div class="muted" style="font-size:13px;margin-bottom:6px;">1️⃣ Nghĩa tiếng Việt cần ghép lại thành câu tiếng Anh:</div>
                    <div class="vi-hint-box" style="font-size:16px;font-weight:700;">🇻🇳 ${esc(puzzle.viTokens.join(" "))}</div>
                  `
              }

              <div class="muted" style="font-size:13px;margin-bottom:6px;">2️⃣ Bấm các mảnh ghép bên dưới để xếp thành câu hoàn chỉnh (bấm mảnh đã xếp để bỏ ra):</div>

              <div class="puzzle-dropzone ${t.puzzleStatus === "solved" ? "solved" : t.puzzleStatus === "wrong" ? "wrong" : ""}">
                ${
                  t.placedIndices.length === 0
                    ? `<span class="muted" style="font-size:13.5px;padding:6px;">Chạm vào các thẻ từ bên dưới để ghép vào đây...</span>`
                    : t.placedIndices
                        .map(
                          (tileIdx, pos) => `
                          <button type="button" class="tile-btn placed" data-placed-pos="${pos}">${esc(t.shuffledTiles[tileIdx].txt)}</button>
                        `
                        )
                        .join("")
                }
              </div>

              <div class="puzzle-tray">
                ${t.shuffledTiles
                  .map((tile, tileIdx) => {
                    const isUsed = t.placedIndices.includes(tileIdx);
                    return isUsed
                      ? ""
                      : `<button type="button" class="tile-btn" data-tray-idx="${tileIdx}">${esc(tile.txt)}</button>`;
                  })
                  .join("")}
              </div>

              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button type="button" class="btn-secondary btn-sm" id="btn-puzzle-clear">↩️ Xóa hết</button>
                <button type="button" class="btn-secondary btn-sm" id="btn-puzzle-show-ans">👁️ Xem đáp án ghép</button>
                <button type="button" class="btn-primary btn-sm" id="btn-puzzle-check" ${t.placedIndices.length !== targetTokens.length ? "disabled" : ""}>✓ Kiểm tra câu ghép</button>
              </div>

              ${
                t.puzzleStatus === "wrong"
                  ? `<div class="answer-note-2025" style="border-color:var(--danger);background:var(--danger-soft);">
                       Chưa đúng thứ tự! Thử bấm <strong>"chạm xem nghĩa"</strong> ở từng cụm phía trên hoặc đổi lại vị trí mảnh ghép nhé.
                     </div>`
                  : ""
              }

              ${
                t.puzzleStatus === "solved"
                  ? `<div class="cram-answer-card" style="margin-top:14px;flex-direction:column;align-items:flex-start;">
                       <div><strong>🎉 Chính xác!</strong> ${esc(t.puzzleDir === "en2vi" ? placedText : q.question)}</div>
                       <div style="font-size:13.5px;margin-top:4px;"><strong>✅ Đáp án trắc nghiệm của câu này:</strong> ${esc(q.answer)}. ${esc(q.options[q.answer])}</div>
                       ${q.vi ? `<div class="muted" style="font-size:13px;margin-top:2px;">💡 ${esc(q.vi)}</div>` : ""}
                     </div>`
                  : ""
              }

              <div class="quiz-footer">
                <button type="button" class="btn-secondary" id="btn-puzzle-prev" ${t.puzzleIdx === 0 ? "disabled" : ""}>← Câu trước</button>
                <button type="button" class="btn-primary" id="btn-puzzle-next" ${t.puzzleIdx >= t.puzzleDeck.length - 1 ? "disabled" : ""}>Câu tiếp →</button>
              </div>
            </div>
          `
            : `<div class="card">Không tìm thấy bài ghép câu.</div>`
        }
      `;
    }

    return `
      ${stepsHeader}
      ${bodyHtml}
    `;
  }

  // =========================
  // MASTER RENDER & EVENT WIRING
  // =========================
  function render() {
    const main = document.getElementById("main-content");
    if (state.view === "dashboard") main.innerHTML = renderDashboard();
    else if (state.view === "translate") main.innerHTML = renderTranslate();
    else if (state.view === "practice") main.innerHTML = renderPractice();
    else if (state.view === "exam") main.innerHTML = renderExam();
    else if (state.view === "vocab") main.innerHTML = renderVocab();
    else if (state.view === "bank") main.innerHTML = renderBank();
  }

  document.getElementById("main-content").addEventListener("click", (e) => {
    const inlineTerm = e.target.closest(".inline-term");
    if (inlineTerm) {
      e.stopPropagation();
      openTermModal(inlineTerm.dataset.termId);
      return;
    }

    const speakOptBtn = e.target.closest("[data-speak-opt]");
    if (speakOptBtn) {
      e.stopPropagation();
      speakText(speakOptBtn.dataset.speakOpt);
      return;
    }

    const speakBtn = e.target.closest("[data-speak-text]");
    if (speakBtn) {
      e.stopPropagation();
      speakText(speakBtn.dataset.speakText);
      return;
    }

    const actionEl = e.target.closest("[data-action]");
    if (actionEl) {
      const act = actionEl.dataset.action;
      if (act === "start-practice") {
        initPracticeDeck(actionEl.dataset.source);
        navigate("practice");
      } else if (act === "quick-exam") {
        const mid = Number(actionEl.dataset.mod);
        state.exam.selectedModules = [mid];
        state.exam.questionCount = 40;
        state.exam.timeMinutes = 25;
        state.view = "exam";
        document.querySelectorAll(".nav-item, .mb-nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === "exam"));
        document.getElementById("topbar-title").textContent = VIEW_TITLES.exam;
        startExamSession([mid], 40, 25, `Thi thử Module ${mid}: ${MODULE_MAP[mid].title}`);
      } else if (act === "open-vocab") {
        state.vocab.moduleFilter = actionEl.dataset.mod;
        rebuildVocabDeck(false);
        navigate("vocab");
      } else if (act === "go-exam") {
        state.exam.phase = "setup";
        navigate("exam");
      } else if (act === "go-translate") {
        navigate("translate");
      }
      return;
    }

    // Translate & Sentence Builder interactions
    const trSubBtn = e.target.closest("[data-translate-subtab]");
    if (trSubBtn) {
      state.translate.subtab = trSubBtn.dataset.translateSubtab;
      render();
      return;
    }
    const togglePhraseBtn = e.target.closest("[data-toggle-phrase]");
    if (togglePhraseBtn) {
      const pid = togglePhraseBtn.dataset.togglePhrase;
      if (progress.phrasesMastered[pid]) delete progress.phrasesMastered[pid];
      else progress.phrasesMastered[pid] = true;
      saveProgress();
      render();
      return;
    }
    if (e.target.closest("#btn-start-phrase-quiz")) {
      startPhraseQuiz();
      render();
      return;
    }
    if (e.target.closest("#btn-pq-exit")) {
      state.translate.phraseQuiz.active = false;
      render();
      return;
    }
    const pqOpt = e.target.closest("[data-pq-opt]");
    if (pqOpt) {
      const pq = state.translate.phraseQuiz;
      const cur = pq.items[pq.idx];
      if (cur && pq.chosenIdx === null) {
        const chosen = Number(pqOpt.dataset.pqOpt);
        pq.chosenIdx = chosen;
        if (cur.options[chosen]?.isCorrect) {
          pq.score += 1;
          progress.phrasesMastered[cur.phrase.id] = true;
          saveProgress();
        }
        render();
      }
      return;
    }
    if (e.target.closest("#btn-pq-next")) {
      state.translate.phraseQuiz.idx += 1;
      state.translate.phraseQuiz.chosenIdx = null;
      render();
      return;
    }
    const revChunkBtn = e.target.closest("[data-reveal-chunk]");
    if (revChunkBtn) {
      const cIdx = Number(revChunkBtn.dataset.revealChunk);
      state.translate.revealedChunks[cIdx] = !state.translate.revealedChunks[cIdx];
      const puzzle = state.translate.puzzleDeck[state.translate.puzzleIdx];
      if (puzzle && state.translate.revealedChunks[cIdx]) {
        speakText(puzzle.chunks[cIdx].en);
      }
      render();
      return;
    }
    const trayBtn = e.target.closest("[data-tray-idx]");
    if (trayBtn) {
      const tileIdx = Number(trayBtn.dataset.trayIdx);
      if (!state.translate.placedIndices.includes(tileIdx)) {
        state.translate.placedIndices.push(tileIdx);
        state.translate.puzzleStatus = "idle";
        render();
      }
      return;
    }
    const placedBtn = e.target.closest("[data-placed-pos]");
    if (placedBtn) {
      const pos = Number(placedBtn.dataset.placedPos);
      state.translate.placedIndices.splice(pos, 1);
      state.translate.puzzleStatus = "idle";
      render();
      return;
    }
    if (e.target.closest("#btn-puzzle-clear")) {
      state.translate.placedIndices = [];
      state.translate.puzzleStatus = "idle";
      render();
      return;
    }
    if (e.target.closest("#btn-puzzle-show-ans")) {
      const t = state.translate;
      const puzzle = t.puzzleDeck[t.puzzleIdx];
      if (puzzle) {
        const targetLen = t.puzzleDir === "en2vi" ? puzzle.viTokens.length : puzzle.chunks.length;
        const ordered = [];
        for (let targetIdx = 0; targetIdx < targetLen; targetIdx++) {
          const foundPos = t.shuffledTiles.findIndex((tile) => tile.idx === targetIdx);
          if (foundPos !== -1) ordered.push(foundPos);
        }
        t.placedIndices = ordered;
        t.puzzleStatus = "solved";
        progress.puzzlesSolved[puzzle.qid] = true;
        saveProgress();
        render();
      }
      return;
    }
    if (e.target.closest("#btn-puzzle-check")) {
      const t = state.translate;
      const puzzle = t.puzzleDeck[t.puzzleIdx];
      if (puzzle) {
        const targetTokens = t.puzzleDir === "en2vi" ? puzzle.viTokens : puzzle.chunks.map((c) => c.en);
        const built = t.placedIndices.map((tileIdx) => t.shuffledTiles[tileIdx].txt);
        const isRight = built.length === targetTokens.length && built.every((val, i) => val === targetTokens[i]);
        if (isRight) {
          t.puzzleStatus = "solved";
          progress.puzzlesSolved[puzzle.qid] = true;
          recordDailyActivity(1);
          saveProgress();
        } else {
          t.puzzleStatus = "wrong";
        }
        render();
      }
      return;
    }
    if (e.target.closest("#btn-puzzle-prev")) {
      if (state.translate.puzzleIdx > 0) {
        state.translate.puzzleIdx -= 1;
        loadCurrentPuzzle();
        render();
      }
      return;
    }
    if (e.target.closest("#btn-puzzle-next")) {
      if (state.translate.puzzleIdx < state.translate.puzzleDeck.length - 1) {
        state.translate.puzzleIdx += 1;
        loadCurrentPuzzle();
        render();
      }
      return;
    }

    // Practice interactions
    const pModeBtn = e.target.closest("[data-practice-mode]");
    if (pModeBtn) {
      state.practice.mode = pModeBtn.dataset.practiceMode;
      render();
      return;
    }
    if (e.target.closest("#btn-cram-reveal")) {
      const item = state.practice.deck[state.practice.index];
      if (item) {
        item.revealed = true;
        render();
      }
      return;
    }
    if (e.target.closest("#btn-cram-forgot")) {
      handleCramRate(false);
      return;
    }
    if (e.target.closest("#btn-cram-knew")) {
      handleCramRate(true);
      return;
    }
    const optBtn = e.target.closest("[data-opt-key]");
    if (optBtn) {
      handlePracticeAnswer(optBtn.dataset.optKey);
      return;
    }
    if (e.target.closest("#btn-practice-hint")) {
      state.practice.showHint = !state.practice.showHint;
      render();
      return;
    }
    if (e.target.closest("#btn-practice-speak")) {
      const item = state.practice.deck[state.practice.index];
      if (item) speakText(item.q.question);
      return;
    }
    if (e.target.closest("#btn-practice-star")) {
      const item = state.practice.deck[state.practice.index];
      if (item) {
        if (progress.bookmarks[item.q.id]) delete progress.bookmarks[item.q.id];
        else progress.bookmarks[item.q.id] = true;
        saveProgress();
        render();
      }
      return;
    }
    if (e.target.closest("#btn-practice-note") || e.target.closest("#btn-edit-note-inline")) {
      state.practice.editingNote = true;
      render();
      document.getElementById("practice-note-input")?.focus();
      return;
    }
    if (e.target.closest("#btn-save-note")) {
      const item = state.practice.deck[state.practice.index];
      const inp = document.getElementById("practice-note-input");
      if (item && inp) {
        const val = inp.value.trim();
        if (val) progress.notes[item.q.id] = val;
        else delete progress.notes[item.q.id];
        state.practice.editingNote = false;
        saveProgress();
        showToast("Đã lưu ghi chú.");
        render();
      }
      return;
    }
    if (e.target.closest("#btn-cancel-note")) {
      state.practice.editingNote = false;
      render();
      return;
    }
    if (e.target.closest("#btn-practice-prev")) {
      if (state.practice.index > 0) {
        state.practice.index -= 1;
        state.practice.showHint = state.practice.alwaysShowVi;
        state.practice.editingNote = false;
        render();
      }
      return;
    }
    if (e.target.closest("#btn-practice-next")) {
      if (state.practice.index < state.practice.deck.length - 1) {
        state.practice.index += 1;
        state.practice.showHint = state.practice.alwaysShowVi;
        state.practice.editingNote = false;
        render();
      }
      return;
    }
    if (e.target.closest("#btn-practice-restart")) {
      initPracticeDeck(state.practice.source);
      render();
      return;
    }
    if (e.target.closest("#btn-clear-mistake")) {
      const item = state.practice.deck[state.practice.index];
      if (item) {
        delete progress.mistakes[item.q.id];
        saveProgress();
        showToast("Đã bỏ khỏi danh sách hay sai.");
        render();
      }
      return;
    }
    const jumpBtn = e.target.closest("[data-jump-idx]");
    if (jumpBtn) {
      state.practice.index = Number(jumpBtn.dataset.jumpIdx);
      state.practice.showHint = state.practice.alwaysShowVi;
      state.practice.editingNote = false;
      render();
      return;
    }

    // Exam interactions
    if (e.target.closest("#btn-exam-select-all")) {
      state.exam.selectedModules = DATA.modules.map((m) => m.id);
      render();
      return;
    }
    if (e.target.closest("#btn-exam-clear-all")) {
      state.exam.selectedModules = [];
      render();
      return;
    }
    if (e.target.closest("#btn-start-exam")) {
      startExamSession(state.exam.selectedModules, state.exam.questionCount, state.exam.timeMinutes);
      return;
    }
    const examOpt = e.target.closest("[data-exam-opt]");
    if (examOpt) {
      const item = state.exam.deck[state.exam.index];
      if (item) {
        item.chosenKey = examOpt.dataset.examOpt;
        render();
      }
      return;
    }
    const examJump = e.target.closest("[data-exam-jump]");
    if (examJump) {
      state.exam.index = Number(examJump.dataset.examJump);
      render();
      return;
    }
    if (e.target.closest("#btn-exam-prev")) {
      if (state.exam.index > 0) {
        state.exam.index -= 1;
        render();
      }
      return;
    }
    if (e.target.closest("#btn-exam-next")) {
      if (state.exam.index < state.exam.deck.length - 1) {
        state.exam.index += 1;
        render();
      }
      return;
    }
    if (e.target.closest("#btn-exam-flag")) {
      const item = state.exam.deck[state.exam.index];
      if (item) {
        item.flagged = !item.flagged;
        render();
      }
      return;
    }
    if (e.target.closest("#btn-exam-speak")) {
      const item = state.exam.deck[state.exam.index];
      if (item) speakText(item.q.question);
      return;
    }
    if (e.target.closest("#btn-submit-exam")) {
      const unanswered = state.exam.deck.filter((d) => d.chosenKey === null).length;
      const msg = unanswered > 0 ? `Bạn còn ${unanswered} câu chưa chọn đáp án. Bạn có chắc muốn nộp bài?` : "Xác nhận nộp bài thi ngay?";
      if (confirm(msg)) finishExamSession(false);
      return;
    }
    if (e.target.closest("#btn-exam-new")) {
      state.exam.phase = "setup";
      render();
      return;
    }
    const resFilterBtn = e.target.closest("[data-res-filter]");
    if (resFilterBtn) {
      state.exam.resultFilter = resFilterBtn.dataset.resFilter;
      render();
      return;
    }

    // Vocab & Match Game interactions
    const subtabBtn = e.target.closest("[data-vocab-subtab]");
    if (subtabBtn) {
      const tab = subtabBtn.dataset.vocabSubtab;
      state.vocab.subtab = tab;
      if (tab === "match") startMatchGame();
      else stopMatchTimer();
      render();
      return;
    }
    if (e.target.closest("#btn-match-restart") || e.target.closest("#btn-match-restart-2")) {
      startMatchGame();
      render();
      return;
    }
    const mLeft = e.target.closest("[data-match-left]");
    if (mLeft) {
      state.vocab.match.selectedLeft = mLeft.dataset.matchLeft;
      if (state.vocab.match.selectedRight) tryResolveMatch();
      else render();
      return;
    }
    const mRight = e.target.closest("[data-match-right]");
    if (mRight) {
      state.vocab.match.selectedRight = mRight.dataset.matchRight;
      if (state.vocab.match.selectedLeft) tryResolveMatch();
      else render();
      return;
    }
    if (e.target.closest("#flashcard-el")) {
      state.vocab.flipped = !state.vocab.flipped;
      document.getElementById("flashcard-el")?.classList.toggle("flipped", state.vocab.flipped);
      return;
    }
    if (e.target.closest("#btn-fc-prev")) {
      if (state.vocab.index > 0) {
        state.vocab.index -= 1;
        state.vocab.flipped = false;
        render();
      }
      return;
    }
    if (e.target.closest("#btn-fc-next")) {
      if (state.vocab.index < state.vocab.deck.length - 1) {
        state.vocab.index += 1;
        state.vocab.flipped = false;
        render();
      }
      return;
    }
    if (e.target.closest("#btn-fc-master")) {
      const card = state.vocab.deck[state.vocab.index];
      if (card) {
        progress.vocabMastered[card.id] = true;
        saveProgress();
        if (state.vocab.index < state.vocab.deck.length - 1) state.vocab.index += 1;
        state.vocab.flipped = false;
        render();
      }
      return;
    }
    if (e.target.closest("#btn-fc-unmaster")) {
      const card = state.vocab.deck[state.vocab.index];
      if (card) {
        delete progress.vocabMastered[card.id];
        saveProgress();
        if (state.vocab.index < state.vocab.deck.length - 1) state.vocab.index += 1;
        state.vocab.flipped = false;
        render();
      }
      return;
    }
    if (e.target.closest("#btn-fc-shuffle")) {
      rebuildVocabDeck(true);
      render();
      return;
    }
    const toggleVocabBtn = e.target.closest("[data-toggle-vocab]");
    if (toggleVocabBtn) {
      const vid = toggleVocabBtn.dataset.toggleVocab;
      if (progress.vocabMastered[vid]) delete progress.vocabMastered[vid];
      else progress.vocabMastered[vid] = true;
      saveProgress();
      render();
      return;
    }

    // Bank interactions
    const bmBtn = e.target.closest("[data-toggle-bookmark]");
    if (bmBtn) {
      const qid = bmBtn.dataset.toggleBookmark;
      if (progress.bookmarks[qid]) delete progress.bookmarks[qid];
      else progress.bookmarks[qid] = true;
      saveProgress();
      render();
      return;
    }
    const bankNoteBtn = e.target.closest("[data-bank-note]");
    if (bankNoteBtn) {
      state.bank.editingNoteId = bankNoteBtn.dataset.bankNote;
      render();
      document.getElementById("bank-note-input")?.focus();
      return;
    }
    const bankSaveNoteBtn = e.target.closest("[data-bank-save-note]");
    if (bankSaveNoteBtn) {
      const qid = bankSaveNoteBtn.dataset.bankSaveNote;
      const inp = document.getElementById("bank-note-input");
      if (inp) {
        const val = inp.value.trim();
        if (val) progress.notes[qid] = val;
        else delete progress.notes[qid];
        state.bank.editingNoteId = null;
        saveProgress();
        showToast("Đã lưu ghi chú.");
        render();
      }
      return;
    }
    if (e.target.closest("#btn-bank-cancel-note")) {
      state.bank.editingNoteId = null;
      render();
      return;
    }
    if (e.target.closest("#btn-print-bank")) {
      window.print();
      return;
    }
  });

  // Delegated Change / Input Events
  document.getElementById("main-content").addEventListener("change", (e) => {
    const id = e.target.id;
    if (id === "daily-goal-select") {
      progress.dailyGoal = Number(e.target.value);
      saveProgress();
      render();
    } else if (id === "practice-source-select") {
      initPracticeDeck(e.target.value);
      render();
    } else if (id === "practice-jump-input") {
      const val = Math.max(1, Math.min(state.practice.deck.length, Number(e.target.value) || 1));
      state.practice.index = val - 1;
      state.practice.showHint = state.practice.alwaysShowVi;
      state.practice.editingNote = false;
      render();
    } else if (id === "chk-shuffle-q") {
      state.practice.shuffleQ = e.target.checked;
      initPracticeDeck(state.practice.source);
      render();
    } else if (id === "chk-shuffle-o") {
      state.practice.shuffleOpts = e.target.checked;
      initPracticeDeck(state.practice.source);
      render();
    } else if (id === "chk-always-vi") {
      state.practice.alwaysShowVi = e.target.checked;
      state.practice.showHint = e.target.checked;
      render();
    } else if (id === "chk-auto-next") {
      state.practice.autoNext = e.target.checked;
    } else if (e.target.classList.contains("exam-mod-chk")) {
      const vals = Array.from(document.querySelectorAll(".exam-mod-chk:checked")).map((c) => Number(c.value));
      state.exam.selectedModules = vals;
    } else if (id === "exam-count-select") {
      state.exam.questionCount = Number(e.target.value);
    } else if (id === "exam-time-select") {
      state.exam.timeMinutes = Number(e.target.value);
    } else if (id === "exam-shuffle-opts") {
      state.exam.shuffleOpts = e.target.checked;
    } else if (id === "vocab-module-filter") {
      state.vocab.moduleFilter = e.target.value;
      rebuildVocabDeck(false);
      if (state.vocab.subtab === "match") startMatchGame();
      render();
    } else if (id === "phrase-cat-filter") {
      state.translate.phraseCat = e.target.value;
      render();
    } else if (id === "puzzle-mod-filter") {
      state.translate.puzzleModule = e.target.value;
      initPuzzleDeck();
      render();
    } else if (id === "puzzle-dir-select") {
      state.translate.puzzleDir = e.target.value;
      loadCurrentPuzzle();
      render();
    } else if (id === "bank-mod-filter") {
      state.bank.moduleFilter = e.target.value;
      render();
    } else if (id === "bank-status-filter") {
      state.bank.statusFilter = e.target.value;
      render();
    } else if (id === "bank-show-ans") {
      state.bank.showAnswers = e.target.checked;
      render();
    } else if (id === "bank-show-vi") {
      state.bank.showVi = e.target.checked;
      render();
    }
  });

  document.getElementById("main-content").addEventListener("input", (e) => {
    if (e.target.id === "vocab-search-input") {
      const pos = e.target.selectionStart;
      state.vocab.search = e.target.value;
      rebuildVocabDeck(false);
      render();
      const inp = document.getElementById("vocab-search-input");
      if (inp) {
        inp.focus();
        inp.setSelectionRange(pos, pos);
      }
    } else if (e.target.id === "phrase-search-input") {
      const pos = e.target.selectionStart;
      state.translate.phraseSearch = e.target.value;
      render();
      const inp = document.getElementById("phrase-search-input");
      if (inp) {
        inp.focus();
        inp.setSelectionRange(pos, pos);
      }
    } else if (e.target.id === "bank-search-input") {
      const pos = e.target.selectionStart;
      state.bank.search = e.target.value;
      render();
      const inp = document.getElementById("bank-search-input");
      if (inp) {
        inp.focus();
        inp.setSelectionRange(pos, pos);
      }
    }
  });

  // Global Nav & Modals
  document.querySelectorAll(".nav-item, .mb-nav-item").forEach((btn) => {
    btn.addEventListener("click", () => navigate(btn.dataset.view));
  });

  document.getElementById("btn-mobile-menu").addEventListener("click", () => {
    document.getElementById("sidebar").classList.add("open");
    document.getElementById("drawer-backdrop").classList.remove("hidden");
  });
  document.getElementById("drawer-backdrop").addEventListener("click", closeMobileDrawer);

  document.getElementById("btn-theme-toggle").addEventListener("click", toggleTheme);
  document.getElementById("btn-theme-toggle-top").addEventListener("click", toggleTheme);

  const rateSelect = document.getElementById("speech-rate-select");
  rateSelect.value = String(progress.speechRate || 0.95);
  rateSelect.addEventListener("change", (e) => {
    progress.speechRate = Number(e.target.value);
    saveProgress();
  });

  // Term Modal
  const termModal = document.getElementById("term-modal");
  document.getElementById("btn-close-term").addEventListener("click", () => termModal.classList.add("hidden"));
  termModal.addEventListener("click", (e) => {
    if (e.target === termModal) termModal.classList.add("hidden");
  });
  document.getElementById("btn-term-speak").addEventListener("click", () => {
    if (state.currentTermModal) speakText(state.currentTermModal.term);
  });

  // Backup Modal
  const backupModal = document.getElementById("backup-modal");
  document.getElementById("btn-backup-modal").addEventListener("click", () => {
    document.getElementById("backup-feedback").textContent = "";
    backupModal.classList.remove("hidden");
  });
  document.getElementById("btn-close-backup").addEventListener("click", () => backupModal.classList.add("hidden"));
  backupModal.addEventListener("click", (e) => {
    if (e.target === backupModal) backupModal.classList.add("hidden");
  });

  document.getElementById("btn-export-json").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(progress, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `avcn-progress-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    document.getElementById("backup-feedback").textContent = "✓ Đã tải xuống file sao lưu.";
  });

  document.getElementById("input-import-json").addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const imported = JSON.parse(reader.result);
        progress = { ...defaultProgress(), ...imported };
        saveProgress();
        applyTheme();
        render();
        document.getElementById("backup-feedback").textContent = "✓ Đã khôi phục tiến độ thành công!";
      } catch {
        document.getElementById("backup-feedback").textContent = "✕ File JSON không hợp lệ.";
      }
    };
    reader.readAsText(file);
  });

  document.getElementById("btn-reset-progress").addEventListener("click", () => {
    if (confirm("Bạn có chắc muốn xóa toàn bộ tiến độ, lịch sử thi, ghi chú và câu đã đánh dấu?")) {
      const keepTheme = progress.theme;
      progress = defaultProgress();
      progress.theme = keepTheme;
      saveProgress();
      if (state.view === "practice") initPracticeDeck(state.practice.source);
      render();
      backupModal.classList.add("hidden");
      showToast("Đã đặt lại toàn bộ tiến độ.");
    }
  });

  // Keyboard Shortcuts
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      termModal.classList.add("hidden");
      backupModal.classList.add("hidden");
      document.getElementById("chat-dock")?.classList.remove("expanded");
      document.getElementById("btn-chat-toggle")?.setAttribute("aria-expanded", "false");
      return;
    }
    if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT" || e.target.tagName === "TEXTAREA") {
      return;
    }

    if (state.view === "practice" && state.practice.deck.length > 0) {
      const k = e.key.toUpperCase();
      if (state.practice.mode === "cram") {
        const item = state.practice.deck[state.practice.index];
        if (e.code === "Space") {
          e.preventDefault();
          if (item && !item.revealed) {
            item.revealed = true;
            render();
          }
          return;
        }
        if (item && item.revealed && (k === "1" || k === "2")) {
          handleCramRate(k === "2");
          return;
        }
      }
      const mapNum = { "1": "A", "2": "B", "3": "C", "4": "D" };
      const letter = mapNum[k] || (["A", "B", "C", "D"].includes(k) ? k : null);
      if (letter && state.practice.mode === "quiz") {
        const item = state.practice.deck[state.practice.index];
        if (item && !item.revealed && item.optEntries.some((o) => o.displayKey === letter)) {
          handlePracticeAnswer(letter);
        }
      } else if (e.key === "ArrowRight" || e.key === "Enter") {
        if (state.practice.index < state.practice.deck.length - 1) {
          state.practice.index += 1;
          state.practice.showHint = state.practice.alwaysShowVi;
          state.practice.editingNote = false;
          render();
        }
      } else if (e.key === "ArrowLeft") {
        if (state.practice.index > 0) {
          state.practice.index -= 1;
          state.practice.showHint = state.practice.alwaysShowVi;
          state.practice.editingNote = false;
          render();
        }
      } else if (k === "H") {
        state.practice.showHint = !state.practice.showHint;
        render();
      } else if (k === "P") {
        const item = state.practice.deck[state.practice.index];
        if (item) speakText(item.q.question);
      } else if (k === "S") {
        const item = state.practice.deck[state.practice.index];
        if (item) {
          if (progress.bookmarks[item.q.id]) delete progress.bookmarks[item.q.id];
          else progress.bookmarks[item.q.id] = true;
          saveProgress();
          render();
        }
      } else if (k === "N") {
        state.practice.editingNote = true;
        render();
        document.getElementById("practice-note-input")?.focus();
      }
    } else if (state.view === "vocab" && state.vocab.subtab === "flashcard" && state.vocab.deck.length > 0) {
      if (e.code === "Space") {
        e.preventDefault();
        state.vocab.flipped = !state.vocab.flipped;
        document.getElementById("flashcard-el")?.classList.toggle("flipped", state.vocab.flipped);
      } else if (e.key === "ArrowRight") {
        if (state.vocab.index < state.vocab.deck.length - 1) {
          state.vocab.index += 1;
          state.vocab.flipped = false;
          render();
        }
      } else if (e.key === "ArrowLeft") {
        if (state.vocab.index > 0) {
          state.vocab.index -= 1;
          state.vocab.flipped = false;
          render();
        }
      }
    }
  });

  // Touch Swipe Navigation for Mobile (Practice & Flashcards)
  let touchStartX = 0;
  let touchStartY = 0;
  const mainEl = document.getElementById("main-content");
  mainEl.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length !== 1) return;
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
    },
    { passive: true }
  );
  mainEl.addEventListener(
    "touchend",
    (e) => {
      if (e.changedTouches.length !== 1) return;
      const dx = e.changedTouches[0].clientX - touchStartX;
      const dy = e.changedTouches[0].clientY - touchStartY;
      if (Math.abs(dx) < 65 || Math.abs(dx) < Math.abs(dy) * 1.5) return;

      if (state.view === "practice" && e.target.closest(".quiz-card") && state.practice.deck.length > 0) {
        if (dx < 0 && state.practice.index < state.practice.deck.length - 1) {
          state.practice.index += 1;
          state.practice.showHint = state.practice.alwaysShowVi;
          state.practice.editingNote = false;
          render();
        } else if (dx > 0 && state.practice.index > 0) {
          state.practice.index -= 1;
          state.practice.showHint = state.practice.alwaysShowVi;
          state.practice.editingNote = false;
          render();
        }
      } else if (state.view === "vocab" && state.vocab.subtab === "flashcard" && e.target.closest(".flashcard-stage") && state.vocab.deck.length > 0) {
        if (dx < 0 && state.vocab.index < state.vocab.deck.length - 1) {
          state.vocab.index += 1;
          state.vocab.flipped = false;
          render();
        } else if (dx > 0 && state.vocab.index > 0) {
          state.vocab.index -= 1;
          state.vocab.flipped = false;
          render();
        }
      }
    },
    { passive: true }
  );

  // =========================
  // LIVE REAL-TIME ONLINE COUNTER & EXPANDABLE CORNER CHAT (MQTT over WSS)
  // =========================
  function initLivePresenceAndChat() {
    const pill = document.getElementById("online-pill");
    const countEl = document.getElementById("online-count-text");
    const chatDock = document.getElementById("chat-dock");
    const chatToggleBtn = document.getElementById("btn-chat-toggle");
    const chatDockCount = document.getElementById("chat-dock-count");
    const chatCloseBtn = document.getElementById("btn-close-chat");
    const chatStatusEl = document.getElementById("chat-modal-status");
    const chatNameInput = document.getElementById("chat-name-input");
    const chatMessagesEl = document.getElementById("chat-messages");
    const chatFloatStream = document.getElementById("chat-float-stream");
    const chatForm = document.getElementById("chat-form");
    const chatTextInput = document.getElementById("chat-text-input");
    const unreadDot = document.getElementById("chat-unread-dot");
    const dockUnreadDot = document.getElementById("dock-unread-dot");
    const dockOnlineDot = document.getElementById("dock-online-dot");
    if (!pill || !countEl || !chatDock) return;

    const TOPIC_PREFIX = "2400001728-code/avcn/presence/";
    const CHAT_TOPIC = "2400001728-code/avcn/chat/room1";
    const TTL_MS = 65000;
    const HEARTBEAT_MS = 20000;
    const BROKERS = [
      "wss://broker.emqx.io:8084/mqtt",
      "wss://broker.hivemq.com:8884/mqtt",
    ];

    let sessionId = "";
    try {
      sessionId = sessionStorage.getItem("avcn_presence_sid") || "";
      if (!sessionId) {
        sessionId = "u_" + Math.random().toString(36).slice(2, 10) + "_" + Date.now().toString(36);
        sessionStorage.setItem("avcn_presence_sid", sessionId);
      }
    } catch {
      sessionId = "u_" + Math.random().toString(36).slice(2, 10);
    }

    const defaultNick = "SV-" + sessionId.slice(2, 6).toUpperCase();
    if (chatNameInput) {
      chatNameInput.value = progress.chatName || defaultNick;
      chatNameInput.addEventListener("input", () => {
        progress.chatName = chatNameInput.value.trim();
        saveProgress();
      });
    }

    const myTopic = TOPIC_PREFIX + sessionId;
    const onlinePeers = new Map();
    const chatLog = [];
    const seenMsgIds = new Set();
    let mqttClient = null;
    let isConnected = false;

    try {
      const savedChat = JSON.parse(sessionStorage.getItem("avcn_chat_log") || "[]");
      if (Array.isArray(savedChat)) {
        savedChat.forEach((m) => {
          if (m && m.id && !seenMsgIds.has(m.id)) {
            seenMsgIds.add(m.id);
            chatLog.push(m);
          }
        });
      }
    } catch {
      // Ignore parse errors
    }

    function isChatExpanded() {
      return chatDock.classList.contains("expanded");
    }

    function setChatExpanded(open) {
      chatDock.classList.toggle("expanded", open);
      chatToggleBtn?.setAttribute("aria-expanded", open ? "true" : "false");
      if (open) {
        unreadDot?.classList.add("hidden");
        dockUnreadDot?.classList.add("hidden");
        renderChatMessages();
        setTimeout(() => chatTextInput?.focus(), 120);
      }
    }

    function spawnFloatBubble(msg) {
      if (!chatFloatStream || isChatExpanded()) return;
      const bubble = document.createElement("div");
      bubble.className = "chat-float-bubble";
      bubble.innerHTML = `<strong>${esc(msg.name || "SV")}:</strong> ${esc(msg.text)}`;
      chatFloatStream.appendChild(bubble);
      while (chatFloatStream.children.length > 4) {
        chatFloatStream.removeChild(chatFloatStream.firstChild);
      }
      setTimeout(() => {
        bubble.remove();
      }, 4850);
    }

    function renderChatMessages() {
      if (!chatMessagesEl) return;
      if (!chatLog.length) {
        chatMessagesEl.innerHTML =
          '<div class="muted" style="text-align:center;font-size:12.5px;padding:16px 8px;">Chưa có tin nhắn. Nhắn thử "Hi" nhé!</div>';
        return;
      }
      chatMessagesEl.innerHTML = chatLog
        .map((m) => {
          const isMine = m.sid === sessionId;
          const timeStr = new Date(m.ts || Date.now()).toLocaleTimeString("vi-VN", {
            hour: "2-digit",
            minute: "2-digit",
          });
          return `
            <div class="chat-bubble ${isMine ? "mine" : ""}">
              <div class="chat-meta">
                <strong>${esc(m.name || "Sinh viên")}</strong>
                <span>${esc(timeStr)}</span>
              </div>
              <div>${esc(m.text)}</div>
            </div>
          `;
        })
        .join("");
      chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
    }

    function setPillState(mode, text) {
      pill.classList.remove("is-connecting", "is-offline");
      if (mode === "connecting") pill.classList.add("is-connecting");
      else if (mode === "offline") pill.classList.add("is-offline");
      countEl.textContent = text;
      if (chatDockCount) {
        chatDockCount.textContent = mode === "online" ? `(${text.replace(" online", "")})` : mode === "connecting" ? "(...)" : "(Off)";
      }
      if (dockOnlineDot) {
        dockOnlineDot.style.color = mode === "online" ? "var(--success)" : mode === "connecting" ? "var(--warning)" : "var(--text-muted)";
      }
      if (chatStatusEl) {
        chatStatusEl.textContent = mode === "online" ? text : mode === "connecting" ? "Đang kết nối..." : "Offline";
      }
    }

    function pruneAndRenderCount() {
      if (!isConnected) return;
      const now = Date.now();
      for (const [sid, ts] of onlinePeers.entries()) {
        if (now - ts > TTL_MS) onlinePeers.delete(sid);
      }
      onlinePeers.set(sessionId, now);
      const count = Math.max(1, onlinePeers.size);
      setPillState("online", `${count} online`);
    }

    pill.addEventListener("click", (e) => {
      e.stopPropagation();
      setChatExpanded(!isChatExpanded());
    });
    chatToggleBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      setChatExpanded(true);
    });
    chatCloseBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      setChatExpanded(false);
    });

    // Click outside chat dock automatically collapses it back ("thọt lại")
    document.addEventListener("click", (e) => {
      if (!isChatExpanded()) return;
      if (chatDock.contains(e.target) || pill.contains(e.target)) return;
      setChatExpanded(false);
    });

    if (chatForm) {
      chatForm.addEventListener("submit", (e) => {
        e.preventDefault();
        const text = chatTextInput?.value.trim();
        if (!text) return;
        if (!mqttClient || !mqttClient.connected) {
          showToast("⚪ Chưa kết nối được phòng chat (kiểm tra mạng hoặc thử lại).");
          return;
        }
        const nick = (chatNameInput?.value.trim() || progress.chatName || defaultNick).slice(0, 24);
        const msgObj = {
          id: sessionId + "_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 5),
          sid: sessionId,
          name: nick,
          text,
          ts: Date.now(),
        };
        mqttClient.publish(CHAT_TOPIC, JSON.stringify(msgObj), { qos: 0, retain: false });
        if (chatTextInput) chatTextInput.value = "";
      });
    }

    function loadScript(src) {
      return new Promise((resolve, reject) => {
        if (window.mqtt) return resolve();
        const s = document.createElement("script");
        s.src = src;
        s.async = true;
        s.onload = () => (window.mqtt ? resolve() : reject(new Error("mqtt missing")));
        s.onerror = reject;
        document.head.appendChild(s);
      });
    }

    let heartbeatTimer = null;
    function connectToBroker(idx) {
      if (idx >= BROKERS.length) {
        setPillState("offline", "Offline");
        return;
      }
      const url = BROKERS[idx];
      let settled = false;

      try {
        mqttClient = window.mqtt.connect(url, {
          clientId: "avcn_" + sessionId,
          clean: true,
          connectTimeout: 6000,
          reconnectPeriod: 10000,
          keepalive: 30,
          will: {
            topic: myTopic,
            payload: "",
            qos: 0,
            retain: true,
          },
        });
      } catch {
        connectToBroker(idx + 1);
        return;
      }

      const fallbackTimer = setTimeout(() => {
        if (!settled && !isConnected) {
          settled = true;
          try { mqttClient.end(true); } catch {}
          connectToBroker(idx + 1);
        }
      }, 6500);

      const sendHeartbeat = () => {
        if (!mqttClient || !mqttClient.connected) return;
        mqttClient.publish(myTopic, JSON.stringify({ ts: Date.now() }), { qos: 0, retain: true });
      };

      mqttClient.on("connect", () => {
        settled = true;
        clearTimeout(fallbackTimer);
        isConnected = true;
        mqttClient.subscribe([TOPIC_PREFIX + "+", CHAT_TOPIC], { qos: 0 }, () => {
          sendHeartbeat();
          pruneAndRenderCount();
        });
      });

      mqttClient.on("message", (topic, payload) => {
        const raw = payload ? payload.toString().trim() : "";
        if (topic === CHAT_TOPIC) {
          if (!raw) return;
          try {
            const msg = JSON.parse(raw);
            if (!msg || !msg.id || !msg.text || seenMsgIds.has(msg.id)) return;
            seenMsgIds.add(msg.id);
            chatLog.push(msg);
            if (chatLog.length > 60) chatLog.shift();
            try { sessionStorage.setItem("avcn_chat_log", JSON.stringify(chatLog)); } catch {}
            renderChatMessages();
            if (!isChatExpanded()) {
              spawnFloatBubble(msg);
              if (msg.sid !== sessionId) {
                unreadDot?.classList.remove("hidden");
                dockUnreadDot?.classList.remove("hidden");
              }
            }
          } catch {
            // Ignore malformed chat payload
          }
          return;
        }

        if (!topic.startsWith(TOPIC_PREFIX)) return;
        const sid = topic.slice(TOPIC_PREFIX.length);
        if (!raw) {
          onlinePeers.delete(sid);
          pruneAndRenderCount();
          return;
        }
        try {
          const data = JSON.parse(raw);
          const ts = Number(data.ts);
          const now = Date.now();
          if (Number.isFinite(ts) && now - ts <= TTL_MS && ts - now <= 120000) {
            onlinePeers.set(sid, Math.min(ts, now));
          } else {
            onlinePeers.delete(sid);
          }
        } catch {
          onlinePeers.delete(sid);
        }
        pruneAndRenderCount();
      });

      mqttClient.on("offline", () => {
        isConnected = false;
        setPillState("offline", "Offline");
      });

      mqttClient.on("error", () => {
        if (!settled && !isConnected) {
          settled = true;
          clearTimeout(fallbackTimer);
          try { mqttClient.end(true); } catch {}
          connectToBroker(idx + 1);
        } else if (!isConnected) {
          setPillState("offline", "Offline");
        }
      });

      clearInterval(heartbeatTimer);
      heartbeatTimer = setInterval(() => {
        sendHeartbeat();
        pruneAndRenderCount();
      }, HEARTBEAT_MS);

      if (!initLivePresenceAndChat._boundEvents) {
        initLivePresenceAndChat._boundEvents = true;
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible" && mqttClient?.connected) {
            mqttClient.publish(myTopic, JSON.stringify({ ts: Date.now() }), { qos: 0, retain: true });
          }
        });
        const leaveCleanup = () => {
          if (mqttClient && mqttClient.connected) {
            try {
              mqttClient.publish(myTopic, "", { qos: 0, retain: true });
              mqttClient.end(true);
            } catch {}
          }
        };
        window.addEventListener("pagehide", leaveCleanup);
        window.addEventListener("beforeunload", leaveCleanup);
      }
    }

    renderChatMessages();

    if (navigator.onLine === false) {
      setPillState("offline", "Offline");
      return;
    }

    loadScript("https://cdn.jsdelivr.net/npm/mqtt/dist/mqtt.min.js")
      .catch(() => loadScript("https://unpkg.com/mqtt/dist/mqtt.min.js"))
      .then(() => connectToBroker(0))
      .catch(() => setPillState("offline", "Offline"));
  }

  // Boot
  applyTheme();
  updateSidebarStats();
  initPracticeDeck("m1");
  rebuildVocabDeck(false);
  render();
  initLivePresenceAndChat();
})();
