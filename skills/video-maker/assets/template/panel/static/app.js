// video-maker panel. No dependencies. All content coming from the project goes in through textContent
// (never innerHTML) — a title or narration text cannot inject HTML/JS here.
'use strict';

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
  const mmss = (s) => {
    s = Math.max(0, Number(s) || 0);
    const m = Math.floor(s / 60);
    const r = s - m * 60;
    return `${String(m).padStart(2, '0')}:${r.toFixed(1).padStart(4, '0')}`;
  };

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
  const moment = $('moment');
  let lastEvent = 0;
  let stepGroup = null;

  function scrollDown() {
    conversation.scrollTop = conversation.scrollHeight;
  }

  function addEvent(ev) {
    if (ev.type === 'step') {
      if (!stepGroup) {
        stepGroup = el('ul', 'steps');
        conversation.appendChild(stepGroup);
      }
      stepGroup.appendChild(el('li', null, ev.text));
      scrollDown();
      return;
    }
    stepGroup = null;
    const box = el('div', `msg msg-${ev.type}`);
    if (ev.type === 'user' && ev.moment) box.appendChild(el('span', 'msg-moment', `at ${ev.moment}`));
    box.appendChild(el('div', 'msg-text', ev.text));
    conversation.appendChild(box);
    scrollDown();
    if (ev.type === 'reply' || ev.type === 'system') loadScenes();
  }

  const CONNECT = 'Connect to the video panel';
  const minutes = (since) => Math.floor((Date.now() - since) / 60000);

  function showAgent({status, stop, agent, started, heard, pending}) {
    const working = status === 'working';
    let line = `${agent} is listening`;
    if (working) {
      line = stop ? `${agent} was asked to stop` : `${agent} is working${minutes(started) ? ` · ${minutes(started)} min` : ''}`;
      if (minutes(heard) >= 5) line += `. No news for ${minutes(heard)} min: look at its window, it may be waiting for you`;
    } else if (status === 'away') {
      line = `${pending ? 'Your request is saved, but no' : 'No'} agent is listening. Say to your agent: "${CONNECT}"`;
    }
    $('agent').dataset.status = status;
    if ($('agentText').textContent !== line) $('agentText').textContent = line;
    $('btStop').disabled = stop || !(working || pending);
    $('btUndo').disabled = working && !stop;
    document.body.classList.toggle('busy', working);
  }

  async function pullEvents() {
    try {
      const r = await api(`/api/events?since=${lastEvent}`);
      r.events.filter((ev) => ev.n >= lastEvent).forEach((ev) => {
        addEvent(ev);
        lastEvent = ev.n + 1;
      });
      showAgent(r.chat);
    } catch (e) {
      /* server closed: try again */
    }
  }

  async function send() {
    const t = text.value.trim();
    if (!t) return;
    const m = moment.value.trim();
    text.value = '';
    try {
      await api('/api/request', {text: t, moment: m || null});
      moment.value = '';
      pullEvents();
    } catch (e) {
      text.value = t;
      addEvent({type: 'error', text: e.message});
    }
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
  $('btStop').addEventListener('click', () => api('/api/stop', {}).catch(() => {}));
  // only what makes sense for this video: `has` comes with the scenes
  const SUGGESTIONS = [
    ['Build the first cut', (has) => !has.edit],
    ['Make it more dynamic', (has) => has.edit],
    ['On-screen hook at the start', (has) => has.edit],
    ['Highlight the part at this moment', (has) => has.clips],
    ['Zoom in on the detail here', (has) => has.clips],
    ['Timelapse this segment', (has) => has.clips],
    ['Generate narration for the changed scenes', (has) => has.narration],
    ['Word-by-word captions', (has) => has.narration],
    ['Add a narration', (has) => has.edit && !has.narration],
    ['Add music', (has) => has.edit],
    ['Create a 60 s Short', (has) => has.edit],
    ['Make the thumbnail', (has) => has.edit],
  ];
  const suggestionBox = $('suggestions');
  function showSuggestions(has) {
    const wanted = SUGGESTIONS.filter(([, when]) => when(has)).map(([s]) => s);
    if ([...suggestionBox.children].map((b) => b.textContent).join() === wanted.join()) return;
    suggestionBox.textContent = '';
    wanted.forEach((s) => {
      const b = el('button', 'chip', s);
      b.type = 'button';
      b.addEventListener('click', () => {
        text.value = text.value ? `${text.value.trim()} ${s.toLowerCase()}` : s;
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

  // ---------------------------------------------------------------- scenes
  let loadingScenes = false;
  async function loadScenes() {
    if (loadingScenes) return;
    loadingScenes = true;
    try {
      const d = await api('/api/scenes');
      $('projectTitle').textContent = d.title || '';
      document.title = `${d.title || 'Project'} · Video Maker`;
      showSuggestions(d.has);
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
          showMoment(d.composition, c.frame);
          moment.value = mmss(c.start).replace(/\.\d$/, '');
          insertIntoRequest(`In scene ${c.n} (${c.name}):`);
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
  async function exportVideo(type) {
    try {
      await api('/api/export', {type});
      updateState();
    } catch (e) {
      addEvent({type: 'error', text: e.message});
    }
  }
  $('btDraft').addEventListener('click', () => exportVideo('draft'));
  $('btFinal').addEventListener('click', () => exportVideo('final'));
  $('btCancelRender').addEventListener('click', () => api('/api/cancel-export', {}).catch(() => {}));
  $('btOutput').addEventListener('click', () => api('/api/open-output', {}).catch(() => {}));

  let studioMounted = false;
  /** Takes the Studio to a frame. It is another site for the browser, so the only way in is its address. */
  function showMoment(composition, frame) {
    if (studioMounted) $('studio').src = `${$('studioLink').href}?composition=${encodeURIComponent(composition)}&frame=${frame}`;
  }
  async function updateState() {
    try {
      const s = await api('/api/state');
      if (s.studio && s.studioReady && !studioMounted) {
        studioMounted = true;
        const fr = $('studio');
        fr.src = s.studio;
        fr.hidden = false;
        $('stageNotice').hidden = true;
        const ln = $('studioLink');
        ln.href = s.studio;
        ln.hidden = false;
      } else if (!s.studio) {
        $('stageNotice').textContent = 'Studio is off (--no-studio). Run: npm run studio';
      }
      $('btUndo').title = s.undo ? `Restores to before the last request (${s.undo} saved)` : 'Nothing to undo';
      const r = s.render;
      const pg = $('progress');
      $('btDraft').disabled = r.active;
      $('btFinal').disabled = r.active;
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
      }
    } catch (e) {
      $('stageNotice').textContent = 'Panel disconnected. Was the server closed?';
    }
  }

  updateState();
  loadScenes();
  pullEvents();
  setInterval(pullEvents, 800);
  setInterval(updateState, 1500);
  setInterval(() => {
    if (!$('pane-scenes').hidden && !document.hidden) loadScenes();
  }, 4000);
})();
