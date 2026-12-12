// SPDX-License-Identifier: Apache-2.0
// @ts-nocheck -- migrated to ui/src/game.ts in Step 2.4c.
// L6b: All 6 playable Lightbringer's Realm mini-games, Daily Quests, Codex, Radar, and 8-Host Setup Hub.
// Strictly uses DOM APIs (zero HTML sinks, zero inline style strings, zero SVG, zero em dashes).
import {
  badgeClass, byId, clearNode, el, getJson, parseCountInput, postJson, renderAlliesTable, renderCommentGuidance,
  renderCompassAndLog, renderHealthSummary, renderHeroHeader, renderInboxTable, renderScoreRow, riskBadgeLevel,
  setupViewTabs, showUiError,
} from './dom.js';
import { createRealmMap } from './map.js';
import { createAudioController } from './audio.js';

window.__LINKEN_GAME_READY__ = true;

const SPAR_DRILLS = [
  { label: 'Goblin', portrait: 'boss-goblin.png', text: 'Guaranteed crypto signal! DM me on WhatsApp and check my profile now.' },
  { label: 'Ogre', portrait: 'boss-ogre.png', text: 'Total garbage. You clearly have zero clue how real enterprise shipping works.' },
  { label: 'Golem', portrait: 'boss-golem.png', text: 'I disagree. Local workflows never work and 90% fail week one.', facts: 'Ran reliably across 3 pilot shops offline' },
  { label: 'Phantom', portrait: 'boss-phantom.png', text: '100% of independent benchmarks prove manual spreadsheets always win.' },
  { label: 'Ally', portrait: 'boss-ally.png', text: 'Curious how latency behaves offline on older macOS hardware?' },
];

const ALLY_CARDS = [
  { title: 'Share Artifact', opener: 'Saved a quick local benchmark that fits what you shipped:' },
  { title: 'Craft Question', opener: 'How did that piece behave once real users hit it?' },
  { title: 'Celebrate Ship', opener: 'Clean launch. What surprised you most in week one?' },
  { title: 'Warm Intro', opener: 'Both of you build small-team craft tools; worth connecting.' },
];

let toastTimer;
function showXpToast(label) {
  const toast = byId('xpToast');
  if (!toast) return;
  clearTimeout(toastTimer);
  toast.textContent = label;
  toast.classList.remove('hidden');
  toastTimer = setTimeout(() => toast.classList.add('hidden'), 2200);
}

