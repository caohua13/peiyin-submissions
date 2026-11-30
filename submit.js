/* submit.html —— 作品在线提交页（含强制素材声明）
   功能：
   1. 队伍选择（从 works.json 读取，或手动输入编号）
   2. 视频上传（≤24MB 走 API 直传；超过则提示压缩）
   3. 技术校验（时长/分辨率/码率，浏览器端读取）
   4. 强制填写素材声明（全部必填）
   5. 写入 peiyin-submissions 仓库 data/submissions.json
*/
const REPO_OWNER = 'caohua13';
const REPO_NAME = 'peiyin-submissions';
const DATA_PATH = 'data/submissions.json';

let config = null;
let token = '';
let works = [];
let submissions = {};
let currentTeam = null;
let selectedFile = null;
let probeResult = null;

/* ---------- token 解密（与 store.js 同算法） ---------- */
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

/* ---------- 工具 ---------- */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
function b64encode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  return btoa(bin);
}
function b64decode(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
async function api(method, path, body) {
  const res = await fetch('https://api.github.com/repos/' + REPO_OWNER + '/' + REPO_NAME + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'dubbing-submit',
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch (e) { json = { raw: text }; }
  if (!res.ok) throw Object.assign(new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 200)}`), { status: res.status, body: json });
  return json;
}
function toast(msg, type) {
  const t = document.createElement('div');
  t.className = 'toast ' + (type || '');
  t.textContent = msg;
  $('#toast-host').appendChild(t);
  setTimeout(() => t.remove(), 4000);
}
function escapeHtml(s) { return String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function fmtDur(sec) { const m = Math.floor(sec / 60), s = Math.round(sec % 60); return m + ':' + String(s).padStart(2, '0'); }

/* ---------- 初始化 ---------- */
async function init() {
  try {
    const cfgRes = await fetch('../scoring-site/data/config.js').catch(() => null);
    // 同域下 config 在 data/config.js
    const res = await fetch('data/config.js');
    if (!res.ok) throw new Error('找不到配置');
    // 执行 config.js
    const txt = await res.text();
    eval(txt);
    config = window.APP_CONFIG;
    token = decipherToken(config.github.tokenCipher);
    if (!token) throw new Error('未配置 token');
  } catch (e) {
    showError('系统初始化失败：' + e.message);
    return;
  }

  // 加载作品列表（用于选择队伍）
  try {
    const wr = await fetch('data/works.json');
    if (wr.ok) {
      const wj = await wr.json();
      works = (wj.works || []).map(w => ({ id: w.id, code: w.code, team: w.team, work: w.work, track: w.track }));
    }
  } catch (e) { console.warn('作品列表加载失败', e); }

  // 加载已有提交
  try {
    const r = await api('GET', '/contents/' + DATA_PATH);
    submissions = JSON.parse(b64decode(r.content));
    window._subSha = r.sha;
  } catch (e) {
    if (e.status === 404) {
      submissions = { updatedAt: null, items: {} };
      window._subSha = null;
    } else { console.warn('提交记录读取失败', e); }
  }

  $('#loading').style.display = 'none';
  $('#main').style.display = 'block';
  renderTeams();
  bindEvents();
}

function showError(msg) {
  $('#loading').style.display = 'none';
  $('#fatal').style.display = 'block';
  $('#fatal-msg').textContent = msg;
}

/* ---------- 队伍选择 ---------- */
function renderTeams() {
  const sel = $('#team-select');
  sel.innerHTML = '<option value="">— 请选择你的队伍 —</option>';
  const order = { G: 1, X: 2, J: 3 };
  works.slice().sort((a, b) => {
    if (order[a.track] !== order[b.track]) return order[a.track] - order[b.track];
    return parseInt(a.id.replace(/\D/g, '')) - parseInt(b.id.replace(/\D/g, ''));
  }).forEach(w => {
    const opt = document.createElement('option');
    opt.value = w.id;
    opt.textContent = `${w.code} · ${w.team} · ${w.work}`;
    sel.appendChild(opt);
  });
}

/* ---------- 事件绑定 ---------- */
function bindEvents() {
  $('#team-select').addEventListener('change', e => {
    const id = e.target.value;
    currentTeam = works.find(w => w.id === id) || null;
    renderTeamInfo();
    updateSubmitState();
  });

  const drop = $('#drop');
  const fileInput = $('#file-input');
  drop.addEventListener('click', () => fileInput.click());
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('drag'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
  drop.addEventListener('drop', e => {
    e.preventDefault(); drop.classList.remove('drag');
    if (e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
  });
  fileInput.addEventListener('change', e => { if (e.target.files.length) handleFile(e.target.files[0]); });

  $$('input[name], select[name]').forEach(el => {
    el.addEventListener('change', updateSubmitState);
    el.addEventListener('input', updateSubmitState);
  });
  $('#commitment').addEventListener('change', updateSubmitState);
  $('#submit-btn').addEventListener('click', doSubmit);
}

function renderTeamInfo() {
  const box = $('#team-info');
  if (!currentTeam) { box.innerHTML = ''; box.style.display = 'none'; return; }
  box.style.display = 'block';
  const trackName = { G: '革命主题赛道', X: '新时代主题赛道', J: '金融主题赛道' }[currentTeam.track];
  const existing = submissions.items[currentTeam.id];
  box.innerHTML = `
    <div class="info-row"><span>赛道</span><b>${trackName}</b></div>
    <div class="info-row"><span>队伍</span><b>${escapeHtml(currentTeam.team)}</b></div>
    <div class="info-row"><span>作品</span><b>${escapeHtml(currentTeam.work)}</b></div>
    <div class="info-row"><span>编号</span><b class="mono">${currentTeam.code}</b></div>
    ${existing ? `<div class="info-row warn"><span>已有提交</span><b>${new Date(existing.submittedAt).toLocaleString('zh-CN')}（重新提交将覆盖）</b></div>` : ''}
  `;
}

/* ---------- 文件处理与技术校验 ---------- */
function handleFile(file) {
  selectedFile = file;
  probeResult = null;
  $('#file-info').style.display = 'block';
  $('#file-name').textContent = file.name;
  $('#file-size').textContent = (file.size / 1048576).toFixed(1) + ' MB';
  $('#probe-result').innerHTML = '<span class="muted">正在读取视频信息…</span>';

  const video = document.createElement('video');
  video.preload = 'metadata';
  video.onloadedmetadata = () => {
    const duration = video.duration;
    const w = video.videoWidth, h = video.videoHeight;
    const checks = [];
    const sizeMB = file.size / 1048576;
    // 格式
    const isMp4 = /\.mp4$/i.test(file.name) || file.type === 'video/mp4';
    checks.push({ name: '格式', pass: isMp4, detail: file.type || file.name.split('.').pop() });
    // 时长 3-8 分钟
    checks.push({ name: '时长', pass: duration >= 180 && duration <= 480, detail: fmtDur(duration), note: duration < 180 ? '不足 3 分钟（规则扣 5 分）' : duration > 480 ? '超过 8 分钟（规则扣 5 分）' : '' });
    // 分辨率
    checks.push({ name: '分辨率', pass: h >= 720, detail: w + '×' + h, note: h < 720 ? '低于 720p' : '' });
    // 大小
    checks.push({ name: '文件大小', pass: sizeMB <= 300, detail: sizeMB.toFixed(1) + ' MB', note: sizeMB > 300 ? '超过 300MB，建议压缩' : '' });

    probeResult = { duration, width: w, height: h, sizeMB, checks, pass: checks.every(c => c.pass) };
    $('#probe-result').innerHTML = '<table class="check-table">' + checks.map(c =>
      `<tr class="${c.pass ? 'ok' : 'fail'}"><td>${c.pass ? '✓' : '✗'}</td><td>${c.name}</td><td>${c.detail}</td><td>${c.note || ''}</td></tr>`
    ).join('') + '</table>';
    updateSubmitState();
    URL.revokeObjectURL(video.src);
  };
  video.onerror = () => {
    $('#probe-result').innerHTML = '<span class="fail-text">无法读取视频信息，请确认格式为 MP4（H.264）</span>';
    probeResult = { pass: false, checks: [{ name: '格式', pass: false, detail: '无法解析' }] };
    updateSubmitState();
  };
  video.src = URL.createObjectURL(file);
}

/* ---------- 表单校验 ---------- */
function getFormData() {
  const g = n => document.querySelector(`[name="${n}"]:checked`)?.value || '';
  return {
    videoSource: g('videoSource'),
    videoSourceOther: $('#videoSourceOther').value.trim(),
    videoSourceName: $('#videoSourceName').value.trim(),
    audioRecording: g('audioRecording'),
    audioAiTool: $('#audioAiTool').value.trim(),
    music: g('music'),
    musicSource: $('#musicSource').value.trim(),
    commitment: $('#commitment').checked
  };
}

function validateForm() {
  const d = getFormData();
  const errs = [];
  if (!currentTeam) errs.push('请选择队伍');
  if (!selectedFile) errs.push('请上传视频文件');
  if (!d.videoSource) errs.push('请选择视频画面来源');
  if (d.videoSource === 'mix' && !d.videoSourceOther) errs.push('请说明混合素材的具体构成');
  if ((d.videoSource === 'film' || d.videoSource === 'network') && !d.videoSourceName) errs.push('请填写影视原片/素材名称');
  if (d.videoSource === 'ai' && !d.videoSourceName) errs.push('请填写 AI 生成工具名称');
  if (!d.audioRecording) errs.push('请选择音频录制方式');
  if (d.audioRecording === 'ai' && !d.audioAiTool) errs.push('请填写 AI 语音工具名称');
  if (!d.music) errs.push('请选择配乐/音效情况');
  if (d.music !== 'none' && !d.musicSource) errs.push('请填写配乐/音效来源');
  if (!d.commitment) errs.push('请勾选素材授权承诺');
  return { errors: errs, data: d };
}

function updateSubmitState() {
  const { errors } = validateForm();
  const btn = $('#submit-btn');
  btn.disabled = errors.length > 0;
  $('#validation-msg').innerHTML = errors.length
    ? '<span class="fail-text">还需完成：' + errors.join('；') + '</span>'
    : '<span class="ok-text">✓ 信息完整，可以提交</span>';

  // 显示条件输入框
  const d = getFormData();
  $('#otherSourceWrap').style.display = d.videoSource === 'mix' ? 'block' : 'none';
  $('#sourceNameWrap').style.display = ['film', 'network', 'ai'].includes(d.videoSource) ? 'block' : 'none';
  $('#aiToolWrap').style.display = d.audioRecording === 'ai' ? 'block' : 'none';
  $('#musicSourceWrap').style.display = d.music && d.music !== 'none' ? 'block' : 'none';

  // AI 配音警告
  const warn = $('#ai-warning');
  warn.style.display = d.audioRecording === 'ai' ? 'block' : 'none';
}

/* ---------- 提交 ---------- */
async function doSubmit() {
  const { errors, data } = validateForm();
  if (errors.length) { toast(errors[0], 'err'); return; }

  const btn = $('#submit-btn');
  btn.disabled = true;
  btn.textContent = '正在提交…';
  $('#progress-wrap').style.display = 'block';

  try {
    const workId = currentTeam.id;
    const safeName = `${currentTeam.code}+${currentTeam.team}+${currentTeam.work}`.replace(/[\\/:*?"<>|]/g, '_') + '.mp4';

    // 1. 上传视频（≤24MB 直传 Contents API；超过则走分片或提示）
    const sizeMB = selectedFile.size / 1048576;
    let videoUrl = '';
    if (sizeMB <= 24) {
      setProgress(10, '正在上传视频…');
      const buf = await selectedFile.arrayBuffer();
      const b64 = btoa(String.fromCharCode.apply(null, new Uint8Array(buf)));
      let sha = null;
      try { const cur = await api('GET', '/contents/videos/' + encodeURIComponent(safeName)); sha = cur.sha; } catch (e) { }
      const body = { message: 'upload: ' + safeName, content: b64, branch: 'main' };
      if (sha) body.sha = sha;
      await api('PUT', '/contents/videos/' + encodeURIComponent(safeName), body);
      videoUrl = `https://github.com/${REPO_OWNER}/${REPO_NAME}/raw/main/videos/${encodeURIComponent(safeName)}`;
      setProgress(60, '视频上传完成');
    } else {
      setProgress(10, '视频较大（' + sizeMB.toFixed(0) + 'MB），正在通过 Git LFS 通道上传…');
      // 大文件：走 Git Data API blob
      const buf = await selectedFile.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = ''; const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      const blob = await api('POST', '/git/blobs', { content: btoa(bin), encoding: 'base64' });
      setProgress(45, '正在写入仓库…');
      // 用 tree API 提交
      const ref = await api('GET', '/git/ref/heads/main');
      const baseCommit = await api('GET', '/git/commits/' + ref.object.sha);
      const tree = await api('POST', '/git/trees', {
        base_tree: baseCommit.tree.sha,
        tree: [{ path: 'videos/' + safeName, mode: '100644', type: 'blob', sha: blob.sha }]
      });
      const commit = await api('POST', '/git/commits', { message: 'upload: ' + safeName, tree: tree.sha, parents: [ref.object.sha] });
      await api('PATCH', '/git/refs/heads/main', { sha: commit.sha });
      videoUrl = `https://github.com/${REPO_OWNER}/${REPO_NAME}/raw/main/videos/${encodeURIComponent(safeName)}`;
      setProgress(60, '视频上传完成');
    }

    // 2. 写入提交记录
    setProgress(75, '正在保存素材声明…');
    const now = new Date().toISOString();
    const record = {
      workId,
      code: currentTeam.code,
      team: currentTeam.team,
      work: currentTeam.work,
      track: currentTeam.track,
      submittedAt: now,
      file: { name: safeName, sizeMB: +sizeMB.toFixed(1), url: videoUrl },
      technicalCheck: probeResult ? {
        duration: Math.round(probeResult.duration),
        width: probeResult.width, height: probeResult.height,
        sizeMB: +sizeMB.toFixed(1),
        passed: probeResult.pass,
        checks: probeResult.checks
      } : null,
      mediaStatement: {
        videoSource: data.videoSource,
        videoSourceOther: data.videoSourceOther || '',
        videoSourceName: data.videoSourceName || '',
        audioRecording: data.audioRecording,
        audioAiTool: data.audioAiTool || '',
        music: data.music,
        musicSource: data.musicSource || '',
        aiVoice: data.audioRecording === 'ai',
        commitment: true,
        declaredAt: now
      },
      status: 'pending_review'
    };

    submissions.items[workId] = record;
    submissions.updatedAt = now;

    let sha = window._subSha;
    if (!sha) {
      try { const cur = await api('GET', '/contents/' + DATA_PATH); sha = cur.sha; } catch (e) { }
    }
    const body = { message: `submit: ${currentTeam.code} ${currentTeam.team}`, content: b64encode(JSON.stringify(submissions, null, 1)), branch: 'main' };
    if (sha) body.sha = sha;
    const r = await api('PUT', '/contents/' + DATA_PATH, body);
    window._subSha = r.content.sha;

    setProgress(100, '提交成功');
    $('#success').style.display = 'block';
    $('#success-info').innerHTML = `
      <div class="info-row"><span>作品编号</span><b class="mono">${currentTeam.code}</b></div>
      <div class="info-row"><span>队伍</span><b>${escapeHtml(currentTeam.team)}</b></div>
      <div class="info-row"><span>提交时间</span><b>${new Date(now).toLocaleString('zh-CN')}</b></div>
      <div class="info-row"><span>文件名</span><b class="mono small">${safeName}</b></div>
      <div class="info-row"><span>状态</span><b class="ok-text">待组委会审核</b></div>
    `;
    $('#form-area').style.display = 'none';
    toast('提交成功', 'ok');
  } catch (e) {
    console.error(e);
    toast('提交失败：' + e.message, 'err');
    btn.disabled = false;
    btn.textContent = '提交作品';
  }
}

function setProgress(pct, text) {
  $('#progress-bar').style.width = pct + '%';
  $('#progress-text').textContent = text;
}

init();
