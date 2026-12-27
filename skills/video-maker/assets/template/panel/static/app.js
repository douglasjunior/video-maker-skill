// video-maker panel. No dependencies. All content coming from the project goes in through textContent
// (never innerHTML) — a title or narration text cannot inject HTML/JS here.
import {connectStudio} from '/static/freemotion-embed.js';
import * as moments from '/static/moment.js';

(() => {
  // ---------------------------------------------------------------- token
  const hash = new URLSearchParams(location.hash.slice(1));
  let token = hash.get('t');
  try {
    if (token) sessionStorage.setItem('video-maker-token', token);
    else token = sessionStorage.getItem('video-maker-token');
  } catch (_) { /* browser without storage: carry on with the hash only */ }
  if (location.hash) history.replaceState(null, '', location.pathname);

  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  };
  const {mmss} = moments;

  async function api(route, body) {
    const op = {headers: {'X-Video-Maker-Token': token || ''}};
    if (body !== undefined) {
      op.method = 'POST';
      op.headers['Content-Type'] = 'application/json';
      op.body = JSON.stringify(body);
    }
    const r = await fetch(route, op);
    const type = r.headers.get('Content-Type') || '';
    const data = type.includes('json') ? await r.json() : await r.blob();
    if (!r.ok) throw Object.assign(new Error(data?.error || `error ${r.status}`), {browserMissing: data?.browserMissing});
    return data;
  }

  if (!token) {
    document.body.textContent = '';
    const p = el('p', 'no-token', 'Open the panel through the address shown in the terminal (node --import tsx panel/server.ts) — it carries the access key.');
    document.body.appendChild(p);
    return;
  }

  // ---------------------------------------------------------------- tabs
  const tabs = ['requests', 'scenes', 'clips'];
  function showTab(name, focus) {
    tabs.forEach((t) => {
      const bt = $(`tab-${t}`);
      const active = t === name;
      bt.setAttribute('aria-selected', String(active));
      bt.tabIndex = active ? 0 : -1;
      $(`pane-${t}`).hidden = !active;
      if (active && focus) bt.focus();
    });
    if (name === 'scenes') loadScenes();
    if (name === 'clips') loadClips();
  }
  tabs.forEach((t, i) => {
    const bt = $(`tab-${t}`);
    bt.addEventListener('click', () => showTab(t));
    bt.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
        ev.preventDefault();
        const j = (i + (ev.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
        showTab(tabs[j], true);
      }
    });
  });

  // ---------------------------------------------------------------- conversation
  const conversation = $('conversation');
  const text = $('text');
  let lastEvent = 0;
  let historyLoaded = false;
  let hasRequest = false;
  let stepGroup = null;
  let agentStatus = 'away';
  const agentRow = $('agent'); // always the last one of the conversation

  function scrollDown() {
    conversation.scrollTop = conversation.scrollHeight;
  }

  function addEvent(ev) {
    if (ev.type === 'user' && !hasRequest) {
      hasRequest = true;
      showSuggestions();
    }
    if (ev.type === 'step') {
      if (!stepGroup) {
        stepGroup = el('ul', 'steps');
        agentRow.before(stepGroup);
      }
      stepGroup.appendChild(el('li', null, ev.text));
      scrollDown();
      return;
    }
    stepGroup = null;
    const box = el('div', `msg msg-${ev.type}`);
    if (ev.exportResult) box.setAttribute('aria-live', 'off');
    if (ev.type === 'user' && ev.moment) box.appendChild(el('span', 'msg-moment', `at ${ev.moment}`));
    box.appendChild(el('div', 'msg-text', ev.text));
    if (ev.type === 'reply' || ev.type === 'user' || ev.undo) document.querySelectorAll('.changes').forEach((old) => old.remove()); // their times are old
    if (ev.changes?.length && studio) box.appendChild(showChanges(ev.changes));
    agentRow.before(box);
    scrollDown();
    if (ev.type === 'reply' || ev.type === 'system') loadScenes();
  }

  /** Buttons that play what the agent has just changed. */
  function showChanges(stretches) {
    const box = el('div', 'changes');
    box.appendChild(el('span', 'hint', 'See what changed:'));
    stretches.forEach(({composition, from, to, label}) => {
      const b = el('button', 'chip', `▶ ${label}`);
      b.type = 'button';
      b.addEventListener('click', () => command(async () => {
        await studio.seek(from, composition);
        await studio.play({from, to});
      }));
      box.appendChild(b);
    });
    return box;
  }

  const CONNECT = 'Connect to the video panel';
  const minutes = (since) => Math.floor((Date.now() - since) / 60000);
  const DOING = ['Thinking', 'Working', 'Editing', 'Cutting', 'Adjusting', 'Polishing'];
  const DOING_FOR = 5000;
  let busySince = null;

  /** The word that changes while the agent works, and for how long it has been working. */
  function doing(agent, started, stop) {
    const seconds = Math.max(0, Math.floor((Date.now() - (started ?? busySince)) / 1000));
    const word = stop ? 'Stopping' : DOING[Math.floor((Date.now() - busySince) / DOING_FOR) % DOING.length];
    return `${word}… ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} · ${agent}`;
  }

  function showAgent({status, stop, agent, started, heard, pending}) {
    const working = status === 'working';
    const busy = working || (status === 'listening' && pending > 0); // it reads what was sent in an instant
    busySince = busy ? busySince ?? Date.now() : null;
    const silent = working && minutes(heard) >= 5;
    let line = `${agent} is listening`;
    if (busy) {
      line = stop ? `${agent} was asked to stop` : `${agent} is working`;
      if (silent) line += `. No news for ${minutes(heard)} min: look at its window, it may be waiting for you`;
    } else if (status === 'away') {
      line = `${pending ? 'Your request is saved, but no' : 'No'} agent is listening. Say to your agent: "${CONNECT}"`;
    }
    const atEnd = conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight < 40;
    agentRow.dataset.status = busy ? 'working' : status;
    $('agentDoing').textContent = busy ? doing(agent, started, stop) : '';
    agentStatus = status;
    showProblem();
    if ($('agentText').textContent !== line) $('agentText').textContent = line;
    $('agentText').className = busy && !silent ? 'sr' : ''; // the animated line already shows it
    if (atEnd) scrollDown();
    $('btStop').disabled = stop || !(working || pending);
    $('btUndo').disabled = working && !stop;
  }

  async function pullEvents() {
    try {
      const r = await api(`/api/events?since=${lastEvent}`);
      r.events.filter((ev) => ev.n >= lastEvent).forEach((ev) => {
        addEvent(ev);
        lastEvent = ev.n + 1;
      });
      if (!historyLoaded) {
        historyLoaded = true;
        showSuggestions();
      }
      showAgent(r.chat);
    } catch (e) {
      /* server closed: try again */
    }
  }

  async function ask(request, about) {
    try {
      await api('/api/request', {text: request, moment: about});
      pullEvents();
      return true;
    } catch (e) {
      addEvent({type: 'error', text: e.message});
      return false;
    }
  }

  async function send() {
    const t = text.value.trim();
    if (!t) return;
    text.value = '';
    if (await ask(t, moments.about(focus))) setFocus(moments.onSent(focus));
    else text.value = t;
  }

  $('requestForm').addEventListener('submit', (ev) => {
    ev.preventDefault();
    send();
  });
  text.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      send();
    }
  });
  // the picture stays on what the person is writing about
  const holdVideo = () => {
    if (focus.playing) command(() => studio.pause());
  };
  text.addEventListener('input', holdVideo);
  $('btStop').addEventListener('click', () => api('/api/stop', {}).catch(() => {}));
  const SUGGESTIONS = [
    ['Build the first cut', (has) => !has.edit],
    ['Make it more dynamic', (has) => has.edit],
    ['On-screen hook at the start', (has) => has.edit && !has.hook],
    ['Highlight the part at this moment', (has) => has.shots],
    ['Zoom in on the detail here', (has) => has.shots],
    ['Timelapse this segment', (has) => has.clips],
    ['Add a narration', (has) => has.edit && !has.narration],
    ['Word-by-word captions', (has) => has.narration && !has.wordCaptions],
    ['Add music', (has) => has.edit && !has.music],
    ['Create a 60 s Short', (has) => has.edit && !has.short && !has.shorts],
    ['Make the thumbnail', (has) => has.edit && !has.short && !has.thumbnail],
  ];
  const suggestionBox = $('suggestions');
  function showSuggestions() {
    const has = historyLoaded && !hasRequest && target?.has;
    const wanted = has ? SUGGESTIONS.filter(([, when]) => when(has)).map(([s]) => s) : [];
    suggestionBox.hidden = wanted.length === 0;
    if ([...suggestionBox.children].map((b) => b.textContent).join() === wanted.join()) return;
    suggestionBox.textContent = '';
    wanted.forEach((s) => {
      const b = el('button', 'chip', s);
      b.type = 'button';
      b.addEventListener('click', () => {
        text.value = text.value ? `${text.value.trim()} ${s.toLowerCase()}` : s;
        holdVideo();
        text.focus();
      });
      suggestionBox.appendChild(b);
    });
  }

  function insertIntoRequest(snippet) {
    const v = text.value;
    text.value = v && !v.endsWith(' ') ? `${v} ${snippet} ` : `${v}${snippet} `;
    showTab('requests');
    text.focus();
  }

  // ---------------------------------------------------------------- the Studio, and what the request is about
  const field = $('moment');
  let studio = null;
  let connected = false;
  let focus = moments.START;
  let picking = false;
  let problem = null;
  let studioOff = false;
  /** The video that is open in the Studio. */
  let target = null;

  function setFocus(next) {
    focus = next;
    if (connected && focus.range && focus.kind !== 'range') command(() => studio.set({range: null}));
    showFocus();
  }

  function showFocus() {
    if (document.activeElement !== field) field.value = moments.fieldText(focus);
    $('btClearMoment').disabled = focus.kind === 'none' || !moments.about(focus);
    $('btPick').hidden = !connected;
    $('btPick').setAttribute('aria-pressed', String(picking));
    let hint = connected ? 'Follows the video. Shift + drag the timeline for a stretch.' : 'mm:ss, or a stretch: mm:ss–mm:ss';
    if (picking) hint = 'Click what you mean in the picture. Esc cancels.';
    else if (focus.kind === 'none') hint = 'About the whole video';
    else if (focus.kind === 'range') hint = 'About this stretch';
    else if (focus.kind === 'point') hint = `About the point you clicked (${Math.round(focus.point.x * 100)}%, ${Math.round(focus.point.y * 100)}%)`;
    const other = focus.composition && focus.composition !== 'Video' && focus.kind !== 'none' ? ` · ${focus.composition}` : '';
    if ($('momentHint').textContent !== hint + other) $('momentHint').textContent = hint + other;
    if (target?.composition !== openVideo()) loadTarget();
  }

  /** What the Studio refuses is told; what a reload or Esc interrupts is not. */
  async function command(action) {
    try {
      return await action();
    } catch (e) {
      if (!['disconnected', 'cancelled'].includes(e.reason)) addEvent({type: 'error', text: `Studio: ${e.message}`});
      return null;
    }
  }

  function connect(iframe, origin) {
    iframe.addEventListener('load', () => {
      connected = false;
      showFocus();
    });
    studio = connectStudio(iframe, {
      origin,
      onState: (state) => {
        const seek = moments.pendingSeek(focus, state);
        connected = true;
        setFocus(moments.onState(focus, state));
        if (seek) seekTo(seek);
      },
      onFrame: (frame) => {
        if (connected) setFocus(moments.onFrame(focus, frame));
      },
      onError: (error) => {
        problem = error;
        showProblem();
      },
    });
  }

  function seekTo({frame, composition, range}) {
    return command(async () => {
      await studio.seek(frame, composition);
      if (range !== undefined) await studio.set({range});
    });
  }

  function showScene({composition, fps}, {frame, frames}) {
    const range = {from: frame, to: frame + frames};
    if (!connected) return setFocus(moments.queueScene(focus, {composition, fps}, range));
    return seekTo({frame, composition, range});
  }

  field.addEventListener('change', () => {
    const next = moments.onWritten(focus, field.value, !connected);
    if (!next) {
      field.value = moments.fieldText(focus);
      return;
    }
    setFocus(next);
    if (!connected || next.kind === 'none') return;
    if (next.kind === 'range') seekTo({frame: next.range.from, range: next.range});
    else seekTo({frame: next.frame});
  });
  field.addEventListener('blur', showFocus);
  $('btClearMoment').addEventListener('click', () => setFocus(moments.clear(focus)));
  $('btPick').addEventListener('click', async () => {
    if (picking) {
      command(() => studio.cancelPick());
      return;
    }
    picking = true;
    showFocus();
    const picked = await command(() => studio.pick('point'));
    picking = false;
    if (picked) {
      setFocus(moments.onPick(focus, picked));
      text.focus();
    } else {
      showFocus();
    }
  });

  const problemFile = (error) => error.kind === 'build' ? error.file : undefined;
  /** While the agent works, a file that is half-written is not a problem to tell. */
  function showProblem() {
    const isOn = problem !== null && agentStatus !== 'working';
    $('problem').hidden = !isOn;
    if (isOn) {
      const file = problemFile(problem);
      $('problemText').textContent = `The video has an error${file ? ` in ${file}` : ''}: ${problem.message.trim().split('\n')[0].slice(0, 300)}`;
    }
  }
  $('btFix').addEventListener('click', () => {
    if (!problem) return;
    const {kind, compositionId, message, stack} = problem;
    const trace = (stack ?? '').split('\n').filter((line) => /^\s*at /.test(line) && !line.includes('node_modules')).slice(0, 5).join('\n');
    ask(`Fix the error that the Studio shows (${[kind, compositionId, problemFile(problem)].filter(Boolean).join(', ')}):\n${message.slice(0, 3000)}\n${trace}`.trim(), null);
  });

  // ---------------------------------------------------------------- scenes
  let loadingScenes = false;
  async function loadScenes() {
    if (loadingScenes) return;
    loadingScenes = true;
    try {
      const d = await api('/api/scenes');
      $('projectTitle').textContent = d.title || '';
      document.title = `${d.title || 'Project'} · Video Maker`;
      const summary = $('scenesSummary');
      summary.textContent = `${d.scenes.length} scenes · ${mmss(d.total)}`;
      const list = $('sceneList');
      list.textContent = '';
      d.warnings.forEach((w) => list.appendChild(el('li', 'global-warning', w)));
      d.scenes.forEach((c) => {
        const li = el('li', 'scene');
        const bt = el('button', 'scene-bt');
        bt.type = 'button';
        const top = el('div', 'scene-top');
        top.appendChild(el('span', 'scene-n', c.n));
        top.appendChild(el('span', 'scene-name', c.name));
        if (c.badge) top.appendChild(el('span', 'badge', `${c.badge}×`));
        bt.appendChild(top);
        bt.appendChild(el('div', 'scene-time', `${mmss(c.start)} · ${c.duration.toFixed(1)} s · ${c.shots} shot(s)`));
        if (c.narration) bt.appendChild(el('div', 'scene-narr', c.narration));
        c.warnings.forEach((w) => bt.appendChild(el('div', 'scene-warning', w)));
        bt.addEventListener('click', () => {
          showScene(d, c);
          showTab('requests');
          text.focus();
        });
        li.appendChild(bt);
        list.appendChild(li);
      });
    } catch (e) {
      $('scenesSummary').textContent = `Could not read the project: ${e.message}`;
    } finally {
      loadingScenes = false;
    }
  }

  // ---------------------------------------------------------------- clips
  let clipsLoaded = false;
  const thumbnailUrls = [];
  async function loadClips(force) {
    if (clipsLoaded && !force) return;
    clipsLoaded = true;
    const box = $('clipList');
    box.textContent = 'Loading…';
    try {
      const d = await api('/api/clips');
      box.textContent = '';
      thumbnailUrls.forEach((u) => URL.revokeObjectURL(u));
      thumbnailUrls.length = 0;
      if (!d.clips.length) {
        box.appendChild(el('p', 'hint', 'No clips prepared yet. Put the videos in raw/ and ask "prepare the clips".'));
        return;
      }
      d.clips.forEach((c) => {
        const block = el('section', 'clip');
        const extras = [mmss(c.duration), c.vertical ? 'vertical' : '', c.hdr ? `HDR ${c.hdr}` : ''].filter(Boolean).join(' · ');
        const h = el('h3', 'clip-name', c.name);
        h.appendChild(el('span', 'clip-extra', extras));
        block.appendChild(h);
        const grid = el('div', 'grid');
        c.thumbnails.forEach((m) => {
          const b = el('button', 'thumb');
          b.type = 'button';
          b.setAttribute('aria-label', `${c.name} at ${mmss(m.t)}`);
          const img = el('img');
          img.alt = '';
          img.loading = 'lazy';
          b.appendChild(img);
          b.appendChild(el('span', 'thumb-t', mmss(m.t).replace(/\.\d$/, '')));
          b.addEventListener('click', () => insertIntoRequest(`[clip ${c.name} at ${mmss(m.t).replace(/\.\d$/, '')}]`));
          grid.appendChild(b);
          api(`/api/thumbnail?file=${encodeURIComponent(m.file)}`)
            .then((blob) => {
              const u = URL.createObjectURL(blob);
              thumbnailUrls.push(u);
              img.src = u;
            })
            .catch(() => b.classList.add('thumb-error'));
        });
        block.appendChild(grid);
        box.appendChild(block);
      });
    } catch (e) {
      box.textContent = `Error: ${e.message}`;
      clipsLoaded = false;
    }
  }

  // ---------------------------------------------------------------- top bar
  let render = null;
  let browserMissing = false;
  let browserDownload = '';
  let pendingExport = null;
  let startingExport = false;
  let startedExport = 0;
  let lastAnnouncement = 0;
  let stateRequest = 0;
  let stateApplied = 0;
  let openPopup = null;
  const exportOptions = $('btExportOptions');
  const exportStatus = $('btExportStatus');
  const exportError = $('exportError');
  const downloadButton = $('btDownloadBrowser');

  function showPopup(button, focus = false) {
    if (openPopup) {
      openPopup.setAttribute('aria-expanded', 'false');
      $(openPopup.getAttribute('aria-controls')).hidden = true;
    }
    openPopup = button;
    if (button) {
      const panel = $(button.getAttribute('aria-controls'));
      panel.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      if (focus) {
        if (button === exportStatus && !downloadButton.hidden) downloadButton.focus();
        else panel.querySelector('button:not([disabled]):not([hidden])')?.focus();
      }
    }
    if (button !== exportStatus && pendingExport) {
      pendingExport = null;
      showRender(render);
    }
  }

  for (const button of [exportOptions, exportStatus]) {
    button.addEventListener('click', () => showPopup(openPopup === button ? null : button, true));
  }
  document.addEventListener('click', (ev) => {
    if (openPopup && !openPopup.contains(ev.target) && !$(openPopup.getAttribute('aria-controls')).contains(ev.target)) showPopup(null);
  });
  window.addEventListener('blur', () => {
    if (openPopup && document.activeElement === $('studio')) showPopup(null);
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || !openPopup) return;
    ev.preventDefault();
    openPopup.focus();
    showPopup(null);
  });

  $('btUndo').addEventListener('click', async () => {
    try {
      await api('/api/undo', {});
      pullEvents();
      loadScenes();
    } catch (e) {
      addEvent({type: 'error', text: e.message});
    }
  });
  /** The composition that the Studio shows; without a Studio, the main video. */
  const openVideo = () => connected ? focus.composition : studioOff ? 'Video' : null;

  /** Asks about the open video. Until the answer arrives, the export buttons wait. */
  async function loadTarget() {
    const composition = openVideo();
    if (target?.composition !== composition) target = {composition};
    showTarget();
    if (!composition || target.loading) return;
    const current = target;
    current.loading = true;
    const found = await api(`/api/open?composition=${encodeURIComponent(composition)}`).catch(() => null);
    if (current !== target) return;
    target = {composition, ...found, isConfirmed: current.isConfirmed};
    showTarget();
  }

  function showTarget() {
    const label = target.name ? `Export ${target.name}` : 'Export video';
    if ($('btExport').textContent !== label) $('btExport').textContent = label;
    $('btExport').title = target.name ? label : '';
    const disabled = startingExport || !!render?.active || !target.name;
    if (disabled && document.activeElement === $('btExportLight')) exportOptions.focus();
    $('btExportLight').disabled = $('btExport').disabled = disabled;
    showSuggestions();
  }

  function offerDownload(request) {
    pendingExport = request;
    showRender(render);
    showPopup(exportStatus, true);
  }

  function exportVideo(type) {
    if (!target.name || render?.active || startingExport) return;
    if (target.isExample && !target.isConfirmed) {
      target.isConfirmed = true;
      addEvent({type: 'system', text: 'The main video is still the example of a new project. To export another video, open it in the Studio first. To export the example, click again.'});
      return;
    }
    const request = {type, composition: target.composition};
    if (browserMissing) offerDownload(request);
    else startRender(request);
  }

  async function startRender(request, download = false) {
    if (render?.active || startingExport) return;
    if (!download && openPopup) {
      if (openPopup === exportOptions) exportOptions.focus();
      showPopup(null);
    }
    startingExport = true;
    showTarget();
    try {
      const {id} = await (request ? api('/api/export', {...request, download}) : api('/api/prepare-browser', {}));
      pendingExport = null;
      startedExport = id;
      await updateState();
    } catch (e) {
      if (e.browserMissing && request) {
        stateApplied = ++stateRequest;
        browserMissing = true;
        offerDownload(request);
      } else if (download && openPopup === exportStatus) {
        exportError.textContent = e.message;
      } else {
        addEvent({type: 'error', text: e.message});
      }
    } finally {
      startingExport = false;
      showTarget();
    }
  }

  for (const [button, type] of [[$('btExportLight'), 'draft'], [$('btExport'), 'final']]) {
    button.addEventListener('click', (ev) => {
      ev.stopPropagation();
      exportVideo(type);
    });
  }
  downloadButton.addEventListener('click', () => {
    const retryExport = render.error && render.downloadingBrowser && render.composition !== null
      ? {type: render.fast ? 'draft' : 'final', composition: render.composition}
      : null;
    startRender(pendingExport || retryExport, true);
  });
  $('btExportsFolder').addEventListener('click', () => {
    exportOptions.focus();
    showPopup(null);
    api('/api/open-output', {}).catch((e) => addEvent({type: 'error', text: e.message}));
  });

  async function exportAction(route, refresh = false) {
    const {id} = render;
    exportError.textContent = '';
    try {
      await api(route, {id});
      if (refresh) await updateState();
    } catch (e) {
      if (render.id === id) exportError.textContent = e.message;
    }
  }

  $('btStopExport').addEventListener('click', () => exportAction('/api/stop-export', true));
  $('btDismissExport').addEventListener('click', () => {
    if (exportStatus.dataset.status === 'setup') {
      exportStatus.focus();
      showPopup(null);
    } else {
      exportAction('/api/cancel-export', true);
    }
  });
  $('btOpenExport').addEventListener('click', () => exportAction('/api/open-export'));
  $('btShowExport').addEventListener('click', () => exportAction('/api/show-export'));
  $('btFixExport').addEventListener('click', async () => {
    if (browserMissing || render.downloadingBrowser) return;
    if (await ask(`Fix the export error for ${render.name}${render.fast ? ' (light version)' : ''}:\n${render.error.slice(0, 3000)}`, null)) {
      showPopup(null);
      showTab('requests', true);
    }
  });

  function fileSize(bytes) {
    const [value, unit] = bytes >= 1e6 ? [bytes / 1e6, 'MB'] : bytes >= 1e3 ? [bytes / 1e3, 'kB'] : [bytes, 'B'];
    return `${value.toLocaleString(undefined, {maximumFractionDigits: 1})} ${unit}`;
  }

  function showRender(r) {
    const opener = openPopup;
    const focused = document.activeElement;
    const popupHadFocus = opener && $(opener.getAttribute('aria-controls')).contains(focused);
    const wasActive = render?.active && !render.stopping && render.id === r.id;
    const firstState = render === null;
    if (!browserMissing || r.active) pendingExport = null;
    const status = r.stopping ? '' : r.active ? (r.total ? 'active' : 'preparing')
      : browserMissing && pendingExport ? 'setup' : r.file ? 'ready' : r.error ? 'failed' : browserMissing ? 'setup' : '';
    const ready = status === 'ready';
    const failed = status === 'failed';
    const setup = status === 'setup';
    const downloadFailed = failed && r.downloadingBrowser;
    const active = r.active && !r.stopping;
    const pct = r.total ? Math.min(100, Math.round(100 * r.done / r.total)) : 0;
    const title = setup ? 'One download before you export' : ready ? 'Your video is ready'
      : failed ? (downloadFailed ? 'The browser download failed' : 'The export failed')
        : r.downloadingBrowser ? r.phase : `Exporting ${r.name}${r.fast ? ' (light version)' : ''}`;
    if (render?.id !== r.id || exportStatus.dataset.status !== status) exportError.textContent = '';
    render = r;
    exportStatus.hidden = !status;
    if (!status && openPopup === exportStatus) showPopup(null);
    exportStatus.dataset.status = status;
    const label = setup ? 'Setup needed' : ready ? 'Ready' : failed ? 'Failed'
      : r.downloadingBrowser ? r.phase : r.total ? `${pct}%` : 'Preparing…';
    if ($('exportStatus').textContent !== label) $('exportStatus').textContent = label;
    $('exportIcon').textContent = ready ? '✓' : failed ? '⚠' : '';
    $('exportRing').setAttribute('stroke-dashoffset', String(r.total ? 100 - pct : 75));
    $('exportNoticeTitle').textContent = title;
    $('exportDetail').textContent = setup ? browserDownload : ready ? `${r.file} · ${fileSize(r.size)}`
      : failed ? 'The details are in the conversation' : r.total ? `${r.phase} · ${r.done} of ${r.total} frames`
        : r.downloadingBrowser ? '' : r.phase;
    const progress = $('exportProgress');
    progress.hidden = !active;
    progress.setAttribute('aria-label', r.downloadingBrowser ? 'Browser download progress' : 'Export progress');
    if (r.total) {
      progress.max = r.total;
      progress.value = r.done;
    } else {
      progress.removeAttribute('value');
    }
    $('btStopExport').hidden = !active;
    $('btDismissExport').hidden = active;
    $('btOpenExport').hidden = $('btShowExport').hidden = !ready;
    $('btFixExport').hidden = !failed || downloadFailed || browserMissing;
    downloadButton.hidden = !setup && !downloadFailed;
    downloadButton.textContent = downloadFailed ? 'Try again' : pendingExport ? 'Download and export' : 'Download';
    if (firstState && setup) {
      $('exportAnnouncement').textContent = title;
      showPopup(exportStatus);
    } else if ((ready || failed) && (wasActive || startedExport === r.id) && r.id > lastAnnouncement) {
      lastAnnouncement = r.id;
      $('exportAnnouncement').textContent = title;
      showPopup(exportStatus);
    } else if (!ready && !failed && !setup) {
      const announcement = r.downloadingBrowser && active ? title : '';
      if ($('exportAnnouncement').textContent !== announcement) $('exportAnnouncement').textContent = announcement;
    }
    if (exportStatus.hidden && focused === exportStatus) exportOptions.focus();
    else if (popupHadFocus && focused.closest('[hidden]')) (opener.hidden ? exportOptions : opener).focus();
  }

  async function updateState() {
    const request = ++stateRequest;
    try {
      const s = await api('/api/state');
      if (request < stateApplied || s.render.id < startedExport) return;
      stateApplied = request;
      if (s.studio && !studio) {
        const fr = $('studio');
        connect(fr, new URL(s.studio).origin);
        fr.src = s.studio;
        fr.hidden = false;
        $('stageNotice').hidden = true;
        const ln = $('studioLink');
        ln.href = s.studio;
        ln.hidden = false;
      } else if (s.studioOff) {
        $('stageNotice').textContent = 'Studio is off (--no-studio). Run: npm run studio';
      }
      $('btUndo').title = s.undo ? `Restores to before the last request (${s.undo} saved)` : 'Nothing to undo';
      studioOff = s.studioOff;
      browserMissing = s.browserMissing;
      browserDownload = s.browserDownload;
      showRender(s.render);
      loadTarget();
    } catch (e) {
      if (request < stateApplied) return;
      $('stageNotice').textContent = 'Panel disconnected. Was the server closed?';
    }
  }

  showFocus();
  updateState();
  loadScenes();
  pullEvents();
  setInterval(pullEvents, 800);
  setInterval(updateState, 1500);
  setInterval(() => {
    if (!$('pane-scenes').hidden && !document.hidden) loadScenes();
  }, 4000);
})();
