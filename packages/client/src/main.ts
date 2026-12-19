// App shell: menus, the fixed-rate game loop, saving, and wiring input,
// rendering and sound together.

import { createGame, step, MAX_LEVEL, FINAL_LEVEL, isEndless, endlessGame, endlessRound, SLO_MO, SLO_MO_COLORS, currentLevel, bugsToGo, TICKS_PER_SECOND, BOARD_WIDTH, type GameEvent, type GameState, type Action } from '@bug-pop/engine';
import './style.css';
import { AudioManager } from './audio';
import { InputManager, type InputFrame, type Nav } from './input';
import { computeLayout, powerIconRect, LEAVE_MS, ARRIVE_MS, SWEEP_MS, FLOAT_MS, diagram, loadBubbleFont, render, thumbnail, type Layout, type Leaver, type Sweep, type Float } from './render';
import { activeMatch, fetchAccount, loginUrl, logout, personalizedAds, shownName, supporterBadge, wantsAds, type AccountStatus } from './account';
import { setAdSlot, type AdsConfig } from './ads';
import { httpCloud, makeRecord, newest, noCloud, recordState, timeAgo, type CloudSave, type SaveRecord } from './cloud';
import { frameCells, inSeason, inWindow, lookChoices, loadSprites, powerName, seasonKey, testSkin, type SiteLook, type Skin } from './skin';
import { isLayout, LAYOUTS, renderButtons, renderPreview } from './layouts';
import { cleanUpdateMarker, decline, shouldOffer, updateNow, versionLabel } from './update';
import { adoptSave, clearGame, loadGame, loadRecord, loadSettings, saveOwner, saveRecord, setPlayer, requestPersistence, saveGame, saveSettings, type Settings, type Motion, loadProgress, recordBeaten, sliderMax, mergeProgress, settingsChangedAt, lookNoticeSeen, markLookNotice } from './storage';
import { Coach, createTutorialGame, markTutorialSeen, tutorialSeen, type Device } from './tutorial';
import { scanRoom } from './scan';
import { Versus, initSetupForm, lastHumansOnly, lastOnline, readSetup, refreshSetupForm, rememberHumansOnly, rememberOnline, type ResultPerson } from './versus';
import { RoomScreen, guestNameOptions } from './rooms';
import { Friends, friendButtons, type FriendRow } from './friends';
import qrcode from 'qrcode-generator';
import { applySynced, httpSync, noSync, pickSynced, syncedDiffer, type Sync } from './sync';

// 'ending': the game is decided and the board stays on screen for a dramatic pause.
// 'versusSetup' / 'versus': multiplayer on one device (src/versus.ts runs the match itself).
type Mode = 'title' | 'menu' | 'setup' | 'versusSetup' | 'versus' | 'room' | 'settings' | 'help' | 'tutorialOffer' | 'tutorialDone' | 'offer' | 'choose' | 'update' | 'playing' | 'paused' | 'ending' | 'result';
/**
 * config.json, written by each deployment (the open-source build ships one with just a skin):
 *   skin     skin.json to load
 *   api      game server base (turns on cloud save)
 *   privacy  link for the title page's Privacy link
 *   terms    link for the title page's Terms link
 *   ads      { preview: true } shows an outlined, empty ad space on the title page;
 *            { script: "..." } loads the deployment's own ad code (see src/ads.ts)
 *   logo     { wide, stacked? } logo pictures for the title page (stacked one on phones)
 *   home     { url, name, icon? } the publisher's site, linked from the title page
 *   looks    [{ id, name, skin, season? }] extra looks offered in Settings, e.g. seasonal ones
 *            (season { from: 'MM-DD', to: 'MM-DD' }; they are only listed while in season)
 *   allLooks true lists every look in Settings whatever the date (for testing on staging)
 *   testLook true lists the plain "Test pattern" look in Settings (dev and staging sites;
 *            production leaves it out, so players never see it, Mike 2026-11-26)
 *   play     online versus server (WebSocket address, may be relative like "/api/play"); without it
 *            the Multiplayer screen has no online play
 */
