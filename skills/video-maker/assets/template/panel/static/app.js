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
    if (!r.ok) throw new Error((data && data.error) || `error ${r.status}`);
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
  let exporting = false;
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
    $('exportName').textContent = target.name ? `On screen: ${target.name}` : '';
    $('exportName').title = target.name ? `The export buttons export the ${target.name}. To export another one, open it in the Studio` : '';
    $('btDraft').disabled = $('btFinal').disabled = exporting || !target.name;
    showSuggestions();
  }

  async function exportVideo(type) {
    if (target.isExample && !target.isConfirmed) {
      target.isConfirmed = true;
      addEvent({type: 'system', text: 'The main video is still the example of a new project. To export another video, open it in the Studio first. To export the example, click again.'});
      return;
    }
    try {
      await api('/api/export', {type, composition: target.composition});
      updateState();
    } catch (e) {
      addEvent({type: 'error', text: e.message});
    }
  }
  $('btDraft').addEventListener('click', () => exportVideo('draft'));
  $('btFinal').addEventListener('click', () => exportVideo('final'));
  $('btCancelRender').addEventListener('click', () => api('/api/cancel-export', {}).then(updateState).catch(() => {}));
  $('btOutput').addEventListener('click', () => api('/api/open-output', {}).catch(() => {}));

  async function updateState() {
    try {
      const s = await api('/api/state');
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
      const r = s.render;
      const pg = $('progress');
      exporting = r.active;
      $('btCancelRender').title = r.active ? 'Cancel export' : 'Close';
      studioOff = s.studioOff;
      loadTarget();
      if (r.active) {
        pg.hidden = false;
        const pct = r.total ? Math.round((r.done / r.total) * 100) : 0;
        $('progressBar').style.width = `${pct}%`;
        $('progressText').textContent = r.total ? `${r.phase} ${r.done}/${r.total}` : r.phase || 'Preparing…';
      } else if (r.phase === 'Done' && r.file) {
        pg.hidden = false;
        $('progressBar').style.width = '100%';
        $('progressText').textContent = `Done: ${r.file}`;
      } else if (r.error) {
        pg.hidden = false;
        $('progressBar').style.width = '0%';
        $('progressText').textContent = 'Failed (see the conversation)';
      } else {
        pg.hidden = true;
      }
    } catch (e) {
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
