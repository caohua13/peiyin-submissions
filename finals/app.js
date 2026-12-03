/* 决赛作品提交 · 前端逻辑 */
(function () {
  'use strict';

  const REPO_OWNER = 'caohua13';
  const REPO_NAME = 'peiyin-submissions';
  const INBOX_REPO = 'peiyin-inbox';
  const DATA_PATH = 'data/final-submissions.json';
  const DEADLINE = new Date('2026-12-07T12:00:00+08:00');
  const MAX_BYTES = 800 * 1024 * 1024;
  const CHUNK_BYTES = 32 * 1024 * 1024;
  const DRAFT_KEY = 'finals.draft.v1.';

  const $ = s => document.querySelector(s);
  const $$ = s => Array.prototype.slice.call(document.querySelectorAll(s));

  let token = '';
  let teamsDoc = null;
  let team = null;
  let authorized = false;
  let readonly = false;
  let selectedFile = null;
  let probe = null;
  let submissionSha = null;
  let allSubs = { items: {} };
  let releaseId = null;
  let members = [];
  let noRosterSeed = false;

  /* ---------- 通用 ---------- */
  const XOR_KEY = 'shengyinghoutu-caiqixincheng-2026';
  function decipherToken(cipher) {
    if (!cipher) return '';
    try {
      const bytes = [];
      for (let i = 0; i < cipher.length; i += 2) bytes.push(parseInt(cipher.substr(i, 2), 16));
      const key = new TextEncoder().encode(XOR_KEY);
      const out = new Uint8Array(bytes.length);
      for (let i = 0; i < bytes.length; i++) out[i] = bytes[i] ^ key[i % key.length];
      return new TextDecoder().decode(out);
    } catch (e) { return ''; }
  }
  function b64encode(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }
  function b64decode(b64) {
    const bin = atob(String(b64).replace(/\s/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }
  async function api(method, path, body, opts) {
    opts = opts || {};
    const repo = opts.repo || REPO_NAME;
    const host = opts.host || 'api.github.com';
    const res = await fetch('https://' + host + '/repos/' + REPO_OWNER + '/' + repo + path, {
      method: method,
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'finals-submit',
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (e) { json = { raw: text }; }
    if (!res.ok) throw Object.assign(new Error(method + ' ' + path + ' → ' + res.status + ' ' + text.slice(0, 160)), { status: res.status, body: json });
    return json;
  }
  function toast(msg, type) {
    const t = document.createElement('div');
    t.className = 'toast ' + (type || '');
    t.textContent = msg;
    $('#toast-host').appendChild(t);
    setTimeout(() => t.remove(), 3800);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }
  function fmtDur(sec) {
    const m = Math.floor(sec / 60), s = Math.round(sec % 60);
    return m + ':' + String(s).padStart(2, '0');
  }
  function fmtSize(mb) {
    return mb >= 1024 ? (mb / 1024).toFixed(2) + ' GB' : mb.toFixed(1) + ' MB';
  }
  function fail(msg) {
    $('#loading').style.display = 'none';
    $('#fatal').style.display = 'block';
    $('#fatal-msg').textContent = msg;
  }

  /* ---------- 倒计时 ---------- */
  function tick() {
    const el = $('#cd-time');
    if (!el) return;
    const now = Date.now();
    const left = DEADLINE.getTime() - now;
    if (left <= 0) {
      el.textContent = '已截止';
      el.classList.remove('urgent');
      return;
    }
    const d = Math.floor(left / 86400000);
    const h = Math.floor(left % 86400000 / 3600000);
    const m = Math.floor(left % 3600000 / 60000);
    const s = Math.floor(left % 60000 / 1000);
    el.textContent = (d > 0 ? d + ' 天 ' : '') + h + ' 时 ' + m + ' 分 ' + s + ' 秒';
    if (left < 12 * 3600000) el.classList.add('urgent');
  }

  /* ---------- 初始化 ---------- */
  async function init() {
    try {
      const cfg = window.APP_CONFIG;
      if (!cfg || !cfg.github || !cfg.github.tokenCipher) throw new Error('缺少配置 data/config.js');
      token = decipherToken(cfg.github.tokenCipher);
      if (!token) throw new Error('配置中的 token 无效');
    } catch (e) { fail(e.message); return; }

    try {
      const res = await fetch('data/teams.json?v=' + Date.now());
      if (!res.ok) throw new Error('无法读取队伍数据（HTTP ' + res.status + '）');
      teamsDoc = await res.json();
    } catch (e) { fail('载入队伍数据失败：' + e.message); return; }

    // 记住上次解锁的队伍（同一会话内免重输）
    let remembered = '';
    try { remembered = sessionStorage.getItem('finals.unlocked.code') || ''; } catch (e) { }
    if (remembered) {
      const t = (teamsDoc.teams || []).find(x => x.finalCode === remembered);
      if (t) { team = t; authorized = true; await enter(); return; }
    }

    // 预读提交记录，供选队列表标注「已提交」
    try { await loadSubmission(); } catch (e) { }

    // 兼容旧链接 ?t=F05（预选该队伍）
    const params = new URLSearchParams(location.search);
    const pre = (params.get('t') || '').toUpperCase();
    $('#loading').style.display = 'none';
    showGate(pre);
  }

  /* ---------- 选择队伍 ---------- */

  function showGate(preselect) {
    const sel = $('#gate-team-select');
    const list = (teamsDoc.teams || []).slice().sort((a, b) => a.finalCode.localeCompare(b.finalCode));
    sel.innerHTML = '<option value="">— 请选择队伍 —</option>';
    list.forEach(t => {
      const leader = (t.members || []).find(m => m.leader);
      const submitted = !!(allSubs && allSubs.items && allSubs.items[t.finalCode]);
      const o = document.createElement('option');
      o.value = t.finalCode;
      o.textContent = t.finalCode + ' · ' + t.team +
        (t.test ? ' · 演练测试，不计分' : (leader ? ' · 队长 ' + leader.name : '')) +
        (submitted ? '（已提交）' : '');
      sel.appendChild(o);
    });
    if (preselect && list.some(t => t.finalCode === preselect)) sel.value = preselect;

    $('#gate').style.display = 'block';
    $('#gate-btn').addEventListener('click', enterSelected);
    sel.addEventListener('change', () => { $('#gate-msg').innerHTML = ''; });
    $('#gate-btn').focus();
  }

  async function enterSelected() {
    const msg = $('#gate-msg');
    const sel = $('#gate-team-select');
    const code = sel.value;

    if (!code) { msg.innerHTML = '<span style="color:#b91c1c">请先选择你的队伍</span>'; return; }
    const picked = (teamsDoc.teams || []).find(x => x.finalCode === code);
    if (!picked) { msg.innerHTML = '<span style="color:#b91c1c">队伍数据异常，请刷新页面重试</span>'; return; }

    team = picked;
    authorized = true;
    try { sessionStorage.setItem('finals.unlocked.code', team.finalCode); } catch (e) { }
    msg.innerHTML = '<span style="color:#15803d">正在进入…</span>';
    await enter();
  }

  async function enter() {
    readonly = Date.now() > DEADLINE.getTime();
    await loadSubmission();

    $('#gate').style.display = 'none';
    $('#loading').style.display = 'none';
    $('#main').style.display = 'block';

    /* 已提交过的队伍：表单不预填任何信息，只展示封面预览，
       避免他人选到本队时直接看到作品内容 */
    const alreadySubmitted = !!allSubs.items[team.finalCode];
    noRosterSeed = alreadySubmitted;
    if (alreadySubmitted) {
      clearDraft();
      members = [];
    }

    renderTeam();
    renderMembers();
    if (!alreadySubmitted) restoreDraft();
    bind();
    tick();
    if (!window._cdTimer) window._cdTimer = setInterval(tick, 1000);
    if (readonly) applyReadonly();
    updateState();
  }

  async function loadSubmission() {
    try {
      const r = await api('GET', '/contents/' + DATA_PATH + '?ref=main');
      submissionSha = r.sha;
      allSubs = JSON.parse(b64decode(r.content));
    } catch (e) {
      if (e.status === 404) { allSubs = { updatedAt: null, items: {} }; submissionSha = null; }
      else console.warn('提交记录读取失败', e);
    }
  }

  /* ---------- 渲染队伍 ---------- */
  function renderTeam() {
    $('#team-code').textContent = team.finalCode;
    $('#team-name').textContent = team.team;
    $('#team-tags').innerHTML = team.test
      ? '<span class="tag track">演练测试</span>' +
        '<span class="tag" style="background:#eff6ff;color:#1d4ed8;border-color:#bfdbfe">数据不计入评分</span>'
      : '<span class="tag track">' + esc(team.trackName) + '</span>' +
        '<span class="tag">初赛 ' + esc(team.prelimId) + ' · 第 ' + team.prelimRank + ' 名</span>' +
        '<span class="tag">初赛得分 ' + team.prelimScore.toFixed(2) + '</span>';

    const existing = allSubs.items[team.finalCode];
    if (existing) {
      $('#team-state').innerHTML = '<span class="tag" style="background:#f0fdf4;color:#15803d;border-color:#bbf7d0">已提交</span>';
      const box = $('#existing-box');
      box.style.display = 'block';
      $('#existing-info').innerHTML =
        '<div class="info-row"><span>提交时间</span><b>' + new Date(existing.submittedAt).toLocaleString('zh-CN') + '</b></div>' +
        '<div class="info-row"><span>提交次数</span><b>' + (existing.submitCount || 1) + ' 次</b></div>';

      renderExistingPreview(existing);
    } else {
      $('#team-state').innerHTML = '<span class="tag" style="background:#fef3c7;color:#b45309;border-color:#fde68a">未提交</span>';
    }

    if (readonly) {
      $('#closed-box').style.display = 'block';
    }
  }

  /* ---------- 已提交作品的封面预览 / 删除 ---------- */
  const MEDIA_REPOS = ['peiyin-g-media', 'peiyin-g-media-2', 'peiyin-g-media-3', 'peiyin-g-media-4'];
  function mediaRepoFor(code) {
    const n = parseInt(String(code).replace(/\D/g, ''), 10) || 1;
    return MEDIA_REPOS[Math.floor((n - 1) / 5) % MEDIA_REPOS.length];
  }

  function renderExistingPreview(existing) {
    const pv = $('#existing-preview');
    const url = existing.video && existing.video.playbackUrl;
    if (!url) { pv.style.display = 'none'; return; }

    pv.style.display = 'flex';
    const v = $('#existing-video');
    // #t=0.5 让浏览器停在第一帧作为封面
    v.src = url + '#t=0.5';
    v.controls = false;
    v.muted = true;

    const play = () => {
      if (v.controls) { v.play().catch(() => { }); return; }
      v.controls = true;
      v.muted = false;
      v.play().catch(() => { });
    };
    v.onclick = play;
    $('#existing-play').onclick = play;
    $('#delete-submission').onclick = () => deleteSubmission();
  }

  async function deleteSubmission() {
    const rec = allSubs.items[team.finalCode];
    if (!rec) return;
    const btn = $('#delete-submission');
    if (!window.confirm('确定删除「' + team.team + '」已提交的视频吗？\n\n删除后可以重新提交，已上传的视频文件和归档会一并清理。')) return;

    btn.disabled = true;
    const oldLabel = btn.textContent;
    btn.textContent = '正在删除…';
    try {
      // 1) 删除提交记录
      delete allSubs.items[team.finalCode];
      allSubs.updatedAt = new Date().toISOString();
      const r = await api('PUT', '/contents/' + DATA_PATH, {
        message: 'delete: ' + team.finalCode + ' 删除已提交视频',
        content: b64encode(JSON.stringify(allSubs, null, 1)),
        sha: submissionSha,
        branch: 'main'
      });
      submissionSha = r && r.content ? r.content.sha : submissionSha;

      // 2) 删除媒体仓库里的播放文件
      const mediaRepo = mediaRepoFor(team.finalCode);
      try {
        const f = await api('GET', '/contents/assets/video/finals/' + team.finalCode + '.mp4?ref=gh-pages', null, { repo: mediaRepo });
        if (f && f.sha) {
          await api('DELETE', '/contents/assets/video/finals/' + team.finalCode + '.mp4',
            { message: 'delete: 移除 ' + team.finalCode + ' 播放文件', sha: f.sha, branch: 'gh-pages' },
            { repo: mediaRepo });
        }
      } catch (e) { console.warn('媒体文件删除失败（可忽略）', e); }

      // 3) 删除原始文件归档，避免重新提交时重名冲突
      try {
        const rel = await api('GET', '/releases/tags/raw-' + team.finalCode, null, { repo: INBOX_REPO });
        if (rel && rel.id) {
          for (const a of rel.assets || []) {
            await api('DELETE', '/releases/assets/' + a.id, null, { repo: INBOX_REPO });
          }
          await api('DELETE', '/releases/' + rel.id, null, { repo: INBOX_REPO });
        }
      } catch (e) { console.warn('归档删除失败（可忽略）', e); }

      toast('已删除，可以重新提交', 'ok');
      setTimeout(() => location.reload(), 900);
    } catch (e) {
      console.error(e);
      btn.disabled = false;
      btn.textContent = oldLabel;
      toast('删除失败：' + e.message, 'err');
    }
  }

  /* ---------- 成员表 ---------- */
  function renderMembers() {
    if (!members.length && !noRosterSeed) {
      members = (team.members || []).map(m => ({
        name: m.name || '', sid: m.sid || '', college: m.college || '',
        leader: !!m.leader, role: m.role || ''
      }));
    }
    const table = $('#member-table');
    table.querySelectorAll('.member-row:not(.member-row-head)').forEach(r => r.remove());
    members.forEach((m, i) => table.appendChild(memberRow(m, i)));
    $('#member-count').textContent = members.length + ' / 6 人';
  }

  function memberRow(m, i) {
    const row = document.createElement('div');
    row.className = 'member-row';
    row.dataset.i = String(i);
    row.innerHTML =
      '<div class="cell-name">' +
        '<button type="button" class="leader-toggle' + (m.leader ? ' on' : '') + '" title="点击设为本队队长">' +
          (m.leader ? '队长' : '设队长') +
        '</button>' +
        '<input class="m-name" placeholder="姓名" value="' + esc(m.name) + '">' +
      '</div>' +
      '<input class="m-sid" placeholder="12 位学号" maxlength="12" inputmode="numeric" value="' + esc(m.sid) + '">' +
      '<input class="m-college" placeholder="学院" value="' + esc(m.college) + '">' +
      '<input class="m-role" placeholder="如：配音·沈图南 / 剪辑" value="' + esc(m.role) + '">' +
      '<button type="button" class="row-del" title="删除这名成员">×</button>';

    row.querySelector('.leader-toggle').addEventListener('click', () => {
      if (readonly) return;
      members.forEach(x => { x.leader = false; });
      members[i].leader = true;
      renderMembers();
      saveDraft();
    });
    row.querySelector('.row-del').addEventListener('click', () => {
      if (readonly) return;
      if (members.length <= 3) { toast('至少保留 3 名成员', 'warn'); return; }
      members.splice(i, 1);
      if (!members.some(x => x.leader) && members.length) members[0].leader = true;
      renderMembers();
      saveDraft();
      updateState();
    });
    ['m-name', 'm-sid', 'm-college', 'm-role'].forEach(cls => {
      const el = row.querySelector('.' + cls);
      el.addEventListener('input', () => {
        const key = { 'm-name': 'name', 'm-sid': 'sid', 'm-college': 'college', 'm-role': 'role' }[cls];
        members[i][key] = el.value;
        if (cls === 'm-sid') el.value = el.value.replace(/\D/g, '').slice(0, 12);
        saveDraft();
        updateState();
      });
    });
    return row;
  }

  /* ---------- 草稿 ---------- */
  function collect() {
    const g = n => (document.querySelector('[name="' + n + '"]:checked') || {}).value || '';
    return {
      members: members.map(m => ({ name: m.name, sid: m.sid, college: m.college, leader: m.leader, role: m.role })),
      leaderPhone: ($('#leaderPhone') || {}).value || '',
      leaderQQ: ($('#leaderQQ') || {}).value || '',
      workName: ($('#workName') || {}).value || '',
      dubForm: g('dubForm'),
      intro: ($('#intro') || {}).value || '',
      createIdea: ($('#createIdea') || {}).value || '',
      videoSource: g('videoSource'),
      videoSourceOther: ($('#videoSourceOther') || {}).value || '',
      videoSourceName: ($('#videoSourceName') || {}).value || '',
      audioRecording: g('audioRecording'),
      music: g('music'),
      musicSource: ($('#musicSource') || {}).value || '',
      commitment: ($('#commitment') || {}).checked || false
    };
  }

  function saveDraft() {
    try { localStorage.setItem(DRAFT_KEY + team.finalCode, JSON.stringify(collect())); } catch (e) { }
  }

  function clearDraft() {
    try { localStorage.removeItem(DRAFT_KEY + team.finalCode); } catch (e) { }
  }

  function restoreDraft() {
    let d = null;
    try { d = JSON.parse(localStorage.getItem(DRAFT_KEY + team.finalCode) || 'null'); } catch (e) { }
    if (!d) return;
    if (Array.isArray(d.members) && d.members.length) { members = d.members; renderMembers(); }
    ['leaderPhone', 'leaderQQ', 'workName', 'intro', 'createIdea', 'videoSourceOther', 'videoSourceName', 'musicSource'].forEach(k => {
      const el = document.getElementById(k);
      if (el && d[k]) el.value = d[k];
    });
    ['dubForm', 'videoSource', 'audioRecording', 'music'].forEach(n => {
      if (!d[n]) return;
      const el = document.querySelector('[name="' + n + '"][value="' + d[n] + '"]');
      if (el) el.checked = true;
    });
    $('#commitment').checked = !!d.commitment;
    const iv = document.getElementById('intro');
    if (iv) $('#intro-count').textContent = iv.value.length + ' / 150';
    const cv = document.getElementById('createIdea');
    if (cv) $('#idea-count').textContent = cv.value.length + ' / 300';
    toggleConditional();
  }

  /* ---------- 条件字段 ---------- */
  function toggleConditional() {
    const d = collect();
    $('#otherSourceWrap').style.display = (/^mix$/.test(d.videoSource)) ? 'block' : 'none';
    $('#sourceNameWrap').style.display = ['film', 'network', 'ai'].includes(d.videoSource) ? 'block' : 'none';
    $('#musicSourceWrap').style.display = (d.music && d.music !== 'none') ? 'block' : 'none';
  }

  /* ---------- 文件 ---------- */
  function handleFile(file) {
    if (readonly) return;
    selectedFile = file;
    probe = null;
    $('#file-info').style.display = 'block';
    $('#file-name').textContent = file.name;
    $('#file-size').textContent = fmtSize(file.size / 1048576);
    $('#probe-result').innerHTML = '<span class="muted">正在读取视频信息…</span>';

    const v = document.createElement('video');
    v.preload = 'metadata';
    v.onloadedmetadata = () => {
      const duration = v.duration, w = v.videoWidth, h = v.videoHeight;
      const sizeMB = file.size / 1048576;
      const checks = [];
      const isVideo = /\.(mp4|mov|mkv)$/i.test(file.name) || /^video\//.test(file.type);
      checks.push({ s: isVideo ? 'ok' : 'fail', k: '格式', v: (file.name.split('.').pop() || '').toUpperCase(), note: isVideo ? '' : '请使用 MP4 / MOV / MKV' });
      checks.push({ s: sizeMB <= 800 ? 'ok' : 'fail', k: '文件大小', v: fmtSize(sizeMB), note: sizeMB > 800 ? '超过 800MB 上限' : '' });
      const durOk = duration >= 180 && duration <= 480;
      checks.push({ s: durOk ? 'ok' : 'warn', k: '时长', v: fmtDur(duration), note: durOk ? '' : (duration < 180 ? '不足 3 分钟，按规则扣 5 分' : '超过 8 分钟，按规则扣 5 分') });
      checks.push({ s: h >= 720 ? 'ok' : 'warn', k: '分辨率', v: w + '×' + h, note: h >= 720 ? '' : '低于 720p，画质可能受影响' });
      const blocked = checks.some(c => c.s === 'fail');
      probe = { duration, width: w, height: h, sizeMB, passed: !blocked, checks };
      $('#probe-result').innerHTML = '<table class="check-table">' + checks.map(c =>
        '<tr class="' + c.s + '"><td>' + (c.s === 'ok' ? '✓' : c.s === 'warn' ? '!' : '✗') + '</td><td>' + c.k + '</td><td>' + esc(c.v) + '</td><td>' + esc(c.note || '') + '</td></tr>'
      ).join('') + '</table>' +
        (blocked ? '' : '<p class="hint" style="color:#6b7280;margin-top:7px">系统将生成 90MB 高清播放版供评委观看，原始文件完整保存。</p>');
      updateState();
      URL.revokeObjectURL(v.src);
    };
    v.onerror = () => {
      probe = { passed: false, checks: [{ s: 'fail', k: '格式', v: '无法解析' }] };
      $('#probe-result').innerHTML = '<span style="color:#b91c1c">无法读取视频信息，请确认是标准 MP4 文件</span>';
      updateState();
    };
    v.src = URL.createObjectURL(file);
  }

  /* ---------- 校验 ---------- */
  function validate() {
    const d = collect();
    const errs = [];
    if (!/^1\d{10}$/.test(d.leaderPhone)) errs.push('队长手机号');
    if (!/^\d{5,12}$/.test(d.leaderQQ)) errs.push('队长 QQ');
    if (members.length < 3 || members.length > 6) errs.push('成员需 3–6 人');
    members.forEach((m, i) => {
      if (!m.name.trim()) errs.push('第 ' + (i + 1) + ' 人姓名');
      if (!/^\d{12}$/.test(m.sid)) errs.push('第 ' + (i + 1) + ' 人学号');
      if (!m.college.trim()) errs.push('第 ' + (i + 1) + ' 人学院');
      if (!m.role.trim()) errs.push('第 ' + (i + 1) + ' 人队内分工');
    });
    if (!members.some(m => m.leader)) errs.push('队长标记');
    if (!d.workName.trim()) errs.push('作品名称');
    if (!d.dubForm) errs.push('配音形式');
    if (!d.intro.trim()) errs.push('作品简介');
    if (!d.createIdea.trim()) errs.push('创作思路');
    if (!d.videoSource) errs.push('视频画面来源');
    if (d.videoSource === 'mix' && !d.videoSourceOther.trim()) errs.push('混合素材构成说明');
    if (['film', 'network', 'ai'].includes(d.videoSource) && !d.videoSourceName.trim()) errs.push('素材名称');
    if (!d.audioRecording) errs.push('音频录制方式');
    if (!d.music) errs.push('配乐音效情况');
    if (d.music && d.music !== 'none' && !d.musicSource.trim()) errs.push('配乐音效来源');
    if (!d.commitment) errs.push('未使用 AI 配音承诺');
    if (!selectedFile) errs.push('视频文件');
    else if (!probe) errs.push('视频校验未完成');
    else if (!probe.passed) errs.push('视频未通过校验');
    return { errors: errs, data: d };
  }

  function updateState() {
    if (readonly) return;
    const { errors } = validate();
    const btn = $('#submit-btn');
    btn.disabled = errors.length > 0;
    const msg = $('#validation-msg');
    if (!errors.length) { msg.innerHTML = '<span class="ok-text">✓ 信息完整，可以提交</span>'; return; }
    const shown = errors.slice(0, 4).join('、');
    msg.innerHTML = '<span class="fail-text">还需：' + esc(shown) + (errors.length > 4 ? ' 等 ' + errors.length + ' 项' : '') + '</span>';
  }

  /* ---------- 只读 ---------- */
  function applyReadonly() {
    document.body.classList.add('readonly');
    const ex = allSubs.items[team.finalCode];
    if (ex) {
      $('#leaderPhone').value = (ex.leader && ex.leader.phone) || '';
      $('#leaderQQ').value = (ex.leader && ex.leader.qq) || '';
      $('#workName').value = (ex.work && ex.work.name) || '';
      $('#intro').value = (ex.work && ex.work.intro) || '';
      $('#createIdea').value = (ex.work && ex.work.createIdea) || '';
      if (ex.work && ex.work.dubForm) {
        const el = document.querySelector('[name="dubForm"][value="' + ex.work.dubForm + '"]');
        if (el) el.checked = true;
      }
      if (Array.isArray(ex.members) && ex.members.length) { members = ex.members; renderMembers(); }
      const ms = ex.mediaStatement || {};
      [['videoSource', ms.videoSource], ['audioRecording', ms.audioRecording], ['music', ms.music]].forEach(p => {
        if (!p[1]) return;
        const el = document.querySelector('[name="' + p[0] + '"][value="' + p[1] + '"]');
        if (el) el.checked = true;
      });
      $('#videoSourceOther').value = ms.videoSourceOther || '';
      $('#videoSourceName').value = ms.videoSourceName || '';
      $('#musicSource').value = ms.musicSource || '';
      $('#commitment').checked = !!ms.commitment;
      toggleConditional();
      if (ex.video) {
        $('#file-info').style.display = 'block';
        $('#file-name').textContent = ex.video.fileName || '—';
        $('#file-size').textContent = ex.video.sizeMB ? fmtSize(ex.video.sizeMB) : '';
        $('#probe-result').innerHTML = '<span class="muted">已提交，视频由组委会统一处理。</span>';
      }
    }
    $('#intro-count').textContent = ($('#intro').value || '').length + ' / 150';
    $('#idea-count').textContent = ($('#createIdea').value || '').length + ' / 300';
  }

  /* ---------- 上传（Git Blob 分片 → 一次提交） ---------- */
  function b64bytes(bytes) {
    let bin = '';
    const CH = 0x8000;
    for (let i = 0; i < bytes.length; i += CH) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    }
    return btoa(bin);
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function setProgress(pct, text) {
    $('#progress-wrap').style.display = 'block';
    $('#progress-fill').style.width = Math.max(0, Math.min(100, pct)) + '%';
    $('#progress-text').textContent = text;
  }

  async function uploadVideo(code) {
    const size = selectedFile.size;
    const total = Math.max(1, Math.ceil(size / CHUNK_BYTES));
    const ext = (selectedFile.name.split('.').pop() || 'mp4').toLowerCase();
    const entries = [];
    const t0 = Date.now();

    for (let i = 0; i < total; i++) {
      const start = i * CHUNK_BYTES;
      const end = Math.min(size, start + CHUNK_BYTES);
      const bytes = new Uint8Array(await selectedFile.slice(start, end).arrayBuffer());
      const payload = b64bytes(bytes);
      let sha = null, lastErr = null;
      for (let attempt = 1; attempt <= 4 && !sha; attempt++) {
        try {
          const blob = await api('POST', '/git/blobs', { content: payload, encoding: 'base64' }, { repo: INBOX_REPO });
          sha = blob.sha;
        } catch (e) {
          lastErr = e;
          if (attempt < 4) await sleep(1500 * attempt);
        }
      }
      if (!sha) throw new Error('第 ' + (i + 1) + '/' + total + ' 片上传失败：' + (lastErr && lastErr.message || '未知错误'));
      entries.push({ path: 'inbox/' + code + '/part-' + String(i + 1).padStart(3, '0') + '.' + ext, mode: '100644', type: 'blob', sha: sha });

      const done = (i + 1) / total;
      const mbDone = Math.round((end / 1048576));
      const mbTotal = Math.round(size / 1048576);
      const sec = Math.max(1, Math.round((Date.now() - t0) / 1000));
      const speed = (mbDone / sec).toFixed(1);
      const left = Math.max(0, Math.round((size - end) / 1048576 / Math.max(0.2, mbDone / sec) / 60));
      setProgress(done * 90,
        '正在上传 ' + (i + 1) + '/' + total + ' 片　' + mbDone + ' / ' + mbTotal + ' MB　' +
        speed + ' MB/s　' + (done >= 1 ? '即将完成' : '剩余约 ' + left + ' 分钟'));
    }

    setProgress(93, '正在写入仓库…');
    const ref = await api('GET', '/git/ref/heads/main', null, { repo: INBOX_REPO });
    const baseCommit = await api('GET', '/git/commits/' + ref.object.sha, null, { repo: INBOX_REPO });
    const tree = await api('POST', '/git/trees', { base_tree: baseCommit.tree.sha, tree: entries }, { repo: INBOX_REPO });
    const commit = await api('POST', '/git/commits', {
      message: 'inbox: ' + code + ' (' + total + ' 片, ' + (size / 1048576).toFixed(1) + 'MB)',
      tree: tree.sha,
      parents: [ref.object.sha]
    }, { repo: INBOX_REPO });
    await api('PATCH', '/git/refs/heads/main', { sha: commit.sha }, { repo: INBOX_REPO });

    return { chunks: entries.map(e => e.path), total: total, commit: commit.sha, inboxRepo: INBOX_REPO };
  }

  /* ---------- 提交 ---------- */
  async function doSubmit(ev) {
    ev.preventDefault();
    if (readonly) return;
    const { errors, data } = validate();
    if (errors.length) { toast(errors[0], 'err'); return; }

    const btn = $('#submit-btn');
    btn.disabled = true;
    btn.textContent = '正在提交…';

    try {
      setProgress(2, '准备上传…');
      const up = await uploadVideo(team.finalCode);

      setProgress(94, '正在保存提交记录…');
      const now = new Date().toISOString();
      const prev = allSubs.items[team.finalCode];
      const record = {
        finalCode: team.finalCode,
        prelimId: team.prelimId,
        team: team.team,
        track: team.track,
        trackName: team.trackName,
        prelimScore: team.prelimScore,
        submittedAt: now,
        submitCount: (prev && prev.submitCount ? prev.submitCount : 0) + 1,
        leader: { phone: data.leaderPhone, qq: data.leaderQQ },
        members: members.map(m => ({ name: m.name.trim(), sid: m.sid, college: m.college.trim(), leader: !!m.leader, role: m.role.trim() })),
        work: {
          name: data.workName.trim(),
          dubForm: data.dubForm,
          intro: data.intro.trim(),
          createIdea: data.createIdea.trim(),
          durationSec: probe ? Math.round(probe.duration) : null
        },
        mediaStatement: {
          videoSource: data.videoSource,
          videoSourceOther: data.videoSourceOther.trim(),
          videoSourceName: data.videoSourceName.trim(),
          audioRecording: data.audioRecording,
          music: data.music,
          musicSource: data.musicSource.trim(),
          aiVoiceDeclared: false,
          commitment: true,
          declaredAt: now
        },
        video: {
          fileName: selectedFile.name,
          sizeMB: +probe.sizeMB.toFixed(1),
          chunks: up.chunks,
          chunkTotal: up.total,
          inboxRepo: up.inboxRepo,
          inboxCommit: up.commit,
          status: 'pending_assembly'
        },
        technicalCheck: {
          duration: Math.round(probe.duration),
          width: probe.width, height: probe.height,
          passed: probe.passed,
          checks: probe.checks
        }
      };

      allSubs.items[team.finalCode] = record;
      allSubs.updatedAt = now;

      let sha = submissionSha;
      if (!sha) {
        try { const cur = await api('GET', '/contents/' + DATA_PATH + '?ref=main'); sha = cur.sha; } catch (e) { }
      }
      const body = { message: 'submit: ' + team.finalCode + ' ' + team.team, content: b64encode(JSON.stringify(allSubs, null, 1)), branch: 'main' };
      if (sha) body.sha = sha;
      const r = await api('PUT', '/contents/' + DATA_PATH, body);
      submissionSha = r.content.sha;

      setProgress(100, '提交成功');
      clearDraft();
      noRosterSeed = true;
      renderSuccess(record);
      toast('提交成功', 'ok');
    } catch (e) {
      console.error(e);
      toast('提交失败：' + e.message, 'err');
      btn.disabled = false;
      btn.textContent = '提交作品';
      setProgress(0, '');
    }
  }

  function renderSuccess(rec) {
    $('#form').style.display = 'none';
    $('#existing-box').style.display = 'none';
    $('#success').style.display = 'block';
    $('#success-info').innerHTML =
      '<div class="info-row"><span>提交编号</span><b class="mono">' + esc(rec.finalCode) + '-' + rec.submitCount + '</b></div>' +
      '<div class="info-row"><span>队伍</span><b>' + esc(rec.team) + '</b></div>' +
      '<div class="info-row"><span>作品</span><b>' + esc(rec.work.name) + '</b></div>' +
      '<div class="info-row"><span>提交时间</span><b>' + new Date(rec.submittedAt).toLocaleString('zh-CN') + '</b></div>' +
      '<div class="info-row"><span>视频文件</span><b class="mono" style="font-size:11.5px">' + esc(rec.video.fileName) + '</b></div>' +
      '<div class="info-row"><span>文件大小</span><b>' + fmtSize(rec.video.sizeMB) + '</b></div>' +
      '<div class="info-row"><span>处理状态</span><b style="color:#b45309">转码中（约 5–10 分钟）</b></div>';
    $('#success').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /* ---------- 事件 ---------- */
  function bind() {
    const drop = $('#drop'), input = $('#file-input');
    drop.addEventListener('click', () => { if (!readonly) input.click(); });
    drop.addEventListener('dragover', e => { e.preventDefault(); if (!readonly) drop.classList.add('drag'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
    drop.addEventListener('drop', e => {
      e.preventDefault(); drop.classList.remove('drag');
      if (readonly) return;
      if (e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
    });
    input.addEventListener('change', e => { if (e.target.files.length) handleFile(e.target.files[0]); });

    $('#file-clear').addEventListener('click', () => {
      if (readonly) return;
      selectedFile = null; probe = null;
      $('#file-info').style.display = 'none';
      input.value = '';
      updateState();
    });

    $('#add-member').addEventListener('click', () => {
      if (readonly) return;
      if (members.length >= 6) { toast('最多 6 名成员', 'warn'); return; }
      members.push({ name: '', sid: '', college: '', leader: members.length === 0, role: '' });
      renderMembers(); saveDraft(); updateState();
    });

    $$('input[name], textarea').forEach(el => {
      el.addEventListener('input', () => { saveDraft(); updateState(); toggleConditional(); });
      el.addEventListener('change', () => { saveDraft(); updateState(); toggleConditional(); });
    });
    $('#commitment').addEventListener('change', () => { saveDraft(); updateState(); });
    $('#intro').addEventListener('input', e => {
      $('#intro-count').textContent = e.target.value.length + ' / 150';
    });
    $('#createIdea').addEventListener('input', e => {
      $('#idea-count').textContent = e.target.value.length + ' / 300';
    });
    $('#leaderPhone').addEventListener('input', e => {
      e.target.value = e.target.value.replace(/\D/g, '').slice(0, 11);
    });
    $('#leaderQQ').addEventListener('input', e => {
      e.target.value = e.target.value.replace(/\D/g, '').slice(0, 12);
    });

    $('#form').addEventListener('submit', doSubmit);
    $('#resubmit-btn').addEventListener('click', () => {
      $('#success').style.display = 'none';
      $('#form').style.display = 'block';
      $('#existing-box').style.display = 'block';
      $('#submit-btn').disabled = false;
      $('#submit-btn').textContent = '提交作品';
      updateState();
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();