window.addEventListener('DOMContentLoaded', async () => {
  const tabs = setupViewTabs();
  const audio = createAudioController();
  let combo = 1;
  let currentInbox = [];

  const muteBtn = byId('muteAudioBtn');
  if (muteBtn) {
    muteBtn.textContent = audio.isMuted() ? 'SFX Off' : 'SFX On';
    muteBtn.addEventListener('click', () => {
      const m = audio.toggleMute();
      muteBtn.textContent = m ? 'SFX Off' : 'SFX On';
      if (!m) audio.playChime('chime');
    });
  }

  const mapCtrl = byId('realmMap')
    ? createRealmMap(byId('realmMap'), (_region, tab) => { audio.playChime('chime'); tabs.activate(tab); })
    : null;
  for (const b of document.querySelectorAll('[data-tab-target]')) {
    b.addEventListener('click', () => {
      const target = b.getAttribute('data-tab-target');
      if (mapCtrl && target && target !== 'all') mapCtrl.setFocus(target);
    });
  }

  async function refreshAll() {
    const [hudR, gameR, questsR, guidesR, radarR] = await Promise.allSettled([
      getJson('/api/state'),
      getJson('/api/game/state'),
      getJson('/api/game/quests'),
      getJson('/api/game/guides'),
      getJson('/api/game/radar'),
    ]);
    const hud = hudR.status === 'fulfilled' ? hudR.value : null;
    const game = gameR.status === 'fulfilled' ? gameR.value : null;
    if (hud) {
      renderHealthSummary(hud);
      renderAlliesTable(hud.allies?.suggestions || []);
      currentInbox = hud.inbox?.threads || [];
      renderInboxTable(currentInbox, (_thr, _idx) => {
        combo = Math.min(5, combo + 1);
        const cb = byId('comboBadge');
        if (cb) cb.textContent = `Combo ${combo}x`;
        audio.playChime();
      });
      renderCompassAndLog(hud);
    } else {
      getJson('/api/post-log').then((p) => {
        const sum = byId('postLogSummary');
        if (sum && p?.summary) sum.textContent = `${p.summary.posts} Posts | ${p.summary.rareDrops} Rare Drops`;
        const rows = byId('postLogRows');
        if (rows) {
          clearNode(rows);
          for (const item of p?.entries || []) {
            rows.appendChild(el('tr', {},
              el('td', { className: 'mono', textContent: item.time }),
              el('td', { textContent: item.title }),
              el('td', { textContent: item.pillar }),
              el('td', { className: 'mono', textContent: `${item.impressions} / ${item.comments} / ${item.reactions}` }),
            ));
          }
        }
      }).catch(() => {});
    }
    if (game) {
      renderHeroHeader(game);
      if (mapCtrl) mapCtrl.setState(game);
      const lightPill = byId('realmLightPill');
      if (lightPill) lightPill.textContent = `Light: ${game.realmLightPct ?? 0}%`;
    }
    if (questsR.status === 'fulfilled') renderQuests(questsR.value);
    if (radarR.status === 'fulfilled') renderRadar(radarR.value);
    if (guidesR.status === 'fulfilled') renderGuides(guidesR.value.guides || [], new Set(game?.guidesDone || []));
    if (guidesR.status === 'fulfilled') renderHosts(guidesR.value.hosts || []);
  }

  function renderQuests(board) {
    const box = byId('dailyQuestsList');
    if (!box) return;
    clearNode(box);
    box.appendChild(el('div', { className: 'muted', textContent: board.nextBestMove || '' }));
    for (const q of board.quests || []) {
      const btn = q.claimed
        ? el('span', { className: 'badge', textContent: 'Claimed' })
        : el('button', {
            className: 'btn-secondary',
            type: 'button',
            disabled: !q.complete,
            textContent: q.complete ? 'Claim +40 XP' : `${q.progress}/${q.target}`,
            onClick: async () => {
              btn.disabled = true;
              try {
                await postJson('/api/game/act', { action: 'claim_quest', questId: q.id });
                audio.playChime('chest');
                showXpToast('+40 XP Quest!');
                refreshAll().catch(() => {});
              } catch (err) {
                btn.disabled = false;
                showUiError('radarTierBadge', err);
                showUiError('healthWarning', err);
              }
            },
          });
      box.appendChild(el('div', { className: 'panel-head' }, el('span', { textContent: `${q.title}: ${q.description}` }), btn));
    }
  }

  function renderRadar(radar) {
    const tier = byId('radarTierBadge');
    if (tier) tier.textContent = `${radar.tier || 'Spark'} (${radar.overall ?? 0}/100)`;
    const bars = byId('topVoiceBars');
    if (!bars) return;
    clearNode(bars);
    for (const p of radar.pillars || []) {
      bars.appendChild(renderScoreRow(p.name, p.score));
    }
  }

  function renderGuides(guides, doneSet) {
    const box = byId('codexGuidesList');
    if (!box) return;
    clearNode(box);
    for (const g of guides) {
      const done = doneSet.has(g.id);
      const btn = el('button', {
        className: done ? 'badge' : 'btn-secondary',
        type: 'button',
        disabled: done,
        textContent: done ? 'Completed' : 'Complete Guide (+25 XP)',
        onClick: async () => {
          btn.disabled = true;
          try {
            await postJson('/api/game/act', { action: 'complete_guide', guideId: g.id });
            audio.playChime('chest');
            showXpToast('+25 XP Codex!');
            refreshAll().catch(() => {});
          } catch (err) {
            btn.disabled = false;
            showUiError('radarTierBadge', err);
            showUiError('healthWarning', err);
          }
        },
      });
      box.appendChild(el('div', { className: 'stat' },
        el('div', { className: 'panel-head' }, el('strong', { textContent: `${g.title} (${g.readSeconds}s)` }), btn),
        el('div', { className: 'muted', textContent: `${g.summary} Key takeaway: ${g.takeaway}` }),
      ));
    }
  }

  function makeCopyButton(label, text) {
    const btn = el('button', {
      className: 'btn-secondary',
      type: 'button',
      textContent: label,
      onClick: async () => {
        if (!navigator.clipboard?.writeText || !text) {
          btn.textContent = 'Copy Manually';
          setTimeout(() => { btn.textContent = label; }, 1500);
          return;
        }
        try {
          await navigator.clipboard.writeText(text);
          btn.textContent = 'Copied';
          setTimeout(() => { btn.textContent = label; }, 1500);
        } catch {
          btn.textContent = 'Copy Failed';
          setTimeout(() => { btn.textContent = label; }, 1500);
        }
      },
    });
    return btn;
  }

  function renderHosts(hosts) {
    const grid = byId('hostRecipesGrid');
    if (!grid) return;
    clearNode(grid);
    for (const h of hosts) {
      const cfg = h.stdioConfig || h.remoteConfig || h.deeplink || '';
      const cli = h.stdioCli || h.remoteCli || '';
      const card = el('div', { className: 'stat' },
        el('div', { className: 'panel-head' }, el('strong', { textContent: `${h.name}${h.configPath ? ` (${h.configPath})` : ''}` }), makeCopyButton('Copy Config', cfg)),
        el('div', { className: 'muted', textContent: h.stdioStep || 'Requires LINKEN_HELPER_CMD or Linken App LINKEN_HOST for live calls (see docs/setup-hosts.md).' }),
        el('pre', { className: 'code-box', textContent: cfg }),
      );
      if (cli) {
        card.appendChild(el('div', { className: 'panel-head' }, el('span', { className: 'muted', textContent: 'CLI Command' }), makeCopyButton('Copy CLI', cli)));
        card.appendChild(el('pre', { className: 'code-box', textContent: cli }));
      }
      card.appendChild(el('div', { className: 'muted', textContent: 'Live LinkedIn calls require LINKEN_HELPER_CMD or Linken App LINKEN_HOST.' }));
      grid.appendChild(card);
    }
  }

  // Static Conversation Quest cards in Bridge of Allies
  const cardsRow = byId('questCardsRow');
  if (cardsRow) {
    clearNode(cardsRow);
    for (const card of ALLY_CARDS) {
      cardsRow.appendChild(el('div', { className: 'stat' },
        el('strong', { textContent: card.title }),
        el('div', { className: 'muted', textContent: card.opener }),
      ));
    }
  }

  // Static Sparring drill buttons
  const sparBar = byId('sparEncounterBar');
  if (sparBar) {
    clearNode(sparBar);
    for (const drill of SPAR_DRILLS) {
      sparBar.appendChild(el('button', {
        className: 'btn-secondary',
        type: 'button',
        textContent: drill.label,
        onClick: () => {
          byId('commentText').value = drill.text;
          byId('knownFacts').value = drill.facts || '';
          const portrait = byId('bossPortraitImg');
          if (portrait) portrait.src = `/assets/art/${drill.portrait}`;
          if (byId('trollMoves')) clearNode(byId('trollMoves'));
          if (byId('bossHpVal')) byId('bossHpVal').textContent = '100';
          if (byId('bossHpBar')) byId('bossHpBar').style.width = '100%';
          if (byId('trollArchetype')) byId('trollArchetype').textContent = drill.label;
        },
      }));
    }
  }

  byId('heroClassSelect')?.addEventListener('change', async (e) => {
    try {
      const updated = await postJson('/api/game/act', { action: 'set_class', heroClass: e.target.value });
      renderHeroHeader(updated);
      audio.playChime('chime');
      showXpToast(updated?.hero?.className || 'Class Updated');
      refreshAll().catch(() => {});
    } catch (err) {
      const warn = byId('healthWarning');
      if (warn) warn.textContent = err instanceof Error ? err.message : 'Class update failed.';
    }
  });

  byId('runPostBtn')?.addEventListener('click', async () => {
    try {
      const res = await postJson('/api/analyze-post', { text: byId('postText').value, goal: byId('postGoal').value });
      const badge = byId('postVerdict');
      badge.textContent = `${res.verdict} (${res.score})`;
      badge.className = badgeClass(res.verdict === 'ready' ? 'ok' : res.verdict === 'tighten' ? 'warn' : 'danger');
      const bars = byId('postBars');
      clearNode(bars);
      bars.appendChild(renderScoreRow('Human Voice', res.breakdown.humanVoice));
      bars.appendChild(renderScoreRow('Dry Wit', res.breakdown.witAndDryness));
      bars.appendChild(renderScoreRow('Discussion', res.breakdown.resonanceAndDiscussion));
      if (res.breakdown.missionAlignment !== null) bars.appendChild(renderScoreRow('Mission Fit', res.breakdown.missionAlignment));
      if (res.dwellAndSaves) bars.appendChild(renderScoreRow(`Dwell (${res.dwellAndSaves.band})`, res.dwellAndSaves.score));
      const hl = byId('postHighlights');
      clearNode(hl);
      for (const h of res.highlights || []) hl.appendChild(el('span', { className: 'hl-chip', textContent: `${h.kind}: ${h.phrase}` }));
      byId('postTips').textContent = (res.suggestions || []).join(' | ') || 'Clean voice: ready for the Publish Gate.';
      if (res.verdict === 'ready') {
        audio.playChime('chest');
        showXpToast('+15 XP Beacon!');
        mapCtrl?.setFocus('forge');
        refreshAll().catch(() => {});
      }
    } catch (err) {
      const badge = byId('postVerdict');
      if (badge) { badge.textContent = 'Error'; badge.className = badgeClass('danger'); }
      clearNode(byId('postBars'));
      clearNode(byId('postHighlights'));
      showUiError('postTips', err);
    }
  });

  byId('hookshotBtn')?.addEventListener('click', async () => {
    try {
      const out = await postJson('/api/hookshot', { text: byId('postText').value });
      if (out.urls.length > 0) byId('postText').value = out.cleanedText;
      const pre = byId('hookshotOut');
      pre.textContent = out.firstComment || 'No external URLs found.';
      pre.classList.remove('hidden');
    } catch (err) {
      showUiError('hookshotOut', err);
    }
  });

  byId('rehearsalBtn')?.addEventListener('click', async () => {
    try {
      const out = await postJson('/api/practice-dispatch', { action: 'post_publish', text: byId('postText').value });
      const pre = byId('rehearsalOut');
      pre.textContent = JSON.stringify(out, null, 2);
      pre.classList.remove('hidden');
    } catch (err) {
      showUiError('rehearsalOut', err);
    }
  });

  byId('runCommentBtn')?.addEventListener('click', async () => {
    try {
      const facts = byId('knownFacts').value.split(',').map((s) => s.trim()).filter(Boolean);
      const res = await postJson('/api/analyze-comment', { comment: byId('commentText').value, knownFacts: facts });
      const tc = res.trollCombat;
      if (tc.bossPortrait) byId('bossPortraitImg').src = `/assets/art/${tc.bossPortrait}`;
      byId('trollArchetype').textContent = tc.archetypeName;
      const riskEl = byId('commentRisk');
      riskEl.textContent = res.factCheck.assessment;
      riskEl.className = badgeClass(riskBadgeLevel(res.factCheck.assessment));
      let hp = tc.bossHp;
      byId('bossHpVal').textContent = String(hp);
      byId('bossHpBar').style.width = `${hp}%`;
      renderCommentGuidance(res);
      let settled = hp <= 0;
      const movesBox = byId('trollMoves');
      clearNode(movesBox);
      const setMovesDisabled = (disabled) => {
        for (const b of movesBox.querySelectorAll('button')) b.disabled = disabled;
      };
      for (const m of tc.moves) {
        movesBox.appendChild(el('button', {
          className: m.trap ? 'btn-danger' : 'btn-secondary',
          type: 'button',
          disabled: settled,
          textContent: `${m.label} (${m.hpDelta} HP)`,
          onClick: async () => {
            if (settled) return;
            try {
              hp = Math.max(m.trap ? 1 : 0, hp + m.hpDelta);
              byId('bossHpVal').textContent = String(hp);
              byId('bossHpBar').style.width = `${hp}%`;
              byId('trollReply').value = m.reply;
              byId('commentOut').textContent = m.note;
              const portrait = byId('bossPortraitImg');
              if (portrait && !m.trap) {
                portrait.classList.remove('boss-hit');
                void portrait.offsetWidth;
                portrait.classList.add('boss-hit');
              }
              if (!m.trap && hp === 0) {
                settled = true;
                setMovesDisabled(true);
              }
              if (m.trap || hp === 0) {
                await postJson('/api/game/act', { action: m.trap ? 'bait_trap' : 'spar_win', detail: m.id });
                audio.playChime(m.trap ? 'warn' : 'chest');
                showXpToast(m.trap ? '-1 Heart!' : '+20 XP Victory!');
                refreshAll().catch(() => {});
              } else {
                audio.playChime('hit');
              }
            } catch (err) {
              showUiError('commentOut', err);
            }
          },
        }));
      }
    } catch (err) {
      showUiError('commentOut', err);
    }
  });

  byId('copyReplyBtn')?.addEventListener('click', () => {
    try { navigator.clipboard?.writeText(byId('trollReply').value); } catch (err) { showUiError('commentOut', err); }
  });

  byId('dryReplyBtn')?.addEventListener('click', async () => {
    try {
      const out = await postJson('/api/practice-dispatch', { action: 'comment_create', text: byId('trollReply').value });
      byId('commentOut').textContent = JSON.stringify(out);
    } catch (err) {
      showUiError('commentOut', err);
    }
  });

  byId('logSaveBtn')?.addEventListener('click', async () => {
    const logBtn = byId('logSaveBtn');
    if (logBtn) logBtn.disabled = true;
    try {
      const fallbackPillar = byId('compassList')?.firstChild?.textContent || 'Build Proof';
      const saved = await postJson('/api/game/act', {
        action: 'log_outcome',
        title: byId('logTitle').value || 'Field Note',
        pillar: byId('logPillar').value || fallbackPillar,
        impressions: parseCountInput(byId('logImpr').value, 'Views'),
        comments: parseCountInput(byId('logComm').value, 'Comments'),
        reactions: parseCountInput(byId('logReact').value, 'Likes'),
      });
      if (saved?.summary && byId('postLogSummary')) {
        byId('postLogSummary').textContent = `${saved.summary.posts} Posts | ${saved.summary.rareDrops} Rare Drops`;
      }
      const rare = Boolean(saved?.outcome?.rareDrop);
      audio.playChime(rare ? 'chest' : 'chime');
      showXpToast(rare ? '+40 XP Rare Drop!' : '+20 XP Logged!');
      refreshAll().catch(() => {});
    } catch (err) {
      showUiError('postLogSummary', err);
    } finally {
      if (logBtn) logBtn.disabled = false;
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const dungeonPanel = document.querySelector('[data-tab-panel="dungeon"]');
    if (!dungeonPanel || dungeonPanel.classList.contains('hidden')) return;
    const target = e.target;
    const tag = (target && target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable || currentInbox.length === 0) return;
    const key = e.key.toLowerCase();
    if (key === 'r' || key === 's' || key === 'x' || key === 'd') {
      combo = key === 's' ? 1 : Math.min(5, combo + 1);
      const cb = byId('comboBadge');
      if (cb) cb.textContent = `Combo ${combo}x`;
      audio.playChime();
    }
  });

  await refreshAll().catch(() => { /* initial empty state stays intact */ });
});