type SiteConfig = {
  skin?: string; api?: string; privacy?: string; terms?: string; ads?: AdsConfig;
  /** Logo pictures for the title page (paths relative to the page). Without them the title is plain text. */
  logo?: { wide: string; stacked?: string };
  /** The publisher's site, linked from the title page, with an optional small icon. */
  home?: { url: string; name: string; icon?: string };
  /** Extra looks for the Settings picker (see SiteLook in skin.ts). */
  looks?: SiteLook[];
  /** List every look whatever the season (a staging site, so all of them can be checked). */
  allLooks?: boolean;
  /** List the plain "Test pattern" look in Settings (a dev or staging site). */
  testLook?: boolean;
  /** Online versus: the relay's WebSocket address (see packages/relay, or the hosted server). */
  play?: string;
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const TICK_MS = 1000 / TICKS_PER_SECOND;
const AUTO_NEXT_MS = 2500;
// Dramatic pause between the last bug popping (or the board filling) and the result card.
// Long enough for the last bugs' exit animation (LEAVE_MS, 1.1 s) to finish and a beat of
// silence after it, short enough not to feel stuck. Competitive modes use the same pause
// before their win/lose card.
const FINISH_PAUSE_MS = 1800;
/** After a clean sweep the pause before the card runs this much longer, so the fireworks finish. */
const SWEEP_EXTRA_MS = 1000;

/** A deployment can drop a config.json next to the page to pick a skin and a server. */
async function loadConfig(): Promise<SiteConfig> {
  try {
    const res = await fetch('config.json', { cache: 'no-cache' });
    return res.ok ? ((await res.json()) as SiteConfig) : {};
  } catch {
    return {};
  }
}

async function loadSkin(cfg: SiteConfig): Promise<Skin> {
  const look = loadSettings().look;
  // The test pattern on purpose only where the site offers it; elsewhere it is just the fallback.
  if (cfg.testLook && (look === 'test' || new URLSearchParams(location.search).get('skin') === 'test')) return testSkin;
  // A picked look that is in season; if its files fail to load, fall back to the site's own skin.
  const picked = lookChoices(cfg.looks, new Date(), cfg.allLooks).find(l => l.id === look);
  if (picked) {
    const skin = await fetchSkin(picked.skin);
    if (skin !== testSkin) return skin;
  }
  return fetchSkin(cfg.skin);
}

async function fetchSkin(path: string | undefined): Promise<Skin> {
  try {
    if (!path) return testSkin;
    const skinUrl = new URL(path, location.href);
    const skin = (await (await fetch(skinUrl)).json()) as Skin;
    // Sound and music paths in skin.json are relative to the skin file.
    const rel = (p: string) => new URL(p, skinUrl).href;
    if (skin.sounds) for (const k of Object.keys(skin.sounds) as (keyof NonNullable<Skin['sounds']>)[]) skin.sounds[k] = rel(skin.sounds[k]!);
    if (skin.music) skin.music = skin.music.map(rel);
    if (skin.titleMusic) skin.titleMusic = rel(skin.titleMusic);
    if (skin.board?.inside) skin.board.inside = rel(skin.board.inside);
    if (skin.board?.frame) skin.board.frame = rel(skin.board.frame);
    if (skin.title?.background) skin.title.background = rel(skin.title.background);
    if (skin.sprites) {
      skin.sprites.bug = skin.sprites.bug.map(rel);
      skin.sprites.half = skin.sprites.half.map(rel);
      if (skin.sprites.bugAlt) skin.sprites.bugAlt = skin.sprites.bugAlt.map(rel);
    }
    for (const p of Object.values(skin.powerUps ?? {})) if (p?.sprite) p.sprite = rel(p.sprite);
    if (skin.meter) for (const k of ['notch', 'notchFull', 'socket'] as const) { const v = skin.meter[k]; if (v) skin.meter[k] = rel(v); }
    return skin.pieces?.length >= 5 ? skin : testSkin;
  } catch {
    return testSkin;
  }
}

const unfinished = (s: GameState | null): s is GameState => !!s && s.phase !== 'won' && s.phase !== 'lost';

async function main() {
  const cfg = await loadConfig();
  // No server configured (the open-source build): cloud save is simply off.
  const cloud: CloudSave = cfg.api ? httpCloud(cfg.api) : noCloud;
  const sync: Sync = cfg.api ? httpSync(cfg.api) : noSync;
  const signIn = cloud.check(); // runs while the skin loads
  // 'unavailable' until the server answers, which also means no ad yet (see wantsAds).
  let account: AccountStatus = { kind: cfg.api ? 'unavailable' : 'off' };
  const accountCheck = fetchAccount(cfg.api).then((a) => { account = a; }); // also runs while the skin loads
  const loaded = await loadSkin(cfg);
  // A skin's own season window is checked too, except on a testing site that lists every look (allLooks).
  const skin = cfg.allLooks || inSeason(loaded) ? loaded : testSkin;
  const images = await loadSprites(skin);
  let leavers: Leaver[] = [];
  /** Endless: cells whose new bug is crawling in, and when it set off. */
  let arrivals = new Map<number, number>();
  let matchedBugs: Leaver[] = [];
  let sweep: Sweep | null = null; // a clean sweep being celebrated
  loadBubbleFont(); // the pop-ups' font (28 KB), fetched in the background well before the first combo
  let floats: Float[] = []; // chain-bonus numbers rising off the board
  // The guided first level, while it runs. Its game lives in `state` like any other, but it is
  // never saved, uploaded or counted as progress, and the player's real save is reloaded after.
  let coach: Coach | null = null;
  let device: Device = 'keyboard';
  const canvas = $<HTMLCanvasElement>('board');
  const ctx = canvas.getContext('2d')!;
  const touchBar = $('touch');
  const input = new InputManager();
  const audio = new AudioManager(skin);
  let settings: Settings = loadSettings();
  // A seasonal look whose season has ended (or a look the site no longer offers) goes back to the default.
  const looks = lookChoices(cfg.looks, new Date(), cfg.allLooks);
  // So does Test pattern on a site that does not offer it (production).
  if (settings.look !== 'site' && !(settings.look === 'test' && cfg.testLook) && !looks.some(l => l.id === settings.look)) {
    settings.look = 'site';
    saveSettings(settings);
  }
  let state: GameState | null = loadGame();
  let mode: Mode = 'menu';
  let layout: Layout = computeLayout(1, 1, 0);
  let pendingActions: Action[] = [];
  // Animations: the player's choice, or on Automatic, Calm when the device asks for reduced motion.
  const deviceCalm = matchMedia('(prefers-reduced-motion: reduce)');
  const motion = (): Motion => (settings.motion !== 'auto' ? settings.motion : deviceCalm.matches ? 'calm' : 'full');

  requestPersistence();
  cleanUpdateMarker();
  // Read-only handle for debugging and automated browser tests.
  Object.defineProperty(window, 'bugpop', { value: { get state() { return state; }, get mode() { return mode; }, get cell() { return layout.cell; }, get tutorial() { return coach?.step ?? null; } } });
  audio.soundOn = settings.sound;
  audio.musicOn = settings.music;

  // ---- Power-ups: the icon is drawn on the canvas; an invisible button over it takes taps and clicks ----
  const powerBtn = $<HTMLButtonElement>('powerBtn');
  const placePowerBtn = () => {
    const r = powerIconRect(layout);
    Object.assign(powerBtn.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.size}px`, height: `${r.size}px` });
  };
  input.attachTouchButtons($('powerWrap'));

  // ---- Sizing ----
  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.round(rect.width * devicePixelRatio);
    canvas.height = Math.round(rect.height * devicePixelRatio);
    ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
    layout = computeLayout(rect.width, rect.height, 0, frameCells(skin));
    if (coach) placeCoach(); // the tutorial banner follows the board
    placePowerBtn();
  };
  new ResizeObserver(resize).observe(canvas);
  resize();

  // ---- Touch controls appear once the device shows it is touch-first ----
  const topBar = $('topBar');
  let touchOn = false;
  // The pause button only shows during play; menus have their own buttons.
  const pauseOnTop = () => LAYOUTS[settings.touchLayout].pauseOnTop;
  // With touch, the layout decides whether Pause sits on top or in the button row. With a keyboard,
  // mouse or gamepad there is no button row, so Pause always sits on top (Esc / P still work).
  const pauseShownOnTop = () => mode === 'playing' && (!touchOn || pauseOnTop());
  // While a game is on screen the bar keeps its space even when Pause can't be used (the pause
  // before the result card, the card itself), so the board doesn't jump when it disappears.
  const gameOnScreen = () => mode === 'playing' || mode === 'ending' || mode === 'result' || mode === 'paused';
  const updateTopBar = () => {
    topBar.hidden = !(gameOnScreen() && (!touchOn || pauseOnTop()));
    topBar.classList.toggle('idle', !pauseShownOnTop());
  };
  const showTouch = (on: boolean) => { touchOn = on; touchBar.hidden = !on; updateTopBar(); };
  // Build the button row from the chosen layout. New buttons need their input handlers again.
  if (!isLayout(settings.touchLayout)) settings.touchLayout = 'edges';
  const applyLayout = () => {
    renderButtons(touchBar, settings.touchLayout);
    input.attachTouchButtons(touchBar);
    renderPreview($('layoutPreview'), settings.touchLayout);
  };
  showTouch(matchMedia('(pointer: coarse)').matches);
  input.onDevice = kind => {
    if (kind === 'touch') showTouch(true); else if (kind === 'keyboard' || kind === 'gamepad') showTouch(false);
    // The tutorial's words follow whatever the player is using right now.
    if (device !== kind) { device = kind; coach?.show(device); }
  };
  if (touchOn) device = 'touch';
  window.addEventListener('touchstart', () => showTouch(true), { passive: true });
  applyLayout();
  input.attachTouchButtons(topBar);
  input.attachSwipe(canvas, () => layout.cell);

  // Touch players get a reminder of the gestures over the board for their first few
  // games. The game waits while it is up; the first touch anywhere dismisses it
  // (and is swallowed, so it doesn't also turn or move the piece).
  const hint = $('touchHint');
  let hintUp = false;
  const HINT_KEY = 'bugpop.touchHints.v1';
  const showHint = () => {
    let shown = 0;
    try { shown = Number(localStorage.getItem(HINT_KEY)) || 0; } catch { /* private mode */ }
    if (touchBar.hidden || shown >= 3) return;
    try { localStorage.setItem(HINT_KEY, String(shown + 1)); } catch { /* ignore */ }
    hint.classList.remove('fade');
    hint.hidden = false;
    hintUp = true;
    const hide = (e: Event) => {
      e.stopPropagation();
      e.preventDefault();
      window.removeEventListener('pointerdown', hide, true);
      hintUp = false;
      pendingActions.push(...input.reset());
      hint.classList.add('fade');
      setTimeout(() => { hint.hidden = true; }, 400);
    };
    window.addEventListener('pointerdown', hide, true);
  };
  input.attachMouse(canvas, clientX => {
    const rect = canvas.getBoundingClientRect();
    const col = Math.floor((clientX - rect.left - layout.boardX) / layout.cell);
    return col >= -2 && col <= BOARD_WIDTH + 1 ? Math.max(0, Math.min(BOARD_WIDTH - 1, col)) : null;
  });

  // Audio may only start from a user gesture.
  // The menus have their own title music. Browsers only allow sound after the first tap or
  // key press, so it starts then if a menu is showing.
  const titleScreens: Mode[] = ['title', 'menu', 'setup', 'versusSetup', 'settings', 'help', 'tutorialOffer', 'offer'];
  const unlock = () => { audio.unlock(); if (titleScreens.includes(mode)) audio.title(true); };
  window.addEventListener('pointerdown', unlock);
  window.addEventListener('keydown', unlock);

  // ---- Screens ----
  const overlays = { title: $('title'), menu: $('menu'), setup: $('setup'), versusSetup: $('versusSetup'), room: $('roomScreen'), vsCard: $('vsCard'), settings: $('settingsScreen'), help: $('helpScreen'), tutorialOffer: $('tutorialOffer'), tutorialDone: $('tutorialDone'), offer: $('offer'), choose: $('choose'), update: $('update'), paused: $('paused'), result: $('result') };
  // A skin may paint its own picture behind the title page and the menu screens (CSS: html.has-art).
  if (skin.title?.background) {
    document.documentElement.style.setProperty('--title-bg', `url(${JSON.stringify(skin.title.background)})`);
    document.documentElement.classList.add('has-art');
  }
  // Ads show on the title page and on Choose a game only, never elsewhere, and only if this player may see them.
  const refreshAds = () => {
    const want = wantsAds(!!cfg.ads, account), personalized = personalizedAds(account);
    // Anyone not signed in gets kid treatment: child-tagged, contextual ads (Mike, 2026-12-18).
    const child = account.kind !== 'signedIn';
    void setAdSlot($('adSlot'), cfg.ads, want && mode === 'title', personalized, child);
    void setAdSlot($('menuAdSlot'), cfg.ads, want && mode === 'menu', personalized, child);
  };
  let versus: Versus | null = null; // made once the screens exist (below)
  let rooms: RoomScreen | null = null;
  /** Choose a game's friends' rooms list: on while the menu shows (set up with the friends below). */
  let menuFriends: ((on: boolean) => void) | null = null;
  const show = (m: Mode) => {
    mode = m;
    menuFriends?.(m === 'menu');
    audio.title(titleScreens.includes(m));
    overlays.title.hidden = m !== 'title';
    overlays.menu.hidden = m !== 'menu';
    overlays.setup.hidden = m !== 'setup';
    overlays.versusSetup.hidden = m !== 'versusSetup';
    overlays.room.hidden = m !== 'room';
    // Leaving the room screen for anything but its own games leaves the room.
    if (m !== 'room' && m !== 'versus' && rooms?.open) rooms.close();
    // Versus owns its own board area and card; any other screen ends a match that is still on.
    if (m !== 'versus' && versus?.active) versus.stop();
    $('stage').hidden = m === 'versus';
    overlays.settings.hidden = m !== 'settings';
    overlays.help.hidden = m !== 'help';
    overlays.tutorialOffer.hidden = m !== 'tutorialOffer';
    overlays.tutorialDone.hidden = m !== 'tutorialDone';
    $('coach').hidden = !coach || m !== 'playing';
    overlays.offer.hidden = m !== 'offer';
    overlays.choose.hidden = m !== 'choose';
    overlays.update.hidden = m !== 'update';
    updateTopBar();
    overlays.paused.hidden = m !== 'paused';
    overlays.result.hidden = m !== 'result';
    input.capture = m === 'playing';
    const visible = Object.values(overlays).find(o => !o.hidden);
    visible?.querySelector<HTMLElement>('button[data-primary]:not([hidden])')?.focus({ preventScroll: true });
    refreshAds();
    if (m === 'menu' || m === 'setup') void refreshResume();
  };

  const save = () => { if (state && !coach && (mode === 'playing' || mode === 'paused')) saveGame(state); };
  /** Single player only: copy the game to the player's account so another device can pick it up. */
  // Only a game this account owns goes up: a game played before signing in (or by another account)
  // must never silently replace the account's game. reconcileSaves() settles that first.
  // The record is the local one, timestamp included, so both copies compare as the same game.
  const mySub = () => (account.kind === 'signedIn' ? account.me.sub : null);
  const upload = () => {
    const sub = mySub(), rec = loadRecord();
    if (state && !coach && rec && cloud.signedIn && sub && saveOwner() === sub) cloud.put(rec);
  };

  // ---- Settings form ----
  const level = $<HTMLInputElement>('level'), levelOut = $<HTMLOutputElement>('levelOut');
  const speed = $<HTMLSelectElement>('speed'), colors = $<HTMLSelectElement>('colors');
  const exitSel = $<HTMLSelectElement>('exit');
  const autoNext = $<HTMLInputElement>('autoNext');
  $('appVersion').textContent = versionLabel();
  const touchLayoutSel = $<HTMLSelectElement>('touchLayout');
  const motionSel = $<HTMLSelectElement>('motion');
  const powerUpsBox = $<HTMLInputElement>('powerUps');
  const shapes = $<HTMLInputElement>('shapes'), sound = $<HTMLInputElement>('sound'), music = $<HTMLInputElement>('music');
  // The Paused card has its own Sound effects and Music boxes; they mirror the two on the Settings screen.
  const pauseSound = $<HTMLInputElement>('pauseSound'), pauseMusic = $<HTMLInputElement>('pauseMusic');
  /** "Level 7", or "Endless round 3" in an Endless run. */
  const levelName = (s: GameState) => (endlessGame(s) ? `Endless round ${endlessRound(s)}` : `Level ${currentLevel(s)}`);
  /**
   * The slider reaches the first level not yet beaten at the chosen speed (1 to 20 are always open).
   * Once level 100 is beaten at that speed, one more notch past it starts Endless.
   */
  /** Slo-mo is offered only with 4 or 5 colors; with fewer it is hidden and a Slo-mo choice drops to Low. */
  const fitSpeeds = () => {
    const ok = Number(colors.value) >= SLO_MO_COLORS;
    const opt = $<HTMLOptionElement>('sloMo');
    opt.hidden = opt.disabled = !ok;
    if (!ok && Number(speed.value) === SLO_MO) speed.value = '0';
  };
  const fitSlider = () => {
    const sp = Number(speed.value) as Settings['speed'];
    const beaten = loadProgress().beaten[sp];
    const max = beaten >= FINAL_LEVEL ? FINAL_LEVEL + 1 : sliderMax(loadProgress(), sp, FINAL_LEVEL);
    level.max = String(max);
    if (Number(level.value) > max) level.value = String(max);
    levelOut.value = isEndless(Number(level.value)) ? 'Endless' : level.value;
  };
  const fillForm = () => {
    speed.value = String(settings.speed);
    fitSlider();
    level.value = String(settings.level);
    fitSlider();
    speed.value = String(settings.speed);
    colors.value = String(settings.colors);
    fitSpeeds();
    fitSlider();
    shapes.checked = settings.shapesOnPieces;
    autoNext.checked = settings.autoNext;
    touchLayoutSel.value = settings.touchLayout;
    motionSel.value = settings.motion;
    sound.checked = pauseSound.checked = settings.sound;
    music.checked = pauseMusic.checked = settings.music;
    exitSel.value = settings.exit;
    powerUpsBox.checked = settings.powerUps;
  };
  /** A signed-in player's game settings go to their account a moment after the last change. */
  let pushTimer = 0;
  const pushSettings = () => {
    clearTimeout(pushTimer);
    pushTimer = window.setTimeout(() => sync.pushSettings(pickSynced(settings)), 800);
  };
  const readForm = () => {
    const before = settings;
    fitSpeeds(); // the color count decides whether Slo-mo is on offer
    fitSlider(); // the speed may have changed, and with it how far the slider goes
    settings = {
      level: Number(level.value),
      speed: Number(speed.value) as Settings['speed'],
      colors: Number(colors.value),
      shapesOnPieces: shapes.checked,
      sound: sound.checked,
      music: music.checked,
      exit: exitSel.value as Settings['exit'],
      look: settings.look,
      autoNext: autoNext.checked,
      touchLayout: isLayout(touchLayoutSel.value) ? touchLayoutSel.value : 'edges',
      motion: (['auto', 'full', 'calm', 'off'] as const).find(m => m === motionSel.value) ?? 'auto',
      powerUps: powerUpsBox.checked,
    };
    if (touchBar.dataset.layout !== settings.touchLayout) applyLayout();
    audio.soundOn = settings.sound;
    audio.musicOn = settings.music;
    if (!settings.music) audio.stopMusic();
    audio.title(settings.music && titleScreens.includes(mode));
    saveSettings(settings);
    if (cloud.signedIn && syncedDiffer(before, settings)) pushSettings();
  };
  $('settings').addEventListener('input', readForm);
  $('setupForm').addEventListener('input', readForm);
  for (const [quick, main] of [[pauseSound, sound], [pauseMusic, music]] as const) {
    quick.addEventListener('input', () => { main.checked = quick.checked; readForm(); });
  }
  // Changing the look reloads the page; the game in progress is saved first.
  const look = $<HTMLSelectElement>('look');
  look.value = settings.look;
  const siteOption = look.querySelector('option[value="site"]')!;
  // The site's own skin is named by the skin it loaded, unless a picked look is showing instead.
  const siteName = settings.look === 'site' ? (skin === testSkin ? 'Default (test pattern)' : skin.name) : 'Default';
  siteOption.textContent = siteName;
  let prev: Element = siteOption;
  for (const l of looks) { const o = Object.assign(document.createElement('option'), { value: l.id, textContent: inWindow(l.season) ? l.name : `${l.name} (out of season)` }); prev.after(o); prev = o; }
  // Keep the order: Default, then the looks as config.json lists them, then Test pattern last,
  // and only on a site that offers it (dev and staging, not production).
  const testOption = look.querySelector('option[value="test"]')!;
  if (cfg.testLook) look.append(testOption);
  else testOption.remove();
  look.value = settings.look;
  look.addEventListener('change', () => { settings.look = look.value; saveSettings(settings); location.reload(); });

  // Once per season, the title page says that new looks are out for this time of year.
  const seasonal = looks.filter(l => l.season && inWindow(l.season)); // the note is about this season only
  const noticeKey = seasonal.length ? seasonKey(seasonal[0]!.season!) : '';
  const notice = $('lookNotice');
  if (noticeKey && !lookNoticeSeen(noticeKey) && !seasonal.some(l => l.id === settings.look)) {
    $('lookNoticeNames').textContent = seasonal.map(l => l.name).join(', ');
    notice.hidden = false;
    const done = () => { markLookNotice(noticeKey); notice.hidden = true; };
    $('lookNoticeTry').addEventListener('click', () => { done(); audio.play('select'); settingsFrom = mode; show('settings'); look.focus(); });
    $('lookNoticeLater').addEventListener('click', done);
  }
  fillForm();

  /** startScore carries the score over when moving on to the next level. */
  const newGame = (lvl = settings.level, startScore = 0) => {
    const seed = crypto.getRandomValues(new Uint32Array(1))[0]!;
    // The notch past level 100 is Endless: a run that starts as level 1 and climbs (Mike, 2026-11-19).
    const endless = isEndless(lvl);
    begin(createGame({ seed, level: endless ? 1 : Math.max(1, lvl), endless, speed: settings.speed, colors: settings.colors, startScore: endless ? 0 : startScore, powerUps: settings.powerUps }));
  };
  /**
   * The level after a cleared one, set up and saved the moment the level is won, so the run
   * (level and score) survives Main menu, closing the app or an update. Next level plays it.
   */
  let upNext: GameState | null = null;
  const prepareNext = (won: GameState) => {
    const seed = crypto.getRandomValues(new Uint32Array(1))[0]!;
    const { speed: spd, colors: cols } = won.config;
    // Power-ups carry on into the next level: the meter, and the one held (or used but not yet dropped).
    const p = won.power;
    const power = p ? { powerUps: true, startPower: { meter: p.meter, held: p.held ?? p.queued } } : {};
    upNext = createGame({ seed, level: Math.min(MAX_LEVEL, currentLevel(won) + 1), speed: spd, colors: cols, startScore: won.score, ...power });
    saveGame(upNext);
    const sub = mySub(), rec = loadRecord();
    if (rec && cloud.signedIn && sub && saveOwner() === sub) cloud.put(rec); // the run, everywhere
  };
  const playNext = () => {
    if (upNext && loadRecord() && loadGame()?.config.seed === upNext.config.seed) begin(upNext);
    else if (state) newGame(currentLevel(state) + 1, state.score); // the save was replaced, or level 100 was beaten: Endless
  };
  const begin = (s: GameState) => {
    upNext = null;
    state = s;
    input.reset(); // a fresh game starts with soft drop off
    pendingActions = [];
    arrivals = new Map();
    sweep = null;
    floats = [];
    saveGame(state);
    upload(); // the new game replaces the old save everywhere
    showHint();
    audio.play('select');
    audio.startMusic(true);
    show('playing');
  };

  const pause = (note = 'Your game is saved.') => {
    if (mode !== 'playing') return;
    pendingActions.push(...input.reset());
    $('pausedNote').textContent = coach ? 'Tutorial paused.' : note;
    save();
    upload();
    audio.pauseMusic();
    audio.play('pause');
    // The switches were last filled when the page loaded; Settings may have changed them since.
    pauseSound.checked = settings.sound;
    pauseMusic.checked = settings.music;
    show('paused');
  };

  // ---- New version check: before a game starts or resumes. Single player may skip it. ----
  let keepPlaying: (() => void) | null = null;
  let gateBack: Mode = 'menu'; // the screen the update card came up over
  const updateGate = async () => {
    if (!(await shouldOffer())) return;
    const back = mode;
    gateBack = back;
    show('update');
    await new Promise<void>(res => { keepPlaying = () => { decline(); show(back); res(); }; });
  };
  // The menus check too: a phone app left open for days would otherwise only learn of an update
  // when a game starts. Declining ("Keep playing this version") stops the nagging for that version.
  const menuModes: Mode[] = ['title', 'menu', 'setup'];
  const checkUpdateInMenus = async () => {
    if (!menuModes.includes(mode) || !(await shouldOffer()) || !menuModes.includes(mode)) return;
    await updateGate();
  };
  // Coming back to the app (Mike, 2026-11-22): check whenever it isn't in the middle of a round.
  // A single player game was paused and saved when the app went away, so updating reopens it
  // paused, right where it was. Not during the tutorial, a round, or an online match.
  let checking = false; // focus and visibilitychange often come together: one check at a time
  const checkUpdateOnReturn = async () => {
    const outsideRound = () => mode !== 'playing' && mode !== 'ending' && mode !== 'update' && !coach && !(mode === 'versus' && versus?.busy) && !rooms?.busy && mode !== 'room';
    if (checking || !outsideRound()) return;
    checking = true;
    try {
      if (await shouldOffer() && outsideRound()) await updateGate();
    } finally {
      checking = false;
    }
  };
  window.addEventListener('focus', () => void checkUpdateOnReturn());
  $('updateLater').addEventListener('click', () => keepPlaying?.());
  // ---- Where the player was, so a reload (an update, or by hand) comes back to it (Mike, 2026-11-22) ----
  // Kept for this tab only (sessionStorage), and only for a while: an old tab reopened days later starts fresh.
  // A single player game needs nothing here: it is saved, and opens paused where it was.
  const PLACE_KEY = 'bugpop.place.v1', PLACE_MS = 30 * 60_000;
  type Place = { mode: 'menu' | 'setup' | 'settings' | 'help' | 'versusSetup' | 'room'; tab: typeof tab; room: string | null; at: number };
  const rememberPlace = () => {
    // On the update card: the screen under it (about to start a game: back to its options).
    const here = mode === 'update' ? gateBack : mode;
    const inRoom = (here === 'room' || here === 'versus') && !!rooms?.open;
    const m = inRoom ? 'room' : here === 'versus' ? 'versusSetup' : here;
    const ok = m === 'menu' || m === 'setup' || m === 'settings' || m === 'help' || m === 'versusSetup' || m === 'room';
    try {
      if (!ok) sessionStorage.removeItem(PLACE_KEY);
      else sessionStorage.setItem(PLACE_KEY, JSON.stringify({ mode: m, tab, room: inRoom ? rooms!.code : null, at: Date.now() } satisfies Place));
    } catch { /* storage off: start fresh after a reload */ }
  };
  window.addEventListener('pagehide', rememberPlace);
  const takePlace = (): Place | null => {
    try {
      const p = JSON.parse(sessionStorage.getItem(PLACE_KEY) ?? 'null') as Place | null;
      sessionStorage.removeItem(PLACE_KEY);
      return p && typeof p.at === 'number' && Date.now() - p.at < PLACE_MS ? p : null;
    } catch { return null; }
  };
  /** Back where the player was. False if there is nowhere to go back to. */
  const backToPlace = (p: Place | null): boolean => {
    if (!p) return false;
    const online = !!versus?.canPlayOnline && account.kind !== 'signedOut';
    if (p.mode === 'room' || p.mode === 'versusSetup') {
      refreshSetupForm();
      pickTab(p.tab === 'local' || online ? p.tab : 'local');
      show('versusSetup');
      if (p.mode === 'room' && p.room && online) goOnline(p.room);
      return true;
    }
    if (p.mode === 'setup') setupFrom = 'menu';
    if (p.mode === 'settings' || p.mode === 'help') settingsFrom = 'menu';
    show(p.mode);
    return true;
  };

  $('updateNow').addEventListener('click', () => {
    if (unfinished(state) && !coach) { saveGame(state); upload(); } // reopens paused, right where it was
    void updateNow();
  });

  const resume = async () => {
    if (!state) return;
    audio.unlock();
    await updateGate();
    if (!state) return;
    audio.startMusic();
    show('playing');
  };

  const toMenu = () => {
    if (coach) endTutorial();
    save();
    audio.stopMusic();
    show('menu');
  };

  // ---- Single player: offer the newest saved game (this device's or the cloud's) ----
  let offered: SaveRecord | null = null;
  const showOffer = (rec: SaveRecord, s: GameState) => {
    offered = rec;
    const shot = $('offerShot');
    shot.replaceChildren(thumbnail(s, skin, images, settings.shapesOnPieces));
    const where = loadRecord()?.state === rec.state ? 'on this device' : `on your ${rec.device}`;
    $('offerText').textContent = `${levelName(s)}, ${bugsToGo(s)} bugs left, score ${s.score}. Saved ${where}, ${timeAgo(rec.savedAt)}.`;
    show('offer');
  };
  let offerBackTo: Mode = 'setup';
  const findSave = async (): Promise<SaveRecord | null> => {
    const local = loadRecord();
    const remote = await cloud.get();
    const best = newest(local, remote);
    if (best && unfinished(recordState(best))) return best;
    const other = best === local ? remote : local; // the newest was damaged or finished
    return other && unfinished(recordState(other)) ? other : null;
  };
  /**
   * Single player (Mike, 2026-11-19): a saved game is offered FIRST; the game options come only
   * after "Start a new game", and the old save stays until the new game actually starts.
   */
  let setupFrom: Mode = 'menu';
  const singlePlayer = async () => {
    audio.unlock();
    if (await reconcileSaves()) return; // a clash the server was too slow to show at start-up
    const rec = await findSave();
    const s = rec && recordState(rec);
    offerBackTo = 'menu';
    if (rec && s) showOffer(rec, s);
    else { setupFrom = 'menu'; show('setup'); }
  };
  /** Start on the options screen: only now is a new game made, replacing any saved one. */
  const startNew = async () => {
    audio.unlock();
    readForm();
    await updateGate();
    if (!tutorialSeen()) { markTutorialSeen(); show('tutorialOffer'); }
    else newGame();
  };

  // ---- The guided first level (src/tutorial.ts) ----
  const coachEl = $('coach');
  // The banner sits over the empty middle of the board, as wide as the board.
  const placeCoach = () => {
    coachEl.style.left = `${layout.boardX + (layout.cell * BOARD_WIDTH) / 2}px`;
    coachEl.style.top = `${layout.boardY + layout.cell * 4}px`;
    coachEl.style.width = `${Math.max(240, layout.cell * BOARD_WIDTH)}px`;
  };
  const startTutorial = () => {
    markTutorialSeen();
    coach = new Coach(coachEl, skin, images, settings.shapesOnPieces);
    state = createTutorialGame();
    input.reset();
    pendingActions = [];
    arrivals = new Map();
    sweep = null;
    floats = [];
    leavers = [];
    placeCoach();
    coach.show(device);
    audio.unlock();
    audio.play('select');
    audio.startMusic(true);
    show('playing');
  };
  /** Back to the player's own game (or none): the tutorial game is simply dropped. */
  const endTutorial = () => {
    coach = null;
    coachEl.hidden = true;
    state = loadGame();
  };
  $('tutorialYes').addEventListener('click', startTutorial);
  $('tutorialNo').addEventListener('click', () => newGame());
  $('helpTutorial').addEventListener('click', startTutorial);
  $('coachSkip').addEventListener('click', () => { audio.play('select'); toMenu(); });
  $('tutorialPlay').addEventListener('click', () => { endTutorial(); setupFrom = 'menu'; show('setup'); });
  $('tutorialMenu').addEventListener('click', () => { endTutorial(); audio.play('select'); show('menu'); });
  // The "Resume level N" tag on the Single player card, and the Start button's wording.
  const resumeTag = $('resumeTag'), startBtn = $('start');
  const refreshResume = async () => {
    const rec = await findSave();
    const s = rec && recordState(rec);
    resumeTag.hidden = !s;
    if (s) resumeTag.textContent = `Resume ${levelName(s)}`;
    startBtn.textContent = 'Start';
  };
  $('newGame').addEventListener('click', () => { audio.play('select'); void singlePlayer(); });
  // ---- Multiplayer on this device: you against the computer, two people, or the computer against itself ----
  // Friends (bug-pop-server only): lists read when signed in, used by rooms, result cards and the menu.
  const friends = cfg.api && cfg.play ? new Friends(cfg.api) : null;
  // The people on the result card showing now, so Add friend redraws when the lists change.
  let resultShown: { people: ResultPerson[]; into: HTMLElement } | null = null;
  const fillResult = () => {
    const r = resultShown;
    if (!r || !friends?.lists) return;
    r.into.replaceChildren(...r.people.flatMap(p => {
      const fid = p.fid ?? (p.g !== undefined && p.s !== undefined ? rooms?.fidAt(p.g, p.s) : undefined);
      const btns = fid ? friendButtons(friends, fid, { block: true, play: () => audio.play('select') }) : null;
      if (!btns) return [];
      const row = document.createElement('div');
      row.className = 'room-row';
      const b = document.createElement('b');
      b.textContent = friends.label(fid, p.name);
      row.append(b, btns);
      return [row];
    }));
    r.into.hidden = !r.into.childElementCount;
  };
  friends?.listen(() => { if (resultShown && !$('vsCard').hidden) fillResult(); });

  /**
   * A small card over whatever is showing (an invite, a friend add): `yes` with its label, and Not
   * now (or no second button). Closes on either; `done` runs after.
   */
  let noticeUp = false;
  const friendNotice = (text: string, yes: { label: string; run?: () => void }, no?: () => void) => {
    noticeUp = true;
    $('noticeText').textContent = text;
    const y = $<HTMLButtonElement>('noticeYes'), n = $<HTMLButtonElement>('noticeNo');
    y.textContent = yes.label;
    n.hidden = !no;
    const close = () => { $('notice').hidden = true; noticeUp = false; y.onclick = null; n.onclick = null; };
    y.onclick = () => { audio.play('select'); close(); yes.run?.(); };
    n.onclick = () => { audio.play('select'); close(); no?.(); };
    $('notice').hidden = false;
    y.focus({ preventScroll: true });
  };

  // ---- Friends' rooms on Choose a game, and the Friends screen (Mike, 2026-11-22) ----
  if (friends) {
    let poll = 0, drawing = 0;
    const node = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      if (text) e.textContent = text;
      return e;
    };
    const button = (text: string, run: () => void, cls = '') => {
      const b = node('button', cls, text);
      b.type = 'button';
      b.addEventListener('click', () => { audio.play('select'); run(); });
      return b;
    };
    /** "Ann", "Ann and Bo", "Ann, Bo and Cy", "Ann, Bo, Cy and 2 more" */
    const names = (xs: string[]) => xs.length <= 3 ? xs.join(', ').replace(/, ([^,]*)$/, ' and $1') : `${xs.slice(0, 3).join(', ')} and ${xs.length - 3} more`;
    const drawRooms = async () => {
      const box = $('friendRooms'), list = $('friendRoomList'), note = $('friendRoomsNote');
      const signedIn = account.kind === 'signedIn';
      box.hidden = !versus?.canPlayOnline || (account.kind !== 'signedIn' && account.kind !== 'signedOut');
      $('friendsOpen').hidden = !signedIn;
      if (!signedIn) { list.replaceChildren(); note.hidden = false; note.textContent = "Sign in to see your friends' rooms."; return; }
      const n = ++drawing;
      const rooms = await friends.rooms();
      if (n !== drawing || mode !== 'menu') return;
      list.replaceChildren(...(rooms ?? []).map(r => {
        const li = node('li');
        const info = node('div');
        info.append(node('span', 'who', names(r.friends)));
        const bits = [`${r.people} of ${r.max} people`, r.open ? `${r.open} open seat${r.open === 1 ? '' : 's'}` : '', r.tour ? 'tournament signing up' : ''].filter(Boolean);
        info.append(node('span', 'fine', bits.join(' \u00b7 ')));
        li.append(info, button('Join', () => { pickTab('room'); goOnline(r.code); }, 'primary'));
        return li;
      }));
      note.hidden = !!rooms?.length;
      note.textContent = rooms ? "None of your friends are in a room right now." : "Couldn't load your friends' rooms.";
    };
    menuFriends = on => {
      window.clearInterval(poll);
      if (!on) return;
      void drawRooms();
      poll = window.setInterval(() => { if (!document.hidden && mode === 'menu') void drawRooms(); }, 15_000);
    };
    if (mode === 'menu') menuFriends(true);
    // The sign-in check may finish after the menu is up.
    void accountCheck.then(() => { if (mode === 'menu') menuFriends?.(true); });

    // The Friends screen: adds waiting, friends (private nicknames), adds not back yet, blocks.
    const screen = $('friendsScreen');
    const drawScreen = () => {
      const l = friends.lists;
      if (screen.hidden) return;
      const row = (r: FriendRow, label: string, ...buttons: HTMLElement[]) => {
        const li = node('li');
        const top = node('div', 'room-row');
        top.append(node('b', '', label), ...buttons);
        li.append(top);
        return li;
      };
      const waiting = l?.waiting ?? [], asked = l?.asked ?? [], blocked = l?.blocked ?? [], mine = l?.friends ?? [];
      $('friendsWaitingCard').hidden = !waiting.length;
      $('friendsWaiting').replaceChildren(...waiting.map(r => row(r, r.name, button('Add back', () => void friends.add(r.fid), 'primary'), button('Block', () => void friends.block(r.fid, true)))));
      $('friendsNone').hidden = !!mine.length;
      $('friendsList').replaceChildren(...mine.map(r => {
        const li = row(r, r.nick ? `${r.nick} (${r.name})` : r.name, button('Remove', () => void friends.remove(r.fid)), button('Block', () => void friends.block(r.fid, true)));
        const form = node('form', 'room-row');
        const input = node('input');
        input.maxLength = 24;
        input.placeholder = 'Nickname';
        input.value = r.nick ?? '';
        input.setAttribute('aria-label', `Your nickname for ${r.name}`);
        form.append(input, node('button', '', 'Save'));
        form.addEventListener('submit', e => { e.preventDefault(); audio.play('select'); void friends.nick(r.fid, input.value); });
        li.append(form);
        return li;
      }));
      $('friendsAskedCard').hidden = !asked.length;
      $('friendsAsked').replaceChildren(...asked.map(r => row(r, r.nick ?? r.name, button('Cancel', () => void friends.remove(r.fid)))));
      $('friendsBlockedCard').hidden = !blocked.length;
      $('friendsBlocked').replaceChildren(...blocked.map(r => row(r, r.name, button('Unblock', () => void friends.block(r.fid, false)))));
    };
    friends.listen(drawScreen);
    // My friend link (Mike, 2026-11-22): its own random code, working until I make a new one.
    const friendLink = (code: string) => { const u = new URL(location.pathname, location.origin); u.searchParams.set('friend', code); return u.toString(); };
    let myCode: string | null = null;
    const drawCode = (code: string | null) => {
      myCode = code;
      $('friendMeCard').hidden = !code;
      if (!code) return;
      const qr = qrcode(0, 'M');
      qr.addData(friendLink(code));
      qr.make();
      $<HTMLImageElement>('friendMeQr').src = qr.createDataURL(5, 2);
      $('friendMeShare').textContent = 'Share my friend link';
    };
    $('friendMeShare').addEventListener('click', async () => {
      if (!myCode) return;
      audio.play('select');
      const link = friendLink(myCode);
      try {
        if (navigator.share) { await navigator.share({ title: 'Bug Pop', text: 'Add me as a friend in Bug Pop', url: link }); return; }
        await navigator.clipboard.writeText(link);
        $('friendMeShare').textContent = 'Link copied';
      } catch { /* the share sheet was closed */ }
    });
    $('friendMeNew').addEventListener('click', async () => {
      audio.play('select');
      $<HTMLButtonElement>('friendMeNew').disabled = true;
      drawCode(await friends.code(true) ?? myCode);
      $<HTMLButtonElement>('friendMeNew').disabled = false;
    });
    $('friendsOpen').addEventListener('click', () => {
      audio.play('select'); screen.hidden = false; drawScreen(); void friends.refresh();
      if (!myCode) void friends.code().then(drawCode);
    });
    $('friendsBack').addEventListener('click', () => { audio.play('select'); screen.hidden = true; if (mode === 'menu') void drawRooms(); });

    // In-app notices (Mike, 2026-11-22; push later): a friend's room invite, or "Ann added you".
    // They show on menus, the room screen and result cards; during play they wait for the round
    // or level to end. Lists are read again every 15 s while the app is open and signed in.
    const seenAdds = (() => { try { return new Set<string>(JSON.parse(localStorage.getItem('bugpop.addsSeen') ?? '[]') as string[]); } catch { return new Set<string>(); } })();
    const saveAdds = () => { try { localStorage.setItem('bugpop.addsSeen', JSON.stringify([...seenAdds].slice(-200))); } catch { /* private mode */ } };
    const seenInvites = new Set<string>();
    const calm = () => {
      if (noticeUp || document.hidden || account.kind !== 'signedIn') return false;
      if (mode === 'menu' || mode === 'title' || mode === 'versusSetup' || mode === 'room' || mode === 'result') return true;
      // A match: only while its card is up (between rounds), not the Leave card over a live round.
      return mode === 'versus' && !$('vsCard').hidden && $('vsStay').hidden;
    };
    const nextNotice = () => {
      const l = friends.lists;
      if (!l || !calm()) return;
      const inv = (l.invites ?? []).find(v => !seenInvites.has(`${v.code}:${v.fid}`) && rooms?.code !== v.code);
      if (inv) {
        seenInvites.add(`${inv.code}:${inv.fid}`);
        return friendNotice(`${inv.from} invites you to room ${inv.code}.`, { label: 'Join', run: () => { pickTab('room'); goOnline(inv.code); } }, () => undefined);
      }
      // Adds from people in my room show in the room itself.
      const add = mode === 'room' ? undefined : l.waiting.find(r => !seenAdds.has(r.fid));
      if (add) {
        seenAdds.add(add.fid);
        saveAdds();
        friendNotice(`${add.name} added you as a friend.`, { label: 'Add back', run: () => void friends.add(add.fid) }, () => undefined);
      }
    };
    friends.listen(nextNotice);
    window.setInterval(() => { if (!document.hidden && account.kind === 'signedIn') void friends.refresh(); }, 15_000);
    window.setInterval(nextNotice, 1000);
    void accountCheck.then(() => { if (account.kind === 'signedIn') void friends.refresh(); });
  }
  versus = new Versus({
    skin, images, audio, touchBar, motion, settings: () => settings, finishPauseMs: FINISH_PAUSE_MS, playUrl: cfg.play,
    exit: to => show(to === 'menu' ? 'menu' : 'versusSetup'),
    resultPeople: friends ? (people, into) => {
      resultShown = { people, into };
      if (friends.lists) fillResult(); else void friends.refresh();
    } : undefined,
  });
  // Online rooms (protocol 5): the same server, its /api/room socket.
  if (cfg.play) rooms = new RoomScreen({
    url: cfg.play.replace(/play\/?$/, 'room'), audio, versus,
    show: m => show(m), here: () => mode === 'room',
    outdated: () => void updateNow(rememberPlace),
    friends: friends ?? undefined,
  });
  initSetupForm(settings.speed);
  {
    const o = lastOnline(settings.speed), r = $<HTMLInputElement>('vsOnlineLevel');
    r.value = String(o.level); r.closest('label')!.querySelector('output')!.value = r.value;
    $<HTMLSelectElement>('vsOnlineSpeed').value = String(o.speed);
  }
  // Multiplayer starts from the first screen (Mike, 2026-11-22): Couch play, Quick play, New room and
  // Join room each open their own card here. The online three need a play server.
  const online = versus.canPlayOnline;
  document.querySelectorAll<HTMLElement>('#menu [data-online]').forEach(b => { b.hidden = !online; });
  $('vsSoon').hidden = online;
  let tab: 'local' | 'quick' | 'new' | 'room' = 'local';
  const TAB_TITLE = { local: 'Couch play', quick: 'Quick play', new: 'New room', room: 'Join room' } as const;
  const pickTab = (t: typeof tab) => {
    tab = t;
    $('vsTitle').textContent = TAB_TITLE[t];
    $('vsLocal').hidden = t !== 'local';
    $('vsOnline').hidden = t === 'local';
    $('vsQuickPart').hidden = t !== 'quick';
    $('vsNewPart').hidden = t !== 'new';
    $('vsRoomPart').hidden = t !== 'room';
    if (t !== 'room' && t !== 'new') $('vsRoomNote').hidden = true;
    gateOnline();
  };
  /**
   * Signed out is kid treatment (Mike, 2026-12-18): Join room works as a guest with a preset name;
   * Quick play and New room need a sign-in (accounts are 13 and up).
   */
  function gateOnline() {
    const out = account.kind === 'signedOut', guest = out && tab === 'room';
    $('vsOnlineSignedOut').hidden = !out || guest;
    $('vsOnlinePlay').hidden = out && !guest;
    $('vsGuestRow').hidden = !guest;
    $('vsGuestNote').hidden = !guest;
    $('vsSignedOutText').textContent = tab === 'new'
      ? 'Making a room needs someone signed in (13 and up). Anyone can join a room with its code from Join room.'
      : 'Quick play needs you to be signed in (13 and up). Your single player game stays right where it is.';
  }
  guestNameOptions($<HTMLSelectElement>('vsGuestName'));
  const openMulti = (t: typeof tab) => {
    audio.play('select');
    refreshSetupForm();
    pickTab(t);
    $('vsRoomNote').hidden = true;
    show('versusSetup');
    if (t === 'local') return;
    // An unfinished online match comes first: going back into online play rejoins it (Mike, 2026-11-22).
    const go = () => { if (t === 'new' && account.kind !== 'signedOut' && mode === 'versusSetup') goOnline('new'); };
    if (cfg.api && versus!.canPlayOnline) void activeMatch(cfg.api).then(on => { if (mode !== 'versusSetup') return; if (on) goOnline(); else go(); }, go);
    else go();
  };
  $('couchGame').addEventListener('click', () => openMulti('local'));
  $('quickGame').addEventListener('click', () => openMulti('quick'));
  $('newRoomGame').addEventListener('click', () => openMulti('new'));
  $('joinRoomGame').addEventListener('click', () => openMulti('room'));
  // Each level slider shows its number beside it.
  document.querySelectorAll<HTMLInputElement>('#versusSetup .vs-level').forEach(r => {
    const out = r.closest('label')!.querySelector('output')!;
    r.addEventListener('input', () => { out.value = r.value; });
  });
  function goOnline(room?: string) {
    const me = { level: Number($<HTMLInputElement>('vsOnlineLevel').value), speed: Number($<HTMLSelectElement>('vsOnlineSpeed').value) as 0 | 1 | 2 };
    rememberOnline(me.level, me.speed);
    audio.unlock();
    audio.play('select');
    // Rooms: friends gather, games of 2 to 4 or a tournament (Mike, 2026-11-22).
    if (room && rooms) {
      // Joining waits on the New room or Join room card (a room link may arrive from anywhere).
      pickTab(room === 'new' ? 'new' : 'room');
      show('versusSetup');
      const guest = account.kind === 'signedOut' ? { guest: $<HTMLSelectElement>('vsGuestName').value } : {};
      rooms.start({ room, level: me.level, speed: me.speed, power: lastOnline(settings.speed).power, ...guest });
      return;
    }
    show('versus');
    // Power-ups: last time's choice; each player can change it on the match settings card.
    const humansOnly = $<HTMLInputElement>('vsHumansOnly').checked; // quick match only: rooms are always people
    versus!.startOnline({ level: me.level, speed: me.speed, room, power: lastOnline(settings.speed).power, ...(room ? {} : { humansOnly }) });
  };
  $('vsOnlineSignIn').addEventListener('click', () => {
    audio.play('select');
    // Back from the account site, the game opens on the Online card (?play=online).
    location.assign(loginUrl(cfg.api!, `${location.pathname}?play=${tab}`));
  });
  $('vsQuick').addEventListener('click', () => goOnline());
  $<HTMLInputElement>('vsHumansOnly').checked = lastHumansOnly();
  $('vsHumansOnly').addEventListener('change', e => rememberHumansOnly((e.target as HTMLInputElement).checked));
  $('vsCreate').addEventListener('click', () => goOnline('new'));
  const code = $<HTMLInputElement>('vsCode');
  code.addEventListener('input', () => { code.value = code.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4); $('vsRoomNote').hidden = true; });
  $('vsJoin').addEventListener('click', () => { if (/^[A-Z]{4}$/.test(code.value)) goOnline(code.value); else code.focus(); });
  // Scan a friend's room QR code right here (an iPhone's Camera app would open Safari instead).
  let scanning: { stop: () => void } | null = null;
  const closeScan = () => { scanning?.stop(); scanning = null; $('scanScreen').hidden = true; };
  $('scanCancel').addEventListener('click', () => { audio.play('select'); closeScan(); });
  $('vsScan').addEventListener('click', () => {
    audio.play('select');
    $('scanText').textContent = "Point the camera at the QR code on your friend's screen.";
    $('scanScreen').hidden = false;
    const s = scanRoom($<HTMLVideoElement>('scanVideo'));
    scanning = s;
    s.found.then(room => {
      if (scanning !== s) return;
      closeScan();
      if (room) { code.value = room; goOnline(room); }
    }, () => {
      if (scanning !== s) return;
      $('scanText').textContent = "The camera isn't available. Allow camera access for this site, or type the 4 letters under Room code instead.";
    });
  });
  $('vsStart').addEventListener('click', () => {
    audio.unlock();
    audio.play('select');
    show('versus');
    versus!.startMatch(readSetup());
  });
  $('start').addEventListener('click', () => void startNew());
  $('offerResume').addEventListener('click', () => {
    const s = offered && recordState(offered);
    if (!s) { newGame(); return; }
    state = s;
    if (offered!.state !== loadRecord()?.state) saveRecord(offered!, mySub() ?? ''); // keep a local copy of a cloud save
    input.reset();
    pendingActions = [];
    resume();
  });
  // The saved game is kept: it is only replaced once Start on the options screen begins a new one.
  $('offerNew').addEventListener('click', () => { audio.play('select'); setupFrom = 'offer'; show('setup'); });

  // ---- Title page: the first screen on a fresh start ----
  $('play').addEventListener('click', () => { audio.unlock(); audio.play('select'); show('menu'); void checkUpdateInMenus(); });
  if (cfg.logo?.wide) {
    $<HTMLImageElement>('logoWide').src = cfg.logo.wide;
    if (cfg.logo.stacked) $<HTMLSourceElement>('logoStacked').srcset = cfg.logo.stacked;
    else $('logoStacked').remove();
    $('logo').hidden = false;
    overlays.title.classList.add('has-logo'); // the logo replaces the text heading (kept for screen readers via alt)
  }
  if (cfg.home?.url) {
    const a = $<HTMLAnchorElement>('homeLink');
    a.href = cfg.home.url;
    $('homeName').textContent = cfg.home.name;
    if (cfg.home.icon) { $<HTMLImageElement>('homeIcon').src = cfg.home.icon; $('homeIcon').hidden = false; }
    a.hidden = false;
  }
  if (cfg.privacy) { const a = $<HTMLAnchorElement>('privacyLink'); a.href = cfg.privacy; a.hidden = false; }
  if (cfg.terms) { const a = $<HTMLAnchorElement>('termsLink'); a.href = cfg.terms; a.hidden = false; }
  // Account box: Sign in when the server says we're signed out; name and Sign out when signed in.
  // Hidden on the open-source build (no server) and whenever the server doesn't answer.
  const showAccount = () => {
    $('accountSlot').hidden = account.kind !== 'signedOut' && account.kind !== 'signedIn';
    $('signedOut').hidden = account.kind !== 'signedOut';
    $('signedIn').hidden = account.kind !== 'signedIn';
    if (account.kind === 'signedIn') {
      const name = shownName(account.me);
      const who = $('whoName');
      who.textContent = '';
      if (name) { const b = document.createElement('b'); b.textContent = name; who.append(' as ', b); }
      const badge = supporterBadge(account.me);
      $('whoBadge').hidden = !badge;
    }
    // Signed out: Join room as a guest; Quick play and New room offer Sign in instead.
    gateOnline();
    refreshAds();
  };
  showAccount();
  $('signIn').addEventListener('click', () => {
    audio.play('select');
    // Off to the account site; the server brings the browser back to this page.
    location.assign(loginUrl(cfg.api!, location.pathname + location.search));
  });
  $('signOut').addEventListener('click', async () => {
    const btn = $<HTMLButtonElement>('signOut');
    btn.disabled = true;
    if (await logout(cfg.api!)) {
      account = { kind: 'signedOut' };
      setPlayer(null);
      await cloud.check(); // stops cloud uploads; the local save stays on this device
    }
    btn.disabled = false;
    showAccount();
  });
  // Back (top left) and the Settings gear (top right) on every menu screen after the title.
  let settingsFrom: Mode = 'menu';
  let helpFrom: Mode = 'menu';
  const backTo = (): Mode => (mode === 'menu' ? 'title' : mode === 'versusSetup' ? 'menu' : mode === 'setup' ? setupFrom : mode === 'settings' ? settingsFrom : mode === 'help' ? helpFrom : offerBackTo);
  document.querySelectorAll<HTMLElement>('[data-back]').forEach(b => b.addEventListener('click', () => { audio.play('select'); show(backTo()); }));
  document.querySelectorAll<HTMLElement>('[data-gear]').forEach(b => b.addEventListener('click', () => { audio.play('select'); settingsFrom = mode; show('settings'); }));
  // How to play: from the title, any menu screen, or the pause card (Back returns there).
  document.querySelectorAll<HTMLElement>('[data-help]').forEach(b => b.addEventListener('click', () => { audio.play('select'); helpFrom = mode; showHelp(); }));
  const showHelp = () => {
    fillHelp();
    show('help');
    overlays.help.scrollTop = 0;
  };
  // The pictures are drawn fresh each time, in this skin's art and with the player's shapes setting.
  const fillHelp = () => {
    const shapes = settings.shapesOnPieces;
    const figs: Record<string, string[]> = {
      // A vertical piece completing a blue line of four with two bugs.
      match: ['.. .. .. .. ..', '.. .. D1! .. ..', 'b0 .. U1! .. ..', 'R2 L0 b1! .. b3', '.. b2 b1! b0 ..'],
      // A piece whose right half finishes a line; its left half is left hanging...
      before: ['R2 L1! ..', '.. b1! ..', '.. b1! ..', 'b0 b1! ..'],
      // ...and drops onto the bug below.
      after: ['.. .. ..', '.. .. ..', 'h2 .. ..', 'b0 .. ..'],
    };
    // Power-ups: the bomb's square, the drill's column and a wildcard finishing a line.
    figs.bomb = ['.. pb ..', 'b1! b2! h0!', 'b0! b1! b2!', 'b2 h1 b0'];
    figs.drill = ['pd', 'h1!', 'b2!', 'b0!', 'b1'];
    figs.wild = ['b1! b1! b1! w-!'];
    for (const k of ['bomb', 'drill', 'wild'] as const) {
      const n = overlays.help.querySelector(`[data-power-name="${k}"]`);
      if (n) n.textContent = powerName(skin, k);
    }
    overlays.help.querySelectorAll<HTMLElement>('[data-fig]').forEach(el => {
      el.replaceChildren(diagram(figs[el.dataset.fig!]!, skin, images, shapes, 28));
    });
    // One row per color: its bug, its piece half, and the skin's name for it.
    $('legend').replaceChildren(...skin.pieces.map((p, c) => {
      const li = document.createElement('li');
      li.append(diagram([`b${c} h${c}`], skin, images, true, 26));
      const name = document.createElement('span');
      name.textContent = p.name;
      li.append(name);
      return li;
    }));
    // Open the controls for the device being used now (touch, else keyboard); the rest stay folded.
    const device = touchOn ? 'touch' : 'keyboard';
    overlays.help.querySelectorAll<HTMLDetailsElement>('details[data-device]').forEach(d => { d.open = d.dataset.device === device; });
  };
  $('resume').addEventListener('click', resume);
  $('quit').addEventListener('click', toMenu);
  // A cleared level's run stays saved (the next level is waiting); a lost game has nothing to keep.
  $('toMenu').addEventListener('click', () => { state = null; upNext = null; toMenu(); });
  // Play again repeats the level with the score it started with; Next level keeps the score.
  $('retry').addEventListener('click', async () => { const s = state; await updateGate(); newGame(s?.config.level, s?.config.startScore); });
  $('nextLevel').addEventListener('click', async () => { await updateGate(); playNext(); });

  const finish = (won: boolean) => {
    if (!state) return;
    if (coach) {
      // The guided level: no progress, no save to clear. A loss just starts it again.
      audio.stopMusic();
      show('ending');
      const decided = state;
      setTimeout(() => {
        if (state !== decided || mode !== 'ending') return;
        if (won) { audio.play('win'); show('tutorialDone'); } else startTutorial();
      }, FINISH_PAUSE_MS);
      return;
    }
    // Progress first: it is what unlocks the next level on the slider.
    if (won && !endlessGame(state)) {
      const p = recordBeaten(state.config.speed, state.config.level);
      fitSlider();
      if (cloud.signedIn) void sync.mergeProgress(p.beaten).then(m => { if (m) { mergeProgress(m); fitSlider(); } });
    }
    // The run goes on: save the next level now. Beating level 100 ends the run (Endless is a new one).
    if (won && currentLevel(state) < FINAL_LEVEL) prepareNext(state);
    else {
      clearGame();
      if (cloud.signedIn) cloud.remove(); // a lost game is nothing to resume
    }
    audio.stopMusic(); // the music cuts out at the moment it is decided...
    show('ending'); // ...the board stays visible, inputs stop, the last bugs fly off
    const decided = state;
    // A clean sweep gets its fireworks played out before the card comes up.
    const pauseMs = sweep && performance.now() - sweep.t0 < SWEEP_MS ? FINISH_PAUSE_MS + SWEEP_EXTRA_MS : FINISH_PAUSE_MS;
    setTimeout(() => {
      if (state !== decided || mode !== 'ending') return;
      showResult(won);
    }, pauseMs);
  };

  const showResult = (won: boolean) => {
    if (!state) return;
    audio.play(won ? 'win' : 'lose'); // ...and the jingle arrives with the card
    const lvl = currentLevel(state), endless = endlessGame(state), beatGame = won && lvl === FINAL_LEVEL;
    $('resultTitle').textContent = beatGame ? 'You beat Bug Pop!' : won ? 'Cleared!' : endless ? 'Endless run over' : 'Game over';
    $('resultText').textContent = beatGame
      ? `Level ${FINAL_LEVEL} cleared. Score ${state.score}. Endless mode is now open at this speed.`
      : won
        ? `${levelName(state)} cleared. Score ${state.score}.`
        : `${bugsToGo(state)} bugs left on ${levelName(state).toLowerCase()}. Score ${state.score}.`;
    $('nextLevel').hidden = !won || lvl >= MAX_LEVEL;
    $('nextLevel').textContent = beatGame ? 'Play Endless' : endless ? 'Next round' : 'Next level';
    show('result');
    // Auto-advance: a short beat to see "Cleared!", then the next level starts by itself.
    // Endless always rolls on; beating the game always waits, so the moment isn't skipped.
    // Any button on the result screen still works and cancels it.
    if (won && !beatGame && (settings.autoNext || endless) && lvl < MAX_LEVEL) {
      const next = lvl + 1;
      const startedFor = state;
      $('resultText').textContent += ` Level ${next} starts in a moment...`;
      setTimeout(() => {
        // Skip if the player already chose something, or switched away (it would start unseen).
        if (mode === 'result' && state === startedFor && !document.hidden) playNext();
      }, AUTO_NEXT_MS);
    }
  };

  const onEvents = (events: GameEvent[]) => {
    if (coach && state) {
      const before = coach.step;
      coach.onEvents(events, state);
      if (coach.step !== before) { coach.show(device); audio.play('select'); }
    }
    for (const e of events) {
      switch (e.type) {
        case 'move': audio.play('move'); break;
        case 'rotate': audio.play('rotate'); break;
        case 'lock': audio.play('lock'); save(); break;
        case 'fall': audio.play('fall'); break;
        case 'match': {
          audio.play(e.chain > 1 ? 'chain' : 'pop', 1 + Math.min(e.chain - 1, 4) * 0.12);
          const now = performance.now();
          matchedBugs = e.cells.flatMap(i => {
            const cell = state!.board[i];
            if (!cell) return [];
            const kind = cell.t === 'bug' ? 'bug' as const : 'piece' as const;
            return [{ kind, x: i % BOARD_WIDTH, y: Math.floor(i / BOARD_WIDTH), c: cell.c, t0: now, dir: (i % 2 ? 1 : -1) as 1 | -1 }];
          });
          break;
        }
        case 'cleared': {
          const now = performance.now();
          // x2 and up: the chain bonus floats up from the middle of the popped bugs, bigger as it grows.
          const popped = matchedBugs.filter(l => l.kind === 'bug');
          if (e.chainBonus >= 2 && popped.length) {
            const x = popped.reduce((a, l) => a + l.x, 0) / popped.length;
            const y = popped.reduce((a, l) => a + l.y, 0) / popped.length;
            floats.push({ text: `×${e.chainBonus}`, x, y, t0: now, size: 0.7 + Math.log2(e.chainBonus) * 0.12 });
          }
          leavers.push(...matchedBugs.map(l => ({ ...l, t0: now })));
          matchedBugs = [];
          save();
          break;
        }
        case 'arrive': {
          // The next Endless round: bugs crawl in one after another, about a second in all.
          const now = performance.now(), gap = Math.min(14, 500 / Math.max(1, e.cells.length));
          arrivals = new Map(e.cells.map((cell, k) => [cell, now + k * gap]));
          audio.play('select');
          save();
          break;
        }
        case 'cleanSweep': {
          sweep = { t0: performance.now(), bonus: e.bonus };
          audio.play('sweep');
          // A pop with each firework burst (they go off every 260 ms; see drawSweep).
          if (motion() === 'full') for (let k = 1; k < 7; k++) setTimeout(() => audio.play('pop', 0.7 + (k % 3) * 0.2), k * 260);
          break;
        }
        case 'won': finish(true); break;
        case 'lost': finish(false); break;
        // ---- Power-ups ----
        case 'powerGot': {
          audio.play('chain', 1.3);
          const r = powerIconRect(layout);
          floats.push({ text: `${powerName(skin, e.kind)}!`, x: (r.x - layout.boardX) / layout.cell + 1.5, y: (r.y - layout.boardY) / layout.cell + 1.4, t0: performance.now(), size: 0.55 });
          break;
        }
        case 'powerUse': audio.play('select'); break;
        case 'blast': {
          audio.play('sweep', e.kind === 'bomb' ? 0.8 : 1.2);
          // What it destroys leaves the board like popped cells do (see 'cleared').
          const now = performance.now();
          matchedBugs = e.cells.flatMap(i => {
            const cell = state!.board[i];
            if (!cell) return [];
            const kind = cell.t === 'bug' ? 'bug' as const : 'piece' as const;
            return [{ kind, x: i % BOARD_WIDTH, y: Math.floor(i / BOARD_WIDTH), c: cell.c, t0: now, dir: (i % 2 ? 1 : -1) as 1 | -1 }];
          });
          break;
        }
      }
    }
  };

  // ---- Leaving the app: pause and save at once (iOS may kill us next) ----
  // Sound is frozen whenever the page is hidden, on menus and the title screen too.
  document.addEventListener('visibilitychange', () => { if (document.hidden) { pause(); save(); audio.suspend(); } else { audio.wake(); void checkUpdateOnReturn(); } });
  window.addEventListener('pagehide', () => { pause(); save(); audio.suspend(); });
  window.addEventListener('pageshow', () => { if (!document.hidden) audio.wake(); });
  document.addEventListener('freeze', () => { pause(); save(); audio.suspend(); });
  document.addEventListener('resume', () => { if (!document.hidden) audio.wake(); });
  // Switching to another app on a computer only blurs the window (it can still be visible), so sound stops then too.
  window.addEventListener('blur', () => { pause(); audio.suspend(); });
  window.addEventListener('focus', () => { if (!document.hidden) audio.wake(); });

  // ---- Gamepad navigation for menus ----
  const focusables = () => {
    const o = Object.values(overlays).find(x => !x.hidden);
    return o ? [...o.querySelectorAll<HTMLElement>('button:not([hidden]):not(:disabled), input, select, summary')].filter(el => el.offsetParent !== null) : [];
  };
  const navigate = (dir: Nav) => {
    const list = focusables();
    const i = list.indexOf(document.activeElement as HTMLElement);
    const el = list[i];
    if ((dir === 'left' || dir === 'right') && el instanceof HTMLInputElement && el.type === 'range') {
      if (dir === 'left') el.stepDown(); else el.stepUp();
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else if ((dir === 'left' || dir === 'right') && el instanceof HTMLSelectElement) {
      el.selectedIndex = Math.max(0, Math.min(el.options.length - 1, el.selectedIndex + (dir === 'left' ? -1 : 1)));
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else if (mode === 'help' && (dir === 'up' || dir === 'down')) {
      // How to play is mostly reading: up and down scroll the page, left and right move between buttons.
      overlays.help.scrollBy({ top: (dir === 'up' ? -0.4 : 0.4) * overlays.help.clientHeight, behavior: 'smooth' });
    } else {
      const next = list[(i + (dir === 'up' || dir === 'left' ? -1 : 1) + list.length) % list.length];
      next?.focus();
    }
    audio.play('select');
  };
  const menuInput = (f: InputFrame) => {
    for (const d of f.nav) navigate(d);
    if (f.pause && mode === 'paused') resume();
    if (f.confirm) {
      const el = document.activeElement as HTMLElement | null;
      if (el && focusables().includes(el)) el.click();
    }
  };

  // ---- The loop: fixed 60 ticks per second, drawing every animation frame ----
  let last = performance.now();
  let acc = 0;
  const frame = (now: number) => {
    const gap = now - last;
    const dt = Math.min(gap, 250); // after a stall, don't fast-forward the game
    last = now;
    // Some phone browsers freeze the page without telling it. Frames stopping for over a second
    // while a game runs means we were in the background: pause so the player comes back to a pause.
    if (gap > 1000 && mode === 'playing' && !hintUp) pause();
    if (mode === 'playing' && state && !hintUp) {
      acc += dt;
      while (acc >= TICK_MS && mode === 'playing') {
        const f = input.poll(state);
        if (f.pause) { pause(); break; }
        const actions = pendingActions.length ? [...pendingActions, ...f.actions] : f.actions;
        pendingActions = [];
        onEvents(step(state, actions));
        if (coach?.frozen && state.phase === 'falling') { state.dropTimer = 0; delete state.lockTimer; } // hold the piece still while practising
        acc -= TICK_MS;
      }
    } else {
      acc = 0;
      menuInput(input.poll(null));
    }
    if (leavers.length) leavers = leavers.filter(l => now - l.t0 < LEAVE_MS);
    if (sweep && now - sweep.t0 >= SWEEP_MS) sweep = null;
    if (floats.length) floats = floats.filter(f => now - f.t0 < FLOAT_MS);
    if (arrivals.size && [...arrivals.values()].every(t0 => now - t0 >= ARRIVE_MS)) arrivals = new Map();
    powerBtn.hidden = !(mode === 'playing' && state?.power);
    if (state) render(ctx, state, skin, layout, { shapesOnPieces: settings.shapesOnPieces, motion: motion(), time: now, images, leavers, arrivals, hidden: mode === 'paused' || (mode === 'help' && helpFrom === 'paused'), bugExit: settings.exit || undefined, sweep, floats, glowNext: coach?.step === 'next' });
    else {
      ctx.fillStyle = skin.background;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  /**
   * Signed in: take the account's game settings if they changed more recently than this device's
   * (otherwise send ours up), and merge unlocked levels both ways.
   */
  const syncFromAccount = async () => {
    const remote = await sync.pullSettings();
    if (remote && remote.updatedAt > settingsChangedAt()) {
      const next = applySynced(settings, remote.settings);
      if (syncedDiffer(settings, next)) {
        saveSettings(next, remote.updatedAt);
        settings = next;
        fillForm();
        readForm(); // applies sound and music; nothing changed, so nothing is sent back
      }
    } else if (settingsChangedAt() > 0) {
      sync.pushSettings(pickSynced(settings));
    }
    const merged = await sync.mergeProgress(loadProgress().beaten);
    if (merged) { mergeProgress(merged); fitSlider(); }
  };

  // ---- Signed in with a game that isn't the account's: keep one, never overwrite silently ----
  const describe = (rec: SaveRecord, s: GameState, where: string) =>
    `${levelName(s)}, ${bugsToGo(s)} bugs left, score ${s.score}. ${where}, saved ${timeAgo(rec.savedAt)}.`;
  let choice: { local: SaveRecord; remote: SaveRecord } | null = null;
  /**
   * This device's game was played signed out (or by another account). If the account has no game
   * of its own, this one simply becomes the account's. If the account has a different unfinished
   * game, the player picks which to keep. If the server can't be reached, wait: nothing uploads
   * until this is settled. Returns true when the choice screen is showing.
   */
  const reconcileSaves = async (): Promise<boolean> => {
    const sub = mySub();
    const local = loadRecord(), localState = local && recordState(local);
    if (!sub || !local || saveOwner() === sub) return false;
    if (!unfinished(localState)) { adoptSave(sub); return false; }
    const remote = await cloud.lookup();
    if (remote === 'unknown') return false;
    const remoteState = remote && recordState(remote);
    if (!remote || !unfinished(remoteState) || remote.state === local.state) { adoptSave(sub); return false; }
    if (mode !== 'menu' && mode !== 'setup' && mode !== 'paused') return false;
    choice = { local, remote };
    state = null;
    audio.stopMusic();
    $('chooseLocalShot').replaceChildren(thumbnail(localState, skin, images, settings.shapesOnPieces, 120));
    $('chooseCloudShot').replaceChildren(thumbnail(remoteState, skin, images, settings.shapesOnPieces, 120));
    $('chooseLocalText').textContent = describe(local, localState, 'On this device');
    $('chooseCloudText').textContent = describe(remote, remoteState, `On your account (${remote.device})`);
    show('choose');
    return true;
  };
  const keep = (rec: SaveRecord) => {
    const sub = mySub(), s = recordState(rec);
    if (!choice || !sub || !s) return;
    audio.play('select');
    saveRecord(rec, sub);
    choice = null;
    state = s;
    input.reset();
    pendingActions = [];
    mode = 'playing';
    pause('Your game is right where you left it.'); // also uploads: the kept game is the account's now
  };
  $('chooseLocal').addEventListener('click', () => choice && keep(choice.local));
  $('chooseCloud').addEventListener('click', () => choice && keep(choice.remote));

  /** If the account holds a newer game than this device (played elsewhere), offer it. */
  const offerNewerCloud = async (): Promise<boolean> => {
    if (await reconcileSaves()) return true;
    if (mode === 'choose') return true;
    const sub = mySub();
    if (sub && saveOwner() !== sub && loadRecord()) return false; // not settled yet (server unreachable)
    const local = loadRecord();
    const remote = await cloud.get();
    const remoteState = remote && recordState(remote);
    if (!remote || !unfinished(remoteState) || newest(local, remote) !== remote || remote.state === local?.state) return false;
    if (mode !== 'menu' && mode !== 'setup' && mode !== 'paused') return false; // the player started something meanwhile
    state = null;
    audio.stopMusic();
    offerBackTo = 'menu';
    showOffer(remote, remoteState);
    return true;
  };
  // Coming back to an app left open: the game may have moved on on another device.
  document.addEventListener('visibilitychange', () => { if (!document.hidden && cloud.signedIn) void offerNewerCloud(); });

  // ---- Start: an unfinished game opens paused, right where it was left ----
  // If the player's account holds a newer game from another device, offer that instead.
  await signIn;
  await accountCheck;
  setPlayer(mySub()); // new local saves belong to whoever is signed in ('' when signed out)
  showAccount();
  if (cloud.signedIn) void syncFromAccount(); // in the background: play never waits on it
  mode = 'menu';
  // A friend's join link (?room=ABCD, from the room card's QR code or Share): straight into their
  // room. Signed out, the Join room card opens with the code filled in, to join as a guest with a
  // preset name (Mike, 2026-12-18). Any single-player game stays saved.
  const roomLink = new URLSearchParams(location.search).get('room')?.toUpperCase() ?? '';
  const joinRoom = /^[A-Z]{4}$/.test(roomLink) && !!versus?.canPlayOnline && account.kind !== 'off';
  // A friend link (?friend=CODE, from someone's Friends screen): add them, then carry on as usual.
  const friendCode = new URLSearchParams(location.search).get('friend') ?? '';
  if (friends && /^[A-Za-z0-9_-]{8,40}$/.test(friendCode) && account.kind !== 'off') {
    if (account.kind === 'signedOut') { location.assign(loginUrl(cfg.api!, location.pathname + location.search)); return; }
    history.replaceState(null, '', location.pathname + location.hash);
    void friends.link(friendCode).then(fid => {
      const l = friends.lists;
      const who = fid && l ? [...l.friends, ...l.asked].find(r => r.fid === fid) : undefined;
      const text = fid === l?.me ? "That's your own friend link: share it with friends so they can add you."
        : !fid ? "That friend link doesn't work any more. Ask your friend for their new one."
        : who && l!.friends.includes(who) ? `You and ${who.nick ?? who.name} are friends.`
        : `You added ${who?.name ?? 'your friend'}. You're friends once they add you back.`;
      friendNotice(text, { label: 'OK' });
    });
  }
  // Back from signing in on the Quick play, New room or Join room card (?play=quick|new|room; 'online' from older builds).
  const playTab = new URLSearchParams(location.search).get('play');
  const backToOnline = (playTab === 'quick' || playTab === 'new' || playTab === 'room' || playTab === 'online') && !!versus?.canPlayOnline;
  if (roomLink || backToOnline) history.replaceState(null, '', location.pathname + location.hash);
  if (joinRoom && account.kind === 'signedOut') {
    refreshSetupForm();
    pickTab('room');
    $<HTMLInputElement>('vsCode').value = roomLink;
    show('versusSetup');
  } else if (joinRoom) {
    goOnline(roomLink);
  } else if (backToOnline) {
    refreshSetupForm();
    if (playTab === 'new' && account.kind !== 'signedOut') goOnline('new');
    else { pickTab(playTab === 'room' || playTab === 'new' ? playTab : 'quick'); show('versusSetup'); }
  } else if (backToPlace(takePlace())) {
    // back where they were before the reload
  } else if (await offerNewerCloud()) {
    // showing the offer
  } else if (unfinished(state)) {
    mode = 'playing';
    pause('Welcome back. Your game is right where you left it.');
  } else {
    state = null;
    show('title');
    void checkUpdateInMenus();
  }

  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    navigator.serviceWorker.register('sw.js').catch(() => undefined);
  }
}

void main();
