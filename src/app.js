/* イラストプロンプト工房 — 本体 */
'use strict';

/* Node（テスト）から読むときだけ、トークン計算を明示的に読み込む。ブラウザでは clip-count.js が先に読まれている */
if (typeof ClipCount === 'undefined' && typeof require === 'function') { var ClipCount = require('./clip-count.js'); }

const STORAGE_KEY = 'illust-prompt-studio.v1';

let S = null;          // 保存データ
let sel = [];          // 選択中プロンプト [{pid, en, ja, cat, weight}]
let collapsed = {};    // ジャンルの折りたたみ状態
let tagIndex = null;   // 解析用インデックス
let lastAnalysis = null;

/* ---------------- 基本ユーティリティ ---------------- */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');
const uid = () => 'p' + Math.random().toString(36).slice(2, 9);

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('is-on');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('is-on'), 1600);
}

/* タグ正規化：小文字化・アンダースコア→空白・記号除去 */
function norm(tag) {
  return String(tag || '')
    .toLowerCase()
    .replace(/\\([()[\]])/g, '$1')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,]+|[\s,.]+$/g, '')
    .trim();
}

/* ---------------- データ読み書き ---------------- */
/* 初期データに後から足したジャンルを、既に使っている人のデータにも入れる（1回だけ実行） */
const MIGRATIONS = [
  { id: '2026-09-11-garment', cats: ['garment'] },
  // 用途プリセットの説明を新しい動き（押すと中のタグが1つずつ選ばれる）に合わせる。自分で書き換えていれば触らない
  { id: '2026-09-11-preset-expand', run: (d) => {
    const c = d.categories.find((x) => x.id === 'preset');
    const def = DEFAULT_CATEGORIES.find((x) => x.id === 'preset');
    if (c && def && c.desc === '立ち絵・アイコンなど、用途ごとの定番セット。1項目で複数タグ入る。') c.desc = def.desc;
  } },
  // 服を アウター／トップス／パンツ・スカート／靴・靴下／アクセサリー に分ける。既定のタグを新しいジャンルへ移し、
  // 保存したプロンプトの中身も付け替える。「服のパーツ・小物」は空になれば消す（自分で足したタグがあれば残す）
  { id: '2026-09-11-clothes-split', cats: ['outer', 'tops', 'bottoms', 'shoes', 'accessory'], run: (d) => {
    ['outer', 'tops', 'bottoms', 'shoes', 'accessory'].forEach((cid) => {
      const def = DEFAULT_CATEGORIES.find((x) => x.id === cid);
      if (def && !d.categories.some((c) => c.id === cid)) d.categories.push(JSON.parse(JSON.stringify(def)));
    });
    const move = (x) => {
      const to = CLOTHES_MOVE[norm(x.en)];
      if (to && (x.cat === 'garment' || x.cat === 'outfit')) x.cat = to;
    };
    d.prompts.forEach(move);
    (d.recipes || []).forEach((r) => (r.sel || []).forEach(move));
    if (!d.prompts.some((p) => p.cat === 'garment')) d.categories = d.categories.filter((c) => c.id !== 'garment');
    const o = d.categories.find((c) => c.id === 'outfit');
    const def = DEFAULT_CATEGORIES.find((c) => c.id === 'outfit');
    if (o && def && o.name === '服装') { o.name = def.name; o.desc = def.desc; }
  } },
  // Ponyの必須セット（公式の6段）・ドット絵の精度タグ・服装のバリエーションを追加。
  // 既定のタグを消していた場合は戻ってくる（辞書タブでまた消せる）
  { id: '2026-09-20-pony-pixel-clothes',
    cats: ['quality', 'rating', 'style', 'bg', 'neg', 'preset', 'outfit', 'outer', 'tops', 'bottoms', 'shoes', 'accessory'],
    run: (d) => {
      // モデルの必須プロンプトは、自分で書き換えていなければ新しい内容に差し替える
      const upd = (id, oldPos, oldNeg, oldNote) => {
        const c = d.checkpoints.find((x) => x.id === id);
        const def = DEFAULT_CHECKPOINTS.find((x) => x.id === id);
        if (!c || !def) return;
        if (c.pos === oldPos) c.pos = def.pos;
        if (c.neg === oldNeg) c.neg = def.neg;
        if (c.note === oldNote) c.note = def.note;
      };
      upd('pony',
        'score_9, score_8_up, score_7_up, source_anime',
        'score_6, score_5, score_4, source_furry, source_pony, worst quality, low quality, watermark, signature',
        'scoreタグの降順チェーンが事実上の必須。score_9単体では効きが弱く、3つ以上並べる前提で学習されている。masterpiece系はほぼ効かない。');
      upd('pixel',
        'pixel art, pixelated, limited palette',
        'blurry, smooth shading, anti-aliasing, photorealistic, gradient',
        '生成はあくまで下地。最近傍縮小＋減色（16色前後）をかけて初めてドット絵になる。LoRA強度は0.7〜1.0あたりから。');
    } },
  // ベースモデル別の基本セットを追加。用途プリセットに入れていたPonyのセットはそちらへ移したので消す
  // ネガティブを目的別ジャンルに分ける。既定のネガタグは新ジャンルへ移し、「ネガティブ（その他）」は残す
  // キャラクターシートのプリセットと、シート用のタグを追加
  { id: '2026-10-10-character-sheet', cats: ['camera', 'face', 'preset', 'negset'] },
  // キャラ再現セット（沙花叉クロヱ）を追加
  { id: '2026-10-10-chloe-sets', cats: ['charset', 'negset'] },
  // 沙花叉クロヱのセットを貼り直された版に差し替える（前の版は消して、新しい版を入れる）
  { id: '2026-10-10-chloe-sets-v2', cats: ['charset', 'negset'], run: (d) => {
      d.prompts = d.prompts.filter((p) => !((p.cat === 'charset' || p.cat === 'negset') && String(p.ja).indexOf('【沙花叉クロヱ】') === 0));
    } },
  // 髪型（画像に寄せる追加）の horn-like タグが角を生やしていたので、黒メッシュのタグにした版へ入れ替える
  { id: '2026-10-11-chloe-no-horns', cats: ['charset'], run: (d) => {
      d.prompts = d.prompts.filter((p) => !(p.cat === 'charset' && p.ja === '【沙花叉クロヱ】髪型（画像に寄せる追加）'));
    } },
  // 沙花叉クロヱの髪型・トップスを1つずつに絞った版へ入れ替える（髪型のネガも直した）。チェックのスカートを追加
  { id: '2026-10-16-chloe-one', cats: ['charset', 'negset', 'bottoms'], run: (d) => {
      d.prompts = d.prompts.filter((p) => !((p.cat === 'charset' || p.cat === 'negset') && String(p.ja).indexOf('【沙花叉クロヱ】') === 0));
    } },
  // 沙花叉クロヱの衣装をゴシック寄りにした版へ入れ替える（トップス・アクセサリー・ネガ・髪型の最後の語）
  { id: '2026-10-16-chloe-gothic', cats: ['charset', 'negset'], run: (d) => {
      d.prompts = d.prompts.filter((p) => !((p.cat === 'charset' || p.cat === 'negset') && String(p.ja).indexOf('【沙花叉クロヱ】') === 0));
    } },
  // キャラ再現セットにシオリ・ノヴェラの目・顔・髪型を追加
  { id: '2026-10-25-shiori-sets', cats: ['charset'] },
  // 【シオリ・ノヴェラ】髪型からヘアピンと髪飾りを外した版へ入れ替える
  { id: '2026-10-25-shiori-no-hairpins', cats: ['charset'], run: (d) => {
      d.prompts = d.prompts.filter((p) => !(p.cat === 'charset' && p.ja === '【シオリ・ノヴェラ】髪型'));
    } },
  // プリセットの中のタグを1つずつ辞書に登録した分を入れる
  // ドット絵のリサーチ結果（WAI＋x8 LoRA の実測）：基本セット・画風タグを追加し、既存のドット絵の項目のメモに結果を足す
  // 【WAI＋ドットLoRA（x8系）】のアウトラインなし版（ポジとネガの組）と、その中の単体タグ
  { id: '2026-11-06-pixel-noline', cats: ['modelbase', 'negset', 'style', 'negstyle'] },
  { id: '2026-11-06-pixel-research', cats: ['modelbase', 'style'], run: (d) => {
      const add = [["style","pixel art","pixel anime portraits x8 のように画風が焼き付いたドット絵LoRAでは入れない方がよい：格子が甘くなり、目・髪の色を書かないと赤い目・赤いハイライトに寄った（2026-11-06 実測）。"],["style","each pixel is drawn as a 4x4 grid of pixels","ドットの大きさが焼き付いたLoRA（pixel anime portraits x8 など）では、書いても1ドット8pxのまま変わらなかった（2026-11-06 実測）。ドット数はキャンバスの大きさか hires fix で増やす。"],["style","flat color","ドット絵（WAI＋pixel anime portraits x8）で色数が約2割減り、1ドットの中のムラも減った。足して良い語として一番効いた（2026-11-06 実測）。"],["style","limited palette","WAI＋pixel anime portraits x8 では色数は減らず、色味がピンク・赤に寄った（2026-11-06 実測）。"],["style","dithering","1ドット8pxのドット絵LoRAでは、ディザの模様はほぼ見えなかった（害も無い。2026-11-06 実測）。"],["modelbase","pixel art, each pixel is drawn as a 4x4 grid of pixels, flat color, limited palette","画風が焼き付いたドット絵LoRA（pixel anime portraits x8 など）を使うときは【WAI＋ドットLoRA（x8系）】基本セットの方を使う。"]];
      add.forEach(([cat, en, s]) => {
        const p = d.prompts.find((x) => x.cat === cat && norm(x.en) === norm(en));
        if (p && String(p.note || '').indexOf('2026-11-06') < 0) p.note = (p.note ? p.note + ' ' : '') + s;
      });
      const cp = (d.checkpoints || []).find((c) => c.id === 'pixel');
      if (cp && String(cp.note || '').indexOf('2026-11-06') < 0) cp.note = (cp.note || '') + "画風が焼き付いたドット絵LoRA（pixel anime portraits x8 など）を使うときは、モデルを Illustrious にして【WAI＋ドットLoRA（x8系）】基本セットを使う（pixel art を書くと逆効果だった。2026-11-06 実測）。";
    } },
  { id: '2026-10-25-decomposed', cats: ['quality', 'etc', 'bg', 'camera', 'pose', 'style', 'negframe', 'tops', 'accessory', 'mood', 'hairstyle', 'neg', 'eyecolor', 'face'] },
  // 顔だけを描かせるプリセットと、face focus / eye focus を追加
  { id: '2026-09-29-face-only', cats: ['camera', 'preset', 'negset'] },
  // 瑠璃色・ウルトラマリン・ネイビーブルーを、明るさの違う基本色タグと組にする（3色とも同じ青に寄るため）
  { id: '2026-09-28-blue-shades', run: (d) => {
      [["haircolor","cerulean hair","light blue hair, cerulean hair","瑠璃色（セルリアン）","明るい青として出す。色名だけだとただの青に寄りやすいので、基本色 light blue と組にしてある。"],["haircolor","ultramarine hair","blue hair, ultramarine hair","ウルトラマリン","鮮やかで深い青（群青）として出す。基本色 blue と組にしてある。"],["haircolor","navy blue hair","dark blue hair, navy blue hair","ネイビーブルー","暗い紺色として出す。基本色 dark blue と組にしてある。"],["eyecolor","cerulean eyes","light blue eyes, cerulean eyes","瑠璃色（セルリアン）","明るい青の瞳。基本色 light blue と組にしてある。"],["eyecolor","ultramarine eyes","blue eyes, ultramarine eyes","ウルトラマリン","鮮やかで深い青の瞳。基本色 blue と組にしてある。"],["eyecolor","navy blue eyes","dark blue eyes, navy blue eyes","ネイビーブルー","暗い紺色の瞳。基本色 dark blue と組にしてある（dark blue eyes は効きが弱いモデルもある）。"]].forEach((b) => {
        const p = d.prompts.find((x) => x.cat === b[0] && x.en === b[1]);
        if (p) { p.en = b[2]; p.ja = b[3]; p.note = b[4]; }
      });
    } },
  // 胸元が開いたレースのキャミソール、ハーフジップスウェットの3択、萌え袖を追加
  { id: '2026-10-31-halfzip-camisole', cats: ['outer', 'tops'] },
  // 色名の髪色・目の色を追加（ai.joho.info の色プロンプト集）
  { id: '2026-09-28-color-names', cats: ['haircolor', 'eyecolor', 'face'] },
  { id: '2026-09-21-negative-split',
    cats: ['negset', 'negq', 'negbody', 'negface', 'negframe', 'negtext', 'negstyle', 'negcolor', 'negextra', 'negnsfw', 'negmodel'],
    run: (d) => {
      ['negset', 'negq', 'negbody', 'negface', 'negframe', 'negtext', 'negstyle', 'negcolor', 'negextra', 'negnsfw', 'negmodel'].forEach((cid) => {
        const def = DEFAULT_CATEGORIES.find((x) => x.id === cid);
        if (def && !d.categories.some((c) => c.id === cid)) d.categories.push(JSON.parse(JSON.stringify(def)));
      });
      const move = (x) => { const to = NEG_MOVE[norm(x.en)]; if (to && x.cat === 'neg') x.cat = to; };
      d.prompts.forEach(move);
      (d.recipes || []).forEach((r) => (r.sel || []).forEach(move));
      const o = d.categories.find((c) => c.id === 'neg');
      const def = DEFAULT_CATEGORIES.find((c) => c.id === 'neg');
      if (o && def && o.name === 'ネガティブ') { o.name = def.name; o.desc = def.desc; o.order = def.order; }
      const ns = d.categories.find((c) => c.id === 'negset');
      if (ns) ns.negative = true;   // 定番セットはネガ側（辞書に無いタグの行き先になるため）
    } },
  { id: '2026-09-20-modelbase', cats: ['modelbase'], run: (d) => {
      const i = d.prompts.findIndex((p) => p.cat === 'preset' && norm(p.en) === norm('score_9, score_8_up, score_7_up, score_6_up, score_5_up, score_4_up, source_anime'));
      if (i >= 0) d.prompts.splice(i, 1);
    } }
];
function migrate(d) {
  const done = d.settings.migrations || [];
  MIGRATIONS.forEach((m) => {
    if (done.includes(m.id)) return;
    if (m.run) m.run(d);
    (m.cats || []).forEach((cid) => {
      if (!d.categories.some((c) => c.id === cid)) {
        const c = DEFAULT_CATEGORIES.find((x) => x.id === cid);
        if (c) d.categories.push(JSON.parse(JSON.stringify(c)));
      }
      DEFAULT_PROMPTS.filter((p) => p.cat === cid).forEach((p) => {
        if (!d.prompts.some((q) => q.cat === p.cat && norm(q.en) === norm(p.en))) d.prompts.push(Object.assign({ id: uid() }, p));
      });
    });
    done.push(m.id);
  });
  d.settings.migrations = done;
}

function defaultData() {
  return {
    categories: JSON.parse(JSON.stringify(DEFAULT_CATEGORIES)),
    prompts: DEFAULT_PROMPTS.map((p) => Object.assign({ id: uid() }, p)),
    checkpoints: JSON.parse(JSON.stringify(DEFAULT_CHECKPOINTS)),
    recipes: [],
    settings: { checkpoint: 'illustrious', qualityFirst: true, lowercase: false, spaceUnderscore: false, modSplit: false, breakMode: 'off', autoSort: false, collapsed: {}, migrations: MIGRATIONS.map((m) => m.id) }
  };
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultData();
    const d = JSON.parse(raw);
    if (!d.categories || !d.prompts) return defaultData();
    d.checkpoints = d.checkpoints || [];
    d.recipes = d.recipes || [];
    const doneMigrations = (d.settings && d.settings.migrations) || [];
    d.settings = Object.assign(defaultData().settings, d.settings || {});
    d.settings.migrations = doneMigrations;
    migrate(d);
    return d;
  } catch (e) {
    console.warn('読み込み失敗、初期データを使う', e);
    return defaultData();
  }
}

function save() {
  S.settings.collapsed = collapsed;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(S));
    $('headerStatus').textContent = '保存済み ' + new Date().toLocaleTimeString('ja-JP');
    if (Sync.on && Sync.found) { Sync.setSavedAt(Date.now()); Sync.schedule(); }
  } catch (e) {
    $('headerStatus').textContent = '保存できませんでした';
  }
  tagIndex = null;
}

/* 読み込んだデータ（JSONファイル・同期）を今のデータにする前の整え */
function adoptData(d) {
  if (!d || !d.categories || !d.prompts) throw new Error('形式が違う');
  d.recipes = d.recipes || [];
  d.checkpoints = d.checkpoints || [];
  const doneMigrations = (d.settings && d.settings.migrations) || [];
  d.settings = Object.assign(defaultData().settings, d.settings || {});
  d.settings.migrations = doneMigrations;
  migrate(d);
  return d;
}

/* ---------------- PC とスマホの同期（phone-server.mjs 経由で開いたときだけ） ----------------
   サーバーの data/sync.json と、このブラウザの localStorage のうち、後から保存した方を使う。
   ファイルを直接開いたとき（file://）は何もしない。 */
const Sync = {
  on: typeof location !== 'undefined' && /^https?:$/.test(location.protocol),
  timer: null,
  busy: false,
  found: false,
  lastPull: 0,
  keyName: STORAGE_KEY + '.syncKey',
  atName: STORAGE_KEY + '.savedAt',
  device: (typeof navigator !== 'undefined' && /iPhone|iPad|Android/.test(navigator.userAgent)) ? 'スマホ' : 'PC',
  savedAt() { return Number(localStorage.getItem(this.atName) || 0); },
  setSavedAt(t) { localStorage.setItem(this.atName, String(t)); },
  key() { return localStorage.getItem(this.keyName) || ''; },
  askKey() {
    const k = (prompt('PC のサーバーの窓に出ている6桁の合言葉を入力（同期に使います）') || '').replace(/\D/g, '');
    if (k.length === 6) { localStorage.setItem(this.keyName, k); return true; }
    toast('合言葉が無いので、この端末の中だけに保存します');
    this.on = false;
    return false;
  },
  async call(method, body, retried) {
    if (!this.key() && !this.askKey()) return null;
    const r = await fetch('api/data', { method, headers: { 'Content-Type': 'application/json', 'X-Studio-Key': this.key() }, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
    if (r.status === 401) {
      localStorage.removeItem(this.keyName); toast('合言葉が違います');
      if (retried) { this.on = false; this.status('合言葉が違うので同期を止めた（この端末には保存済み。開き直すと再入力）'); return null; }
      return this.askKey() ? this.call(method, body, true) : null;
    }
    return r;
  },
  // PC のサーバー（phone-server.mjs）で開いたときだけ同期する。GitHub Pages などでは何もしない。
  async probe() {
    try { const r = await fetch('api/data', { cache: 'no-store' }); this.on = this.found = r.status === 401; }
    catch (e) { this.on = false; }
    return this.on;
  },
  schedule() { clearTimeout(this.timer); this.timer = setTimeout(() => this.push(), 700); },
  status(t) { $('headerStatus').textContent = t; },
  async push() {
    if (!this.on) return;
    try {
      const r = await this.call('PUT', { savedAt: this.savedAt(), device: this.device, data: S });
      if (!r) return;
      if (r.status === 409) { this.take(await r.json()); return; }
      if (!r.ok) throw new Error(r.status);
      this.status('PCと同期済み ' + new Date().toLocaleTimeString('ja-JP'));
    } catch (e) { this.status('同期できません（PCのサーバーが止まっている？）・この端末には保存済み'); }
  },
  take(remote) {
    S = adoptData(remote.data);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(S));
    this.setSavedAt(remote.savedAt);
    tagIndex = null;
    bootRender();
    this.status('同期済み（' + (remote.device || '別の端末') + 'の変更を読み込んだ）');
    toast((remote.device || '別の端末') + 'の変更を読み込んだ');
  },
  async pull() {
    if (!this.on || this.busy) return;
    this.busy = true; this.lastPull = Date.now();
    try {
      const r = await this.call('GET');
      if (!r) return;
      if (!r.ok) throw new Error(r.status);
      const remote = await r.json();
      if (remote.data && remote.savedAt > this.savedAt()) this.take(remote);
      else if (!remote.data || remote.savedAt < this.savedAt() || !localStorage.getItem(STORAGE_KEY)) { if (!this.savedAt()) this.setSavedAt(Date.now()); await this.push(); }
      else this.status('PCと同期済み');
    } catch (e) { this.status('同期できません（PCのサーバーが止まっている？）・この端末には保存済み'); }
    finally { this.busy = false; }
  },
};

/* ---------------- 参照ヘルパ ---------------- */
const cats = () => S.categories.slice().sort((a, b) => (a.order || 0) - (b.order || 0));
const catById = (id) => S.categories.find((c) => c.id === id) || { id: id, name: '(未分類)', order: 999 };
const promptById = (id) => S.prompts.find((p) => p.id === id);
const cpById = (id) => S.checkpoints.find((c) => c.id === id) || { id: 'none', name: '（指定なし）', pos: '', neg: '', note: '' };

/* 解析用インデックス：正規化タグ → プロンプト定義 */
function getIndex() {
  if (tagIndex) return tagIndex;
  tagIndex = new Map();
  // 1周目：タグ全体が一致する項目。2周目：「jacket, skirt」のような複数タグ項目の一部。
  // 単品の skirt があるときに、一組の項目の一部として拾わないよう全体一致を優先する。
  S.prompts.forEach((p) => {
    const whole = norm(p.en);
    if (whole && !tagIndex.has(whole)) tagIndex.set(whole, { p: p, partial: false });
  });
  S.prompts.forEach((p) => {
    const whole = norm(p.en);
    String(p.en).split(',').forEach((part) => {
      const k = norm(part);
      if (k && !tagIndex.has(k)) tagIndex.set(k, { p: p, partial: whole !== k });
    });
  });
  return tagIndex;
}

/* ---------------- タグ解析（強調・LoRA・BREAK対応） ---------------- */
/* カンマ（全角の「、」「，」も）と改行で、必ず別のタグとして区切る。括弧の中のカンマでも区切る。
   以前は括弧の中のカンマを区切らなかったため、閉じ忘れの ( や < が1つあると、それ以降が全部1つのタグになっていた。
   括弧でくくったまとまりは、区切った後もそれぞれに同じ強調が掛かるように書き直す：
     (a, b:1.2) → (a:1.2), (b:1.2)　　((a, b)) → ((a)), ((b))　　[a, b] → [a], [b]
   閉じ忘れの括弧は最後まで掛かる（A1111と同じ）。対応する開き括弧が無い閉じ括弧（1girl (cosplay) など）はタグの一部のまま。
   エスケープした括弧 \( \) はただの文字。LoRA呼び出し・BREAK・[a:b:0.5]（途中で切り替える書き方）はそのまま。 */
function splitTags(text) {
  const OPEN_OF = { ')': '(', ']': '[', '}': '{' };
  const CLOSE_OF = { '(': ')', '[': ']', '{': '}' };
  const pieces = String(text || '').replace(/[、，]/g, ',').split(/[,\n]/).map((s) => s.trim()).filter((s) => s !== '');
  const stack = [];   // いま開いている括弧 { ch, explicit }
  const items = [];
  pieces.forEach((s) => {
    if (/^<[^<>]*>$/.test(s) || /^break$/i.test(s) || /^\[[^\[\]]*:[^\[\]]*\]$/.test(s)) {
      items.push({ body: s, groups: [], keep: true });
      return;
    }
    let body = s;
    // 先頭の開き括弧
    while (/^[(\[{]/.test(body)) {
      stack.push({ ch: body[0], explicit: null });
      body = body.slice(1).trim();
    }
    // 末尾の閉じ括弧（外側から順に拾う。丸括弧の直前の :1.2 は明示の重み）
    const cands = [];
    let t = body;
    for (;;) {
      t = t.replace(/\s+$/, '');
      const last = t.slice(-1);
      if (!OPEN_OF[last] || t.slice(-2, -1) === '\\') break;
      let inner = t.slice(0, -1);
      let explicit = null;
      if (last === ')') {
        const m = inner.match(/:\s*(-?\d+(?:\.\d+)?)\s*$/);
        if (m) { explicit = parseFloat(m[1]); inner = inner.slice(0, m.index); }
      }
      cands.push({ ch: last, explicit: explicit });
      t = inner;
    }
    // 内側から順に、開いている括弧と対応が付くか。全部付くときだけ外す（付かない閉じ括弧はタグの一部）
    let ok = cands.length > 0;
    const tmp = stack.slice();
    for (let k = cands.length - 1; k >= 0 && ok; k--) {
      const top = tmp[tmp.length - 1];
      if (!top || top.ch !== OPEN_OF[cands[k].ch]) ok = false;
      else tmp.pop();
    }
    const groups = stack.slice();   // このタグに掛かっている括弧（同じものを参照するので、後で閉じたときの重みも反映される）
    if (ok) {
      for (let k = cands.length - 1; k >= 0; k--) {
        const g = stack.pop();
        if (cands[k].explicit !== null) g.explicit = cands[k].explicit;
      }
      body = t.trim();
    }
    items.push({ body: body, groups: groups });
  });
  return items.map((it) => {
    if (it.keep) return it.body;
    if (!it.body) return null;
    if (/^<[^<>]*>$/.test(it.body) || /^break$/i.test(it.body)) return it.body;   // 括弧の中のLoRA・BREAKは括弧を付けない
    const open = it.groups.map((g) => g.ch).join('');
    const close = it.groups.slice().reverse()
      .map((g) => (g.ch === '(' && g.explicit !== null ? ':' + g.explicit : '') + CLOSE_OF[g.ch]).join('');
    return open + it.body + close;
  }).filter((x) => x);
}

function parseToken(raw) {
  let t = raw.trim();
  const res = { raw: t, tag: t, weight: 1, type: 'tag' };

  const lora = t.match(/^<(lora|lyco|hypernet):([^:>]+)(?::([\d.]+))?(?::([\d.]+))?>$/i);
  if (lora) {
    res.type = 'lora';
    res.tag = lora[2];
    res.weight = lora[3] ? parseFloat(lora[3]) : 1;
    return res;
  }
  if (/^break$/i.test(t)) { res.type = 'break'; res.tag = 'BREAK'; return res; }
  if (/^<[^>]*>$/.test(t)) { res.type = 'other'; return res; }

  // 括弧をはがしながら重みを積む。
  // (tag:1.2) は「括弧の1.1倍」ではなく 1.2 そのものなので、明示指定を優先する。
  let w = 1;
  let hadBracket = false;
  let guard = 0;
  while (guard++ < 12) {
    const m1 = t.match(/^\((.*)\)$/s);
    const m2 = t.match(/^\[(.*)\]$/s);
    const m3 = t.match(/^\{(.*)\}$/s);
    let inner = null, base = 1;
    if (m1) { inner = m1[1].trim(); base = 1.1; }
    else if (m2) { inner = m2[1].trim(); base = 1 / 1.1; }
    else if (m3) { inner = m3[1].trim(); base = 1.05; }
    else break;
    hadBracket = true;
    const ex = inner.match(/^([^:]*):\s*(-?[\d.]+)$/s);
    if (ex) { t = ex[1].trim(); w *= parseFloat(ex[2]); }
    else { t = inner; w *= base; }
  }
  if (!hadBracket) {
    // ComfyUI などで括弧なしの tag:1.2 と書かれている場合の保険
    const explicit = t.match(/^([^:]*):\s*(-?[\d.]+)$/s);
    if (explicit && Math.abs(parseFloat(explicit[2])) <= 3) {
      t = explicit[1].trim();
      w = parseFloat(explicit[2]);
    }
  }
  res.tag = t;
  res.weight = Math.round(w * 100) / 100;
  return res;
}

function parsePrompt(text) {
  return splitTags(String(text || '')).map(parseToken).filter((t) => t.tag !== '');
}

/* ---------------- タブ ---------------- */
function initTabs() {
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => showTab(btn.dataset.tab));
  });
}
function showTab(name) {
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('is-active', b.dataset.tab === name));
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('is-active', p.id === 'panel-' + name));
  document.body.dataset.tab = name;
  if (name === 'manage') { renderCatTable(); renderPmTable(); renderCpList(); }
  if (name === 'recipes') renderRecipes();
  if (name === 'settings') renderStat();
}

/* ---------------- 作成タブ（三面作業台） ---------------- */
// 21ジャンルを6グループにまとめて、階層を「グループ → ジャンル」の2段に抑える。
// ユーザーが辞書で足したジャンルは「仕上げ・その他」に入る。
const GROUPS = [
  { id: 'base',   name: '基本',         cats: ['modelbase', 'quality', 'artist', 'count', 'rating'] },
  { id: 'person', name: '人物',         cats: ['charset', 'age', 'body', 'hairstyle', 'haircolor', 'eyecolor', 'face'] },
  { id: 'outfit', name: '服とポーズ',   cats: ['outfit', 'outer', 'tops', 'bottoms', 'shoes', 'accessory', 'garment', 'pose'] },
  { id: 'comp',   name: '構図',         cats: ['camera', 'preset'] },
  { id: 'style',  name: '画風と空気',   cats: ['style', 'bg', 'light', 'mood', 'era'] },
  { id: 'finish', name: '仕上げ・その他', cats: ['etc', 'negset', 'negq', 'negbody', 'negface', 'negframe', 'negtext', 'negstyle', 'negcolor', 'negextra', 'negnsfw', 'negmodel', 'neg'] }
];
const groupOf = (catId) => (GROUPS.find((g) => g.cats.includes(catId)) || GROUPS[GROUPS.length - 1]).id;
const groupById = (id) => GROUPS.find((g) => g.id === id) || GROUPS[0];
const catsOfGroup = (gid) => cats().filter((c) => groupOf(c.id) === gid);
const toneOf = (catId) => (catById(catId).negative ? 'neg' : groupOf(catId));

// 色のタグには色見本を付ける（キーは norm() 済みの英語タグ）
const SWATCH = {
  'black hair': '#23232B', 'brown hair': '#6B4630', 'blonde hair': '#E8C872',
  'silver hair': 'linear-gradient(135deg,#E4E8EE,#AEB5C1)', 'white hair': '#F4F4F1', 'grey hair': '#9A9EA6',
  'red hair': '#C43A30', 'orange hair': '#E07B2A', 'pink hair': '#F2A7C3', 'purple hair': '#8E6CC0',
  'blue hair': '#4A7BD0', 'green hair': '#4E9E6A',
  'gradient hair': 'linear-gradient(180deg,#4A7BD0,#F2A7C3)',
  'two-tone hair': 'linear-gradient(90deg,#23232B 50%,#E4E8EE 50%)',
  'streaked hair': 'repeating-linear-gradient(90deg,#23232B 0 4px,#E07B2A 4px 6px)',
  'black eyes': '#1E1E24', 'brown eyes': '#5A3A28', 'blue eyes': '#3C7FD6', 'green eyes': '#3F9C62',
  'red eyes': '#C8363A', 'yellow eyes': '#E3C23A', 'golden eyes': '#D9A520', 'purple eyes': '#8A5CC4',
  'pink eyes': '#E98BB0', 'grey eyes': '#8C929C',
  'heterochromia': 'linear-gradient(90deg,#3C7FD6 50%,#D9A520 50%)',
  'glowing eyes': 'radial-gradient(circle,#FFFFFF 15%,#6FE3FF 60%,#1C6F9A)',
  // 色名で指定する髪・瞳（ai.joho.info の色プロンプト集より）
  'charcoal gray hair': '#36454F',
  'ivory black hair': '#2B2A28',
  'taupe hair': '#8B7E74',
  'snow white hair': '#FAFAFA',
  'milky white hair': '#F5F0E6',
  'pearl white hair': '#EDE6DB',
  'crimson hair': '#A6192E',
  'garnet hair': '#7B1E2B',
  'magenta hair': '#D6006E',
  'rose red hair': '#C21E56',
  'ruby hair': '#9B111E',
  'scarlet hair': '#E32227',
  'strawberry hair': '#E05263',
  'wine red hair': '#722F37',
  'azalea hair': '#F19CBB',
  'apricot hair': '#ED9A5B',
  'burnt sienna hair': '#8A3324',
  'cinnamon hair': '#7B3F00',
  'tangerine hair': '#F28500',
  'vermilion hair': '#E34234',
  'persimmon orange hair': '#EC6D3F',
  'bister hair': '#3D2B1F',
  'camel hair': '#C19A6B',
  'chocolate hair': '#5A3A22',
  'hazel brown hair': '#A67B5B',
  'henna hair': '#B55A30',
  'khaki hair': '#C3B091',
  'sepia hair': '#704214',
  'terracotta hair': '#C06A4E',
  'umber hair': '#635147',
  'beige hair': '#E8DCC0',
  'maize hair': '#F2D16B',
  'primrose yellow hair': '#F6E27F',
  'marigold hair': '#EAA221',
  'aquamarine hair': '#6FD6C0',
  'celadon hair': '#ACE1AF',
  'emerald hair': '#50C878',
  'forest green hair': '#2E6B3E',
  'leaf green hair': '#5BA85A',
  'viridian hair': '#40826D',
  'aqua hair': '#5CC8D0',
  'cerulean hair': '#3AA0E8',
  'light blue hair, cerulean hair': '#3AA0E8',
  'cyan hair': '#23B5D3',
  'frosty blue hair': '#A6C8E0',
  'indigo hair': '#3F3F8F',
  'navy blue hair': '#1B2A4E',
  'dark blue hair, navy blue hair': '#1B2A4E',
  'ultramarine hair': '#2E45D8',
  'blue hair, ultramarine hair': '#2E45D8',
  'wedgewood blue hair': '#6E8FAF',
  'azure hair': '#2E8BF5',
  'claret hair': '#7F1734',
  'crocus hair': '#B39DDB',
  'iris hair': '#6A5ACD',
  'lavender hair': '#C9B6E4',
  'violet hair': '#8F5BD4',
  'wistaria hair': '#A48BD0',
  'peony hair': '#E36B8C',
  'charcoal gray eyes': '#36454F',
  'silver eyes': 'linear-gradient(135deg,#E4E8EE,#AEB5C1)',
  'crimson eyes': '#A6192E',
  'garnet eyes': '#7B1E2B',
  'magenta eyes': '#D6006E',
  'rose red eyes': '#C21E56',
  'ruby eyes': '#9B111E',
  'scarlet eyes': '#E32227',
  'wine red eyes': '#722F37',
  'orange eyes': '#E07B2A',
  'cinnamon eyes': '#7B3F00',
  'tangerine eyes': '#F28500',
  'vermilion eyes': '#E34234',
  'chocolate eyes': '#5A3A22',
  'hazel eyes': '#A67B5B',
  'sepia eyes': '#704214',
  'maize eyes': '#F2D16B',
  'marigold eyes': '#EAA221',
  'aquamarine eyes': '#6FD6C0',
  'celadon eyes': '#ACE1AF',
  'emerald eyes': '#50C878',
  'forest green eyes': '#2E6B3E',
  'leaf green eyes': '#5BA85A',
  'viridian eyes': '#40826D',
  'aqua eyes': '#5CC8D0',
  'cerulean eyes': '#3AA0E8',
  'light blue eyes, cerulean eyes': '#3AA0E8',
  'cyan eyes': '#23B5D3',
  'frosty blue eyes': '#A6C8E0',
  'indigo eyes': '#3F3F8F',
  'navy blue eyes': '#1B2A4E',
  'dark blue eyes, navy blue eyes': '#1B2A4E',
  'ultramarine eyes': '#2E45D8',
  'blue eyes, ultramarine eyes': '#2E45D8',
  'wedgewood blue eyes': '#6E8FAF',
  'azure eyes': '#2E8BF5',
  'claret eyes': '#7F1734',
  'crocus eyes': '#B39DDB',
  'iris eyes': '#6A5ACD',
  'lavender eyes': '#C9B6E4',
  'violet eyes': '#8F5BD4',
  'wistaria eyes': '#A48BD0',
  'peony eyes': '#E36B8C'
};

/* 服の修飾（形・色・柄）。Danbooruでは red dress / striped shirt / sleeveless dress のように
   服の直前に付ける。服装・服のパーツのタグだけに付けられる（t-shirt, jeans のような複数タグの項目は除く）。 */
// 服のジャンル（garment は旧「服のパーツ・小物」。自分で足したタグが残っている人のために含める）
const MOD_CATS = ['outfit', 'outer', 'tops', 'bottoms', 'shoes', 'accessory', 'garment'];
// 旧データのネガタグをどのジャンルへ移すか（2026-09-21-negative-split で使う）
const NEG_MOVE = {
  "worst quality": "negq",
  "low quality": "negq",
  "normal quality": "negq",
  "bad quality": "negq",
  "lowres": "negq",
  "blurry": "negq",
  "jpeg artifacts": "negq",
  "bad anatomy": "negbody",
  "bad hands": "negbody",
  "missing fingers": "negbody",
  "extra digits": "negbody",
  "extra limbs": "negbody",
  "mutated hands": "negbody",
  "text": "negtext",
  "watermark": "negtext",
  "signature": "negtext",
  "username": "negtext",
  "cropped": "negframe",
  "out of frame": "negframe",
  "multiple views": "negframe",
  "censored": "negstyle",
  "monochrome, greyscale": "negstyle",
  "realistic": "negstyle",
  "sketch": "negstyle",
  "anti aliasing": "negstyle",
  "gradient": "negstyle",
  "smooth shading": "negstyle",
  "drop shadow": "negstyle",
  "depth of field": "negstyle",
  "3d": "negstyle",
  "photorealistic": "negstyle",
  "painterly": "negstyle",
  "simple background": "negextra",
  "score 6, score 5, score 4": "negmodel",
  "source furry": "negmodel",
  "source pony": "negmodel",
  "easynegative": "negmodel"
};

// 旧データの服タグをどのジャンルへ移すか（MIGRATIONS の 2026-09-11-clothes-split で使う）
const CLOTHES_MOVE = {
  'blazer': 'outer', 'hoodie': 'outer', 'coat': 'outer', 'lab coat': 'outer', 'jacket': 'outer', 'cardigan': 'outer', 'vest': 'outer', 'cape': 'outer',
  'shirt': 'tops', 'collared shirt': 'tops', 'sweater': 'tops', 'sailor collar': 'tops',
  'skirt': 'bottoms', 'pleated skirt': 'bottoms', 'miniskirt': 'bottoms', 'long skirt': 'bottoms', 'shorts': 'bottoms', 'pants': 'bottoms',
  'shoes': 'shoes', 'loafers': 'shoes', 'boots': 'shoes', 'high heels': 'shoes', 'sneakers': 'shoes',
  'thighhighs': 'shoes', 'kneehighs': 'shoes', 'socks': 'shoes', 'pantyhose': 'shoes',
  'necktie': 'accessory', 'bowtie': 'accessory', 'neck ribbon': 'accessory', 'hair ribbon': 'accessory', 'hair bow': 'accessory',
  'hairband': 'accessory', 'hat': 'accessory', 'beret': 'accessory', 'gloves': 'accessory', 'scarf': 'accessory', 'choker': 'accessory', 'apron': 'accessory'
};
const MOD_ORDER = ['shape', 'color', 'pattern'];
const MODS = {
  shape: { label: '形', items: [
    ['sleeveless', 'ノースリーブ'], ['off-shoulder', 'オフショルダー'], ['see-through', '透け'],
    ['oversized', 'オーバーサイズ'], ['torn', '破れ']
  ] },
  color: { label: '色', items: [
    ['white', '白', '#F4F4F1'], ['black', '黒', '#23232B'], ['grey', 'グレー', '#9A9EA6'], ['red', '赤', '#C43A30'],
    ['pink', 'ピンク', '#F2A7C3'], ['orange', 'オレンジ', '#E07B2A'], ['yellow', '黄', '#E8C84A'], ['green', '緑', '#4E9E6A'],
    ['aqua', '水色', '#5CC8D0'], ['blue', '青', '#4A7BD0'], ['purple', '紫', '#8E6CC0'], ['brown', '茶', '#6B4630'],
    ['multicolored', '多色', 'conic-gradient(#C43A30,#E8C84A,#4E9E6A,#4A7BD0,#8E6CC0,#C43A30)']
  ] },
  pattern: { label: '柄・装飾', items: [
    ['striped', 'ストライプ'], ['plaid', 'チェック'], ['polka dot', '水玉'], ['floral print', '花柄'],
    ['frilled', 'フリル'], ['lace-trimmed', 'レース縁']
  ] }
};
const promptOf = (s) => (s.pid && S ? promptById(s.pid) : null) || {};
// 複数タグの項目には付けない。ただし pick の項目は先頭が服なので付けられる。plain は服そのものではないタグ
const canMod = (s) => MOD_CATS.includes(s.cat) && !promptOf(s).plain && (!String(s.en).includes(',') || !!promptOf(s).pick);
/* 同じ pick の組で既に選ばれている項目（3択を差し替えるため） */
const rivalOf = (list, p, pickOf) => (p.pick ? list.find((s) => s.pid !== p.id && pickOf(s) === p.pick) : undefined);
const modSplit = () => !!(S && S.settings && S.settings.modSplit);

function modEn(mods) {
  const w = [];
  if (!mods) return w;
  if (mods.free && mods.free.trim()) w.push(mods.free.trim());
  MOD_ORDER.forEach((k) => { if (mods[k]) w.push(mods[k]); });
  return w;
}
function modJa(mods) {
  const w = [];
  if (!mods) return '';
  if (mods.free && mods.free.trim()) w.push(mods.free.trim());
  MOD_ORDER.forEach((k) => {
    const it = mods[k] && MODS[k].items.find((x) => x[0] === mods[k]);
    if (it) w.push(it[1]);
  });
  return w.join('・');
}
function labelJa(s) {
  const j = modJa(s.mods);
  return j ? j + 'の' + s.ja : s.ja;
}
/* 修飾を付けた出力用の文字列。split=true なら「red skirt, plaid skirt」と分ける */
function tagText(s, split) {
  const w = modEn(s.mods);
  if (!w.length) return s.en;
  if (!split) return w.join(' ') + ' ' + s.en;
  // 複数タグの項目は先頭の服にだけ修飾を付ける
  const [head, ...rest] = String(s.en).split(/,\s*/);
  return w.map((x) => x + ' ' + head).concat(rest).join(', ');
}
/* 「red plaid skirt」→ スカート＋{色:赤, 柄:チェック}。服以外（red hair 等）は対象外 */
function matchWithMods(tag) {
  const words = norm(tag).split(' ');
  const lookup = (w) => {
    for (const k of MOD_ORDER) {
      if (MODS[k].items.some((x) => x[0] === w)) return k;
    }
    return null;
  };
  const mods = {};
  let i = 0;
  while (i < words.length - 1) {
    let k = null, len = 0;
    if (i + 2 < words.length && lookup(words[i] + ' ' + words[i + 1])) { k = lookup(words[i] + ' ' + words[i + 1]); len = 2; }
    else if (lookup(words[i])) { k = lookup(words[i]); len = 1; }
    if (!k || mods[k]) break;
    mods[k] = words.slice(i, i + len).join(' ');
    i += len;
  }
  if (!i) return null;
  const hit = getIndex().get(words.slice(i).join(' '));
  if (!hit || !MOD_CATS.includes(hit.p.cat)) return null;
  return { p: hit.p, mods: mods };
}

/* CLIPトークン数（clip-count.js が読めないときだけ概算に落ちる） */
function tokensOf(text) {
  if (typeof ClipCount !== 'undefined' && ClipCount.ready) return ClipCount.count(text);
  return Math.round(String(text).split(/[\s,]+/).filter(Boolean).length * 1.35);
}
/* プロンプト全体のトークン数。A1111と同じく強調の括弧と数値は数えず、LoRA呼び出しは除き、
   BREAK で75トークンのチャンクを区切り直す。区切りのカンマは1つ1トークン。 */
function promptTokens(text) {
  const segs = [0];
  let first = true;
  parsePrompt(text).forEach((t) => {
    if (t.type === 'break') { segs.push(0); first = true; return; }
    if (t.type !== 'tag') return;
    segs[segs.length - 1] += tokensOf(t.tag) + (first ? 0 : 1);
    first = false;
  });
  const total = segs.reduce((a, b) => a + b, 0);
  const chunks = segs.reduce((n, s) => n + Math.max(1, Math.ceil(s / 75)), 0);
  return { total: total, chunks: chunks, over: segs.some((s) => s > 75) };
}
function itemTokens(text) {
  const t = parseToken(text);
  return t.type === 'tag' ? tokensOf(t.tag) : 0;
}

/* ---------- BREAK の提案と自動挿入 ----------
   BREAK は A1111 / Forge 系の書き方で、そこで75トークンのチャンクを区切り直す。
   NovelAI・Flux・DALL·E には無い（自然文または独自UI）ので提案しない。 */
const NO_BREAK_CP = ['novelai', 'flux', 'dalle'];
const breakUsable = (cp) => !NO_BREAK_CP.includes(cp.id);
const breakMode = () => (S && S.settings && S.settings.breakMode) || 'off';

/* 色移り対策で見る「色」：髪・目の色（body）と、色を付けた服（cloth） */
function colorKind(s) {
  if (s.cat === 'haircolor' || s.cat === 'eyecolor') return 'body';
  if (MOD_CATS.includes(s.cat) && s.mods && s.mods.color) return 'cloth';
  return null;
}

/* BREAK を入れるとよい位置。after=i は「parts[i] の後ろ」。既にある BREAK の区間ごとに見る。
   ・overflow     … 75を超える区間は、75以内で最後の「種類の境目」（人物→服など）で区切る。
                     境目が30トークン以上手前ならチャンクが小さくなりすぎるので、タグの境目で区切る（overflow-tag）
   ・color        … 髪・目の色と服の色が同じ区間にあれば、人物と服の境目で区切る（経験則。withColor のときだけ）
   ・color-mixed  … 同上だが並びが混ざっていて境目が決まらない（after=-1。並べ替えを勧める） */
function planBreaks(parts, withColor) {
  const out = [];
  const tok = (p) => { const t = parseToken(p.text); return t.type === 'tag' ? tokensOf(t.tag) : 0; };
  const grp = (p) => (p.tone === 'req' ? 'base' : p.tone);
  const cum = (start, k) => {
    let n = 0;
    for (let x = start; x <= k; x++) n += tok(parts[x]) + (x === start ? 0 : 1);
    return n;
  };

  const overflow = (start, end) => {
    while (end - start > 1 && cum(start, end - 1) > 75) {
      let lastGroup = -1, lastTag = -1;
      for (let k = start; k < end - 1; k++) {
        if (cum(start, k) > 75) break;
        lastTag = k;
        if (grp(parts[k]) !== grp(parts[k + 1])) lastGroup = k;
      }
      if (lastTag < 0) return; // 1タグだけで75を超える：区切りようがない
      const useGroup = lastGroup >= 0 && cum(start, lastGroup) >= 45;
      const k = useGroup ? lastGroup : lastTag;
      out.push({ after: k, reason: useGroup ? 'overflow' : 'overflow-tag', tokens: cum(start, k) });
      start = k + 1;
    }
  };

  const segment = (a, b) => {
    if (b - a < 1) return;
    const cuts = [];
    if (withColor) {
      const colors = parts.slice(a, b).map((p) => p.color || null);
      const lastBody = colors.lastIndexOf('body');
      const firstCloth = colors.indexOf('cloth');
      if (lastBody >= 0 && firstCloth > lastBody) {
        for (let x = a + lastBody; x < a + firstCloth; x++) {
          if (grp(parts[x]) !== grp(parts[x + 1])) { cuts.push({ after: x, reason: 'color', tokens: cum(a, x) }); break; }
        }
      } else if (lastBody >= 0 && firstCloth >= 0) {
        out.push({ after: -1, reason: 'color-mixed', tokens: 0 });
      }
    }
    let start = a;
    cuts.forEach((c) => { out.push(c); overflow(start, c.after + 1); start = c.after + 1; });
    overflow(start, b);
  };

  let a = 0;
  for (let b = 0; b <= parts.length; b++) {
    if (b < parts.length && parseToken(parts[b].text).type !== 'break') continue;
    segment(a, b);
    a = b + 1;
  }
  return out.sort((x, y) => x.after - y.after);
}

/* 人物が2人以上か（1girl と 1boy の組み合わせ、2girls / multiple boys など） */
function hasMultipleCharacters(items) {
  const txt = items.filter((s) => s.cat === 'count').map((s) => norm(s.en)).join(', ');
  return /\b([2-9]|multiple) ?(girls|boys|others)\b/.test(txt) || (/\b1girl\b/.test(txt) && /\b1boy\b/.test(txt));
}

let activeGroup = 'base';
let activeCat = null;
let openMod = null;   // 色・柄エディタを開いている選択中リストの行

/* ひらがな・カタカナを区別せずに探す */
function kana(s) {
  return String(s || '').toLowerCase().replace(/[ァ-ヶ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}
function matchPrompt(p, q) {
  if (!q) return true;
  const k = kana(q);
  return norm(p.en).includes(norm(q)) || kana(p.ja).includes(k) || kana(p.note).includes(k);
}

function renderCheckpointSelects() {
  const opts = S.checkpoints.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  $('buildCheckpoint').innerHTML = opts;
  $('anaCheckpoint').innerHTML = opts;
  $('buildCheckpoint').value = S.settings.checkpoint || (S.checkpoints[0] || { id: '' }).id;
  $('anaCheckpoint').value = $('buildCheckpoint').value;
  renderCheckpointInfo();
}

function renderCheckpointInfo() {
  const cp = cpById($('buildCheckpoint').value);
  let h = '';
  if (cp.pos) h += `<div><span class="req-k">ポジティブの先頭に入る</span><code>${esc(cp.pos)}</code></div>`;
  if (cp.neg) h += `<div class="neg"><span class="req-k">ネガティブに入る</span><code>${esc(cp.neg)}</code></div>`;
  if (!cp.pos && !cp.neg) h += '<div class="req-k">このモデルには必須プロンプトを登録していない（辞書タブで登録できる）。</div>';
  if (cp.note) h += `<p class="req-note">${esc(cp.note)}</p>`;
  $('requiredBox').innerHTML = h;
}

function selCountByCat() {
  const m = {};
  sel.forEach((s) => { m[s.cat] = (m[s.cat] || 0) + 1; });
  return m;
}

function renderRail() {
  const m = selCountByCat();
  const searching = !!$('promptSearch').value.trim();
  $('rail').innerHTML = GROUPS.map((g) => {
    const list = catsOfGroup(g.id);
    if (!list.length) return '';
    const total = list.reduce((n, c) => n + (m[c.id] || 0), 0);
    const open = !searching && g.id === activeGroup;
    return `<div class="rail-grp${open ? ' is-open' : ''}">
      <button type="button" class="rail-head" data-group="${g.id}"><i class="dot bg-${g.id}"></i>${esc(g.name)}${total ? `<em>${total}</em>` : ''}</button>
      ${list.map((c) => {
        const n = m[c.id] || 0;
        const ng = c.exclusive && n > 1;
        return `<button type="button" class="rail-item${open && c.id === activeCat ? ' is-active' : ''}" data-cat="${esc(c.id)}"><span>${esc(c.name)}</span>${n ? `<em${ng ? ' class="is-ng" title="1つだけ推奨のジャンルに複数入っている"' : ''}>${n}</em>` : ''}</button>`;
      }).join('')}
    </div>`;
  }).join('');
}

/* 服のジャンルごとの色。選ぶと、そのジャンルで選択中のタグと、これから足すタグに色が付く。
   1つだけ違う色にしたいときは選択中リストの「色・柄」で上書きする。 */
let genreColor = {};
function genreColorHTML(c) {
  const cur = genreColor[c.id] || '';
  const inCat = sel.filter((s) => s.cat === c.id && canMod(s));
  const colors = new Set(inCat.map((s) => (s.mods && s.mods.color) || ''));
  const mixed = inCat.length > 0 && (colors.size > 1 || !colors.has(cur));
  return `<div class="genre-color" data-cat="${esc(c.id)}"><span class="gc-k">${esc(c.name)}の色</span>` +
    `<button type="button" data-gc="" class="${cur ? '' : 'is-on'}">なし</button>` +
    MODS.color.items.map((it) =>
      `<button type="button" data-gc="${esc(it[0])}" class="${cur === it[0] ? 'is-on' : ''}" title="${esc(it[0])}"><i class="sw" style="background:${it[2]}"></i>${esc(it[1])}</button>`
    ).join('') +
    (mixed ? '<span class="gc-note">選択中のタグに個別の色がある</span>' : '') +
    '</div>';
}
function setGenreColor(cat, color) {
  if (color) genreColor[cat] = color;
  else delete genreColor[cat];
  sel.forEach((s) => {
    if (s.cat !== cat || !canMod(s)) return;
    s.mods = Object.assign({}, s.mods);
    if (color) s.mods.color = color;
    else delete s.mods.color;
    if (!modEn(s.mods).length) delete s.mods;
  });
}
function withGenreColor(item) {
  const c = genreColor[item.cat];
  if (c && canMod(item)) item.mods = Object.assign({}, item.mods, { color: c });
  return item;
}

function chipHTML(p, st) {
  const on = st.on;
  const sw = SWATCH[norm(p.en)];
  const unfit = unfitFor(p.en, $('buildCheckpoint').value);
  const title = (p.note ? p.en + '\n' + p.note : p.en) + (isExpandable(p) ? '\n押すと中のタグが1つずつ選ばれる' : '')
    + (unfit ? '\nこのモデルでは効きにくい（' + unfit + ' 向けのタグ）' : '');
  const count = st.part ? `<i class="chip-count">${st.part[0]}/${st.part[1]}</i>`
    : isExpandable(p) ? `<i class="chip-count">${splitTags(p.en).length}タグ</i>` : '';
  return `<button type="button" class="chip${on ? ' is-on' : ''}${st.part ? ' is-part' : ''}${unfit ? ' is-unfit' : ''}" data-pid="${esc(p.id)}" aria-pressed="${on}" title="${esc(title)}">` + count +
    (unfit ? `<i class="chip-unfit" aria-hidden="true">別モデル用</i>` : '') +
    (sw ? `<span class="sw" style="background:${sw}"></span>` : '') +
    `<span class="chip-txt"><b>${esc(p.ja)}</b><small>${esc(p.en)}</small></span>` +
    (p.note ? '<i class="chip-note" aria-hidden="true">※</i>' : '') +
    '</button>';
}

function renderPick() {
  const q = $('promptSearch').value.trim();
  const list = q ? cats() : catsOfGroup(activeGroup);
  const selIds = new Set(sel.map((s) => s.pid));
  const coveredPos = coveredKeys(false);
  const coveredNeg = coveredKeys(true);
  const m = selCountByCat();
  let html = q ? '' : `<div class="pick-group"><h2>${esc(groupById(activeGroup).name)}</h2><span>${list.map((c) => esc(c.name)).join(' ・ ')}</span></div>`;
  let hits = 0;
  list.forEach((c) => {
    const ps = S.prompts.filter((p) => p.cat === c.id && matchPrompt(p, q));
    if (q && !ps.length) return;
    hits += ps.length;
    const n = m[c.id] || 0;
    let badge = '';
    if (c.exclusive) badge += n > 1 ? `<span class="badge is-ng">${n}個選択中 ・ ふつうは1つ</span>` : '<span class="badge">1つだけ推奨</span>';
    if (c.negative) badge += '<span class="badge is-neg">ネガティブ欄に入る</span>';
    if (MOD_CATS.includes(c.id)) badge += '<span class="badge is-mod">色・柄を付けられる</span>';
    html += `<section class="pick-cat" id="cat-${esc(c.id)}">
      <div class="pick-head"><h3>${esc(c.name)}</h3>${badge}${q ? `<span class="pick-in">${esc(groupById(groupOf(c.id)).name)}</span>` : ''}</div>
      ${c.desc && !q ? `<p class="pick-desc">${esc(c.desc)}</p>` : ''}
      ${MOD_CATS.includes(c.id) && !q ? genreColorHTML(c) : ''}
      <div class="chips">${ps.map((p) => chipHTML(p, chipState(p, selIds, isNegCat(p.cat) ? coveredNeg : coveredPos))).join('') || '<p class="note">まだタグがない。辞書タブで追加できる。</p>'}</div>
    </section>`;
  });
  if (q && !hits) html = `<p class="pick-empty">「${esc(q)}」に一致するタグがない。右の自由入力からそのまま足せる。</p>`;
  $('categoryList').innerHTML = html;
}

function renderCategories() { renderRail(); renderPick(); }

function fmtWeight(w) {
  const s = String(Math.round(w * 100) / 100);
  return s.includes('.') ? s : s + '.0';
}

function modEditorHTML(s, i) {
  const m = s.mods || {};
  return `<div class="mod-editor" data-i="${i}">` +
    MOD_ORDER.map((k) => `<div class="mod-row"><span class="mod-k">${MODS[k].label}</span><div class="mod-opts">` +
      `<button type="button" data-mod="${k}" data-val="" data-i="${i}" class="${m[k] ? '' : 'is-on'}">なし</button>` +
      MODS[k].items.map((it) =>
        `<button type="button" data-mod="${k}" data-val="${esc(it[0])}" data-i="${i}" class="${m[k] === it[0] ? 'is-on' : ''}" title="${esc(it[0])}">` +
        (it[2] ? `<i class="sw" style="background:${it[2]}"></i>` : '') + `${esc(it[1])}</button>`
      ).join('') +
      '</div></div>').join('') +
    `<div class="mod-row"><span class="mod-k">自由</span><input type="text" data-mod-free data-i="${i}" value="${esc(m.free || '')}" placeholder="英語で前に付く（例: gold trim）"></div>` +
    '</div>';
}

function renderSelected() {
  const box = $('selectedList');
  // 自動で並べる：描き直すたびに推奨順へ（色・柄エディタを開いている行は並べ替え後も同じタグに付ける）
  if (S.settings.autoSort && sel.length > 1) {
    const openObj = openMod !== null ? sel[openMod] : null;
    sortSelection();
    if (openObj) openMod = sel.indexOf(openObj);
  }
  $('sortSel').hidden = !!S.settings.autoSort;
  $('selCount').textContent = sel.length;
  if ($('mbarCount')) $('mbarCount').textContent = sel.length;
  if (!sel.length) { openMod = null; box.innerHTML = '<p class="sel-empty">中央のタグを押すと、ここに並ぶ。</p>'; return; }
  const split = modSplit();
  box.innerHTML = sel.map((s, i) => {
    const text = tagText(s, split);
    const hasMod = modEn(s.mods).length > 0;
    const isBreak = norm(s.en) === 'break';
    // 1行目：日本語名（省略しない）とトークン数。2行目：実際に出力される英語と操作ボタン
    let h = `<div class="sel-item" data-i="${i}">
      <i class="dot bg-${isBreak ? 'break' : toneOf(s.cat)}" title="${esc(isBreak ? 'BREAK' : catById(s.cat).name)}"></i>
      <span class="sel-top"><b class="sel-ja">${esc(labelJa(s))}</b><span class="sel-tk" title="CLIPトークン数（区切りのカンマは含まない）">${isBreak ? 'チャンクの区切り' : itemTokens(text) + ' トークン'}</span></span>
      <small class="sel-en" title="${esc(text)}">${esc(text)}</small>
      <span class="sel-ctl">
        ${canMod(s) ? `<button type="button" class="sel-mod${hasMod ? ' is-set' : ''}" data-act="mod" data-i="${i}" aria-expanded="${openMod === i}">色・柄</button>` : ''}
        ${isBreak ? '' : `<span class="stepper"><button type="button" data-act="minus" data-i="${i}" aria-label="${esc(s.ja)}を弱める">−</button><span class="w${s.weight === 1 ? '' : ' is-set'}">${fmtWeight(s.weight)}</span><button type="button" data-act="plus" data-i="${i}" aria-label="${esc(s.ja)}を強める">＋</button></span>`}
        ${S.settings.autoSort ? '' : `<span class="sel-move"><button type="button" data-act="up" data-i="${i}" aria-label="前へ">↑</button><button type="button" data-act="down" data-i="${i}" aria-label="後ろへ">↓</button></span>`}
        <button type="button" class="sel-del" data-act="del" data-i="${i}" aria-label="${esc(s.ja)}を外す">×</button>
      </span>
    </div>`;
    if (openMod === i && canMod(s)) h += modEditorHTML(s, i);
    return h;
  }).join('');
}

function applyTextOptions(s) {
  let t = s;
  if ($('optSpaceUnderscore').checked) t = t.replace(/_/g, ' ');
  if ($('optLowercase').checked) t = t.toLowerCase();
  return t;
}

/* 出力を組み立てる。parts は色分け表示用、pos/neg はコピーする文字列 */
function compose() {
  const cp = cpById($('buildCheckpoint').value);
  let items = sel.slice();
  if ($('optQualityFirst').checked) {
    items = items.filter((s) => s.cat === 'quality').concat(items.filter((s) => s.cat !== 'quality'));
  }
  const posParts = [];
  const negParts = [];
  const req = (str) => splitTags(str).map((t) => ({ text: t, tone: 'req', w: 1 }));
  if (cp.pos) posParts.push(...req(cp.pos));
  if (cp.neg) negParts.push(...req(cp.neg));
  // 同じタグを二重に出さない：モデル必須・セット項目（1girl, solo など）・自由入力と重なった分は、先に出た方だけ残す。
  // 重みを付けたものは意図があるので残す。ポジとネガは別々に見る。
  const seenPos = new Set();
  const seenNeg = new Set();
  posParts.forEach((p) => dropSeen(p.text, seenPos, []));
  negParts.forEach((p) => dropSeen(p.text, seenNeg, []));
  const dupes = [];
  const split = modSplit();
  items.forEach((s) => {
    const isBreak = norm(s.en) === 'break';
    const seen = catById(s.cat).negative ? seenNeg : seenPos;
    let text = isBreak ? 'BREAK' : applyTextOptions(tagText(s, split));
    if (!isBreak) {
      if (s.weight === 1) text = dropSeen(text, seen, dupes);
      else dropSeen(text, seen, []);
      if (!text) return;
    }
    const part = {
      text: text,
      tone: isBreak ? 'break' : toneOf(s.cat),
      w: isBreak ? 1 : s.weight,
      color: colorKind(s),
      si: sel.indexOf(s)   // 「ここに入れる」で選択中リストのどこに BREAK を差し込むかに使う
    };
    (catById(s.cat).negative ? negParts : posParts).push(part);
  });

  // BREAK：提案（plan）はいつも作る。自動モードなら autoPlan の位置に実際に入れる（選択中リストは触らない）
  const mode = breakMode();
  const usable = breakUsable(cp);
  const autoPlan = usable && mode !== 'off' ? planBreaks(posParts, mode === 'color').filter((b) => b.after >= 0) : [];
  let plan = [];
  if (usable) {
    const full = planBreaks(posParts, true);
    plan = mode === 'off' ? full
      : autoPlan.concat(full.filter((b) => (mode === 'auto' ? b.reason.startsWith('color') : b.reason === 'color-mixed')));
  }
  let outPos = posParts;
  if (autoPlan.length) {
    const after = new Set(autoPlan.map((b) => b.after));
    outPos = [];
    posParts.forEach((p, i) => {
      outPos.push(p);
      if (after.has(i)) outPos.push({ text: 'BREAK', tone: 'break', w: 1, auto: true });
    });
  }

  const str = (a) => a.map((p) => (p.w === 1 ? p.text : '(' + p.text + ':' + p.w + ')')).join(', ');
  return {
    pos: str(outPos), neg: str(negParts), posParts: outPos, negParts: negParts,
    planParts: posParts, plan: plan, autoPlan: autoPlan, dupes: dupes
  };
}

/* 色分け表示。75トークンを越えたタグの後ろに目印、BREAK候補の位置に破線の目印を入れる */
function partsHTML(parts, markChunks, hints) {
  if (!parts.length) return '<span class="c">（まだ空）</span>';
  let acc = 0;
  let nextMark = 75;
  let first = true;
  return parts.map((p, i) => {
    const t = `<span class="t-${p.tone}${p.auto ? ' is-auto' : ''}"${p.auto ? ' title="自動で入れたBREAK（選択中リストには入らない）"' : ''}>${esc(p.text)}</span>`;
    let h = p.w === 1 ? t : `<span class="c">(</span>${t}<span class="c">:</span><span class="wt">${p.w}</span><span class="c">)</span>`;
    if (hints && hints.has(p)) h += '<span class="break-hint" title="ここにBREAKを入れるとよい（下の提案を参照）">BREAK候補</span>';
    const pt = parseToken(p.text);
    if (pt.type === 'break') { acc = 0; nextMark = 75; first = true; }
    else if (pt.type === 'tag') { acc += tokensOf(pt.tag) + (first ? 0 : 1); first = false; }
    if (i < parts.length - 1) {
      h += '<span class="c">, </span>';
      if (markChunks && acc > nextMark) {
        h += `<span class="chunk-mark">ここで${nextMark}超え</span>`;
        nextMark += 75;
      }
    }
    return h;
  }).join('');
}

function renderOutput() {
  const cp = cpById($('buildCheckpoint').value);
  const o = compose();
  const applied = new Set(o.autoPlan.map((b) => b.after));
  const hints = new Set(o.plan.filter((b) => b.after >= 0 && !applied.has(b.after)).map((b) => o.planParts[b.after]));
  $('outPositive').innerHTML = partsHTML(o.posParts, true, hints);
  $('outNegative').innerHTML = partsHTML(o.negParts, false);
  const pt = promptTokens(o.pos);
  const exact = typeof ClipCount !== 'undefined' && ClipCount.ready;
  const meter = $('posMeter');
  meter.style.width = Math.min(100, pt.total / 75 * 100) + '%';
  meter.classList.toggle('is-over', pt.over);
  $('posHint').textContent = exact ? `${pt.total} / 75 トークン` : `約 ${pt.total} / 75 トークン（概算）`;
  $('posChunk').textContent = pt.over ? `${pt.chunks}チャンクに分かれる`
    : pt.chunks > 1 ? `BREAKで${pt.chunks}チャンク`
    : pt.total ? `あと ${75 - pt.total}` : '';
  $('negHint').textContent = o.neg ? `${promptTokens(o.neg).total} トークン` : '';
  $('negCount').textContent = o.negParts.length ? o.negParts.length + '語' : '';
  const sum = $('buildSummary');
  sum.textContent = sel.length ? summaryLead(sel, cp) : 'タグを選ぶと、ここに内容が日本語の一文で出る。';
  sum.classList.toggle('is-empty', !sel.length);
  renderChecks(pt, o);
  renderBreakAdvice(o, cp, pt);
}

/* BREAKの提案リスト。「ここに入れる」で選択中リストに BREAK を差し込む */
function renderBreakAdvice(o, cp, pt) {
  const box = $('breakBox');
  const usable = breakUsable(cp);
  $('breakMode').disabled = !usable;
  if (!usable) {
    box.innerHTML = `<li class="is-quiet">「${esc(cp.name)}」はBREAKを使わない（自然文または独自のUI）。</li>`;
    return;
  }
  const parts = o.planParts;
  const G = (p) => (p.tone === 'req' ? '品質（モデル必須）' : groupById(p.tone).name);
  const applied = new Set(o.autoPlan.map((b) => b.after));
  // 色移り対策の区切りだけで75超えも片付く場合は、それを書き添える（別に75超えの提案が出ないので）
  const colorResolvesOverflow = pt.over && !o.plan.some((b) => b.reason.startsWith('overflow'));
  const items = [];
  o.plan.forEach((b) => {
    if (b.reason === 'color-mixed') {
      items.push('<li><span>髪・目の色と服の色のタグが混ざって並んでいる。<b>推奨順に並べる</b>で人物→服の順にすると、その境目でBREAKを入れられる。</span></li>');
      return;
    }
    const p = parts[b.after];
    const q = parts[b.after + 1];
    const where = `<b>${esc(p.text)}</b> の後（${b.tokens}トークン目）`;
    const why = b.reason === 'overflow'
      ? `75を超えるので、「${esc(G(p))}」と「${esc(G(q))}」の境目で区切る。自動の区切りがまとまりの途中に来ない。`
      : b.reason === 'overflow-tag'
        ? `「${esc(G(p))}」だけで75近くあるので、タグの境目で区切る。`
        : '髪・目の色と服の色を別のチャンクに分けると、色が移りにくくなることがある（経験則。効きはモデル次第）。' +
          (colorResolvesOverflow ? '<b class="plain">この区切りで75超えも解消する。</b>' : '');
    const act = applied.has(b.after)
      ? '<span class="done">自動で入れた</span>'
      : `<button type="button" data-break-after="${b.after}">ここに入れる</button>`;
    items.push(`<li${applied.has(b.after) ? ' class="is-done"' : ''}><span>${where}：${why}</span>${act}</li>`);
  });
  if (hasMultipleCharacters(sel)) {
    items.push('<li><span>人物が2人以上いる。人物ごとに髪・目・服をまとめて並べ、<b>人物と人物の間にBREAK</b>を入れると属性が混ざりにくい。誰の属性かは自動で判定できないので、手で並べて入れる。</span></li>');
  }
  if (!items.length) {
    items.push(pt.chunks > 1
      ? `<li class="is-quiet">今の区切りで問題ない（${pt.chunks}チャンク、どれも75以内）。</li>`
      : `<li class="is-quiet">BREAKは不要（${pt.total}トークンで1チャンクに収まっている）。</li>`);
  } else {
    items.push('<li class="is-quiet">BREAKはA1111・Forge系の書き方。ComfyUIの標準ノードでは効かない（コツタブ参照）。</li>');
  }
  box.innerHTML = items.join('');
}

/* 色見本の色相（0〜360）。灰色・白・黒のような無彩色は null */
function hueOf(css) {
  const m = String(css || '').match(/#([0-9a-f]{6})/i);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), dl = mx - mn;
  if (dl < 0.12) return null;
  let h;
  if (mx === r) h = ((g - b) / dl) % 6;
  else if (mx === g) h = (b - r) / dl + 2;
  else h = (r - g) / dl + 4;
  return (h * 60 + 360) % 360;
}

/* 作成中のチェック（解析タブと同じ観点を、選んでいる最中に出す） */
function renderChecks(pt, o) {
  const out = [];
  const dupes = [...new Set((o && o.dupes) || [])];
  if (dupes.length) out.push(['info', `重なっていたタグを1つにまとめた：${dupes.join(', ')}`]);
  cats().filter((c) => c.exclusive).forEach((c) => {
    const hit = sel.filter((s) => s.cat === c.id);
    if (hit.length > 1) out.push(['ng', `${c.name}が${hit.length}つ（${hit.map((s) => s.ja).join('・')}）。狙いがなければ1つに絞る。`]);
  });
  sel.filter((s) => s.weight >= 1.5).forEach((s) => out.push(['warn', `${s.ja} ×${fmtWeight(s.weight)} は強すぎる。1.5以上は色が飽和しやすい。`]));
  const emph = sel.filter((s) => s.weight > 1 && !catById(s.cat).negative);
  if (emph.length > 3) out.push(['warn', `強調が${emph.length}個ある。2〜3個までにすると効きが分散しない。`]);
  const hairSel = sel.find((s) => s.cat === 'haircolor');
  const eyeSel = sel.find((s) => s.cat === 'eyecolor');
  if (hairSel && eyeSel) {
    const hh = hueOf(SWATCH[norm(hairSel.en)]);
    const eh = hueOf(SWATCH[norm(eyeSel.en)]);
    if (hh !== null && eh !== null && Math.min(Math.abs(hh - eh), 360 - Math.abs(hh - eh)) < 30) {
      out.push(['info', `髪（${hairSel.ja}）と目（${eyeSel.ja}）が近い色。混ざって同じ色になりやすいので、目の色に重み（1.1〜1.2）を付けるか、明るさの違う色を選ぶ。`]);
    }
  }
  const cpId = $('buildCheckpoint').value;
  const unfit = sel.map((s) => ({ s: s, to: unfitFor(s.en, cpId) })).filter((x) => x.to);
  if (unfit.length) {
    out.push(['warn', `「${cpById(cpId).name}」では効きにくいタグがある：` +
      unfit.map((x) => `${x.s.ja}（${x.to} 向け）`).join('、')]);
  }
  if (pt.over) out.push(['warn', '75トークンを超えた。後ろのタグほど効きが弱くなるので、大事なものを前へ。区切る位置は出力のすぐ下のBREAKの提案を見る。']);
  if (!out.some((x) => x[0] !== 'info') && sel.length) out.push(['ok', '矛盾・強調しすぎはない。']);
  $('buildChecks').innerHTML = out.map((x) => `<li class="is-${x[0]}">${esc(x[1])}</li>`).join('');
}

/* 日本語サマリー */
function pickJa(items, catId) {
  return items.filter((s) => s.cat === catId).map(labelJa);
}

function summaryLead(items, cp) {
  // キャラ再現セットから入れたタグは、1つずつ並べるとサマリーが長くなりすぎるので、セット名でまとめる
  const sets = [];
  items = items.filter((s) => {
    const src = s.fromPreset ? promptById(s.fromPreset) : null;
    if (src && src.cat === 'charset') { if (!sets.includes(src.ja)) sets.push(src.ja); return false; }
    return true;
  });
  const setNote = sets.length ? '再現セット：' + sets.join('・') + '。' : '';
  const j = (a) => a.join('・');
  const count = pickJa(items, 'count');
  const age = pickJa(items, 'age');
  const body = pickJa(items, 'body');
  const hair = pickJa(items, 'haircolor').concat(pickJa(items, 'hairstyle'));
  const eye = pickJa(items, 'eyecolor');
  const outfit = MOD_CATS.reduce((a, c) => a.concat(pickJa(items, c)), []);
  const pose = pickJa(items, 'pose');
  const cam = pickJa(items, 'camera');
  const style = pickJa(items, 'style');
  const bg = pickJa(items, 'bg');

  const attrs = [];
  if (hair.length) attrs.push(j(hair));
  if (eye.length) attrs.push(j(eye));
  if (body.length) attrs.push(j(body));
  const subject = [age.length ? j(age) : '', count.length ? j(count) : '被写体'].filter(Boolean).join('の');

  // 人物・服・構図のタグがまだ無いときは、無理に「〜を描く指定」にしない
  if (!attrs.length && !count.length && !age.length && !outfit.length && !pose.length && !cam.length) {
    const rest = [];
    if (style.length) rest.push('画風は' + j(style));
    if (bg.length) rest.push('背景は' + j(bg));
    return setNote + (rest.length ? rest.join('。') + '。' : '') + (setNote ? '' : '被写体のタグ（人数・容姿・ポーズなど）はまだ選んでいない。');
  }
  let lead = '';
  lead += (attrs.length ? attrs.join('で') + 'の' : '') + subject;
  if (outfit.length) lead += '（' + j(outfit) + '）';
  if (pose.length) lead += 'を、' + j(pose) + 'の姿勢で';
  else lead += 'を';
  if (cam.length) lead += '、' + j(cam) + 'で';
  lead += '描く指定。';
  if (style.length) lead += '画風は' + j(style) + '。';
  if (bg.length) lead += '背景は' + j(bg) + '。';
  return lead + setNote;
}

function summaryHTML(items, cp) {
  if (!items.length) return '<div class="note">まだ何も選んでいない。</div>';
  let html = `<div class="sum-lead">${esc(summaryLead(items, cp))}</div>`;
  cats().forEach((c) => {
    const list = items.filter((s) => s.cat === c.id);
    if (!list.length) return;
    html += `<div class="sum-line"><span class="sum-cat">${esc(c.name)}</span><span>${
      list.map((s) => esc(labelJa(s)) + (s.weight === 1 ? '' : `<span class="badge-w">×${s.weight}</span>`)).join('、')
    }</span></div>`;
  });
  return html;
}

/* ---------- タグの重なり ---------- */
/* 1タグの照合キー（強調の括弧や重みを外して正規化） */
function tagKey(raw) {
  const t = parseToken(raw);
  return t.type === 'tag' ? norm(t.tag) : norm(t.raw);
}
/* カンマ区切りの中身から、既に出たタグ（seen）を取り除いて返す。seen は更新し、取り除いたものは dupes に積む */
function dropSeen(text, seen, dupes) {
  const kept = [];
  splitTags(text).forEach((raw) => {
    const t = parseToken(raw);
    if (t.type === 'break') { kept.push(raw.trim()); return; }
    const k = tagKey(raw);
    if (seen.has(k)) { dupes.push(t.tag); return; }
    seen.add(k);
    kept.push(raw.trim());
  });
  return kept.join(', ');
}
/* 選択中の全項目が含むタグのキー（セット項目は中身ごと）。neg を渡すと、ポジ側／ネガ側の項目だけを見る */
const isNegCat = (catId) => !!catById(catId).negative;
function coveredKeys(neg) {
  const set = new Set();
  sel.forEach((s) => {
    if (neg !== undefined && isNegCat(s.cat) !== !!neg) return;
    splitTags(s.en).forEach((raw) => set.add(tagKey(raw)));
  });
  return set;
}
/* チップの状態：押されているか、セット項目なら何個入っているか */
function chipState(p, selIds, covered) {
  if (selIds.has(p.id)) return { on: true, part: null };
  if (p.pick) return { on: false, part: null };   // 3択は語が共通なので、中身の重なりでは点けない
  const keys = splitTags(p.en).map(tagKey);
  const n = keys.filter((k) => covered.has(k)).length;
  if (keys.length && n === keys.length) return { on: true, part: null };
  return { on: false, part: keys.length > 1 && n > 0 ? [n, keys.length] : null };
}
// 押すと中のタグが1つずつ入るジャンル
const EXPAND_CATS = ['preset', 'modelbase', 'negset', 'charset'];
const isExpandable = (p) => EXPAND_CATS.includes(p.cat) && splitTags(p.en).length > 1;

/* ---------- タグが効くモデル系統 ----------
   キーは norm() 済みのタグ、値は効くチェックポイントのid。ここに無いタグ（容姿・服・構図など）は系統を選ばないので判定しない。
   出典は リサーチ/画像生成AI技術/優れた画像生成プロンプトの作り方.md（モデル別の文法の節）。 */
const TAG_FIT = (() => {
  const TAGGED = ['illustrious', 'pony', 'animagine', 'sdxl', 'sd15', 'novelai', 'pixel'];  // タグで書く系統
  const ILLUST = ['illustrious', 'animagine', 'novelai'];
  const m = {};
  const put = (tags, fit) => tags.forEach((t) => { m[norm(t)] = fit; });
  // 品質タグ：Pony（scoreタグの系統）と自然文モデルでは効きにくい
  put(['masterpiece', 'best quality', 'high quality', 'normal quality', 'absurdres', 'highres', 'detailed face', 'detailed eyes'],
      ['illustrious', 'animagine', 'sdxl', 'sd15', 'novelai', 'pixel']);
  put(['amazing quality', 'very awa'], ['illustrious', 'novelai']);
  put(['very aesthetic', 'aesthetic'], ILLUST);
  put(['high score, great score'], ['animagine']);
  put(['highly detailed'], ['sdxl', 'sd15', 'flux', 'dalle']);
  // Pony専用
  put(['score_9, score_8_up, score_7_up', 'score_9, score_8_up, score_7_up, score_6_up, score_5_up, score_4_up',
       'score_9', 'score_8_up', 'score_7_up', 'score_6_up', 'score_5_up', 'score_4_up',
       'source_anime', 'source_cartoon', 'source_furry', 'source_pony',
       'rating_safe', 'rating_questionable', 'rating_explicit'], ['pony']);
  // レーティング・年代タグはDanbooru系
  put(['general', 'sensitive'], ['illustrious']);
  put(['safe'], ['animagine', 'illustrious']);
  put(['newest', 'recent', 'mid', 'early', 'oldest'], ['illustrious']);
  put(['easynegative', 'ng_deepnegative_v1_75t', 'badhandv4', 'bad-hands-5', 'verybadimagenegative_v1.3'], ['sd15']);
  put(['zpdxl-neg', 'score_6, score_5, score_4', 'score_4, score_5, score_6'], ['pony']);
  put(['pixel art', 'pixelated', 'each pixel is drawn as a 4x4 grid of pixels'], TAGGED);
  return m;
})();
const FAM_SHORT = {
  illustrious: 'Illustrious系', pony: 'Pony系', animagine: 'Animagine', sdxl: 'SDXL汎用',
  sd15: 'SD1.5', novelai: 'NovelAI', flux: 'Flux', dalle: 'DALL·E', pixel: 'ピクセル特化'
};
const famName = (id) => FAM_SHORT[id] || (cpById(id) || { name: id }).name;
/* そのタグが今のモデルで効きにくいなら、効く系統の名前を返す */
function unfitFor(en, cpId) {
  if (!cpId || cpId === 'none') return null;
  const parts = splitTags(en).map((r) => norm(parseToken(r).tag));
  const fit = TAG_FIT[norm(en)] || (parts.length === 1 ? TAG_FIT[parts[0]] : null);
  if (!fit || fit.includes(cpId)) return null;
  const names = fit.map(famName);
  return names.length > 3 ? names.slice(0, 3).join(' / ') + ' ほか' : names.join(' / ');
}

/* 用途プリセット：押すと中のタグを1つずつ選ぶ（辞書にあるタグはそのジャンルの項目として入るのでチップも点く）。
   選択済みのタグは飛ばす。全部入っている状態で押すと、このプリセットで入れた分だけ外す。 */
function togglePreset(p) {
  const subs = splitTags(p.en);
  const keys = subs.map(tagKey);
  const side = isNegCat(p.cat);
  const covered = coveredKeys(side);
  if (keys.every((k) => covered.has(k))) {
    let rm = sel.filter((s) => s.fromPreset === p.id);
    if (!rm.length) rm = sel.filter((s) => isNegCat(s.cat) === side && keys.includes(tagKey(s.en)));
    sel = sel.filter((s) => !rm.includes(s));
    openMod = null;
    toast(`「${p.ja}」のタグを${rm.length}個外した`);
    return;
  }
  let added = 0;
  let skipped = 0;
  const wantNeg = catById(p.cat).negative;
  subs.forEach((raw) => {
    const k = tagKey(raw);
    if (covered.has(k)) { skipped++; return; }
    const t = parseToken(raw);
    // ポジ／ネガの向きが同じ項目を優先（source_furry のように両方にあるタグがあるため）
    let hit = null;
    let alt = null;   // 向きが逆の同じタグ（日本語名を借りる）
    if (t.type === 'tag') {
      // プリセット自身（中身が1語だけのもの）に当たらないよう、展開するジャンルは探さない
      const same = S.prompts.find((x) => !EXPAND_CATS.includes(x.cat) && norm(x.en) === norm(t.tag) && !!catById(x.cat).negative === !!wantNeg);
      hit = same ? { p: same, partial: false } : getIndex().get(norm(t.tag));
      if (hit && !!catById(hit.p.cat).negative !== !!wantNeg) { alt = hit.p; hit = null; }
    }
    if (hit && !hit.partial && !EXPAND_CATS.includes(hit.p.cat)) {
      sel.push(withGenreColor({ pid: hit.p.id, en: hit.p.en, ja: hit.p.ja, cat: hit.p.cat, weight: t.weight, fromPreset: p.id }));
    } else {
      // 辞書に単独で無いタグは自由入力として入れる（セット項目の一部ならそのジャンルに寄せる）
      sel.push({
        pid: null, en: t.type === 'lora' ? t.raw : t.tag,
        // 日本語名：セットに書いてあればそれ、無ければ逆向きの同じタグの名前、それも無ければ英語のまま
        ja: (p.jaMap && p.jaMap[norm(t.tag)] ? p.jaMap[norm(t.tag)] + (wantNeg ? '（除外）' : '')
          : alt ? alt.ja + (wantNeg ? '（除外）' : '') : t.tag),
        // 振り分け先：辞書の項目の一部ならそのジャンル、セットの catMap（タグごと）・into（セット全体）、無ければセット自身
        cat: hit && !EXPAND_CATS.includes(hit.p.cat) ? hit.p.cat
          : [p.catMap && p.catMap[norm(t.tag)], p.into].find((c) => c && S.categories.some((x) => x.id === c)) || p.cat,
        weight: t.type === 'lora' ? 1 : t.weight, fromPreset: p.id
      });
    }
    covered.add(k);
    added++;
  });
  toast(`「${p.ja}」のタグを${added}個入れた` + (skipped ? `（${skipped}個は選択済みなので飛ばした）` : ''));
}

/* 選択操作 */
function toggleSelect(pid) {
  const p = promptById(pid);
  if (!p) return;
  const i = sel.findIndex((s) => s.pid === pid);
  const rival = rivalOf(sel, p, (s) => promptOf(s).pick);
  if (i >= 0) { sel.splice(i, 1); openMod = null; }
  else if (rival) Object.assign(rival, { pid: p.id, en: p.en, ja: p.ja });
  else if (isExpandable(p)) togglePreset(p);
  else {
    const keys = splitTags(p.en).map(tagKey);
    const side = isNegCat(p.cat);
    const covered = coveredKeys(side);
    if (keys.every((k) => covered.has(k))) {
      // 別の項目として既に入っている（点いて見える）チップ：単独で入っているものを外す。セットの中にしか無ければ案内だけ
      const rm = sel.filter((s) => isNegCat(s.cat) === side && keys.includes(tagKey(s.en)));
      if (rm.length) { sel = sel.filter((s) => !rm.includes(s)); openMod = null; }
      else {
        const holder = sel.find((s) => splitTags(s.en).some((raw) => keys.includes(tagKey(raw))));
        toast(`「${p.ja}」は選択中の「${holder ? holder.ja : 'セット'}」に含まれている。外すならそちらを外す`);
        return;
      }
    } else {
      sel.push(withGenreColor({ pid: p.id, en: p.en, ja: p.ja, cat: p.cat, weight: 1 }));
    }
  }
  const pick = $('categoryList');
  const top = pick.scrollTop;
  renderCategories(); renderSelected(); renderOutput();
  pick.scrollTop = top; // 押した位置から画面が飛ばないように
}

function addFree(text, catId) {
  splitTags(text).forEach((raw) => {
    const t = parseToken(raw);
    let hit = t.type === 'tag' ? getIndex().get(norm(t.tag)) : null;
    let mods;
    if (!hit && t.type === 'tag') {
      const mm = matchWithMods(t.tag);
      if (mm) { hit = { p: mm.p, partial: false }; mods = mm.mods; }
    }
    sel.push({
      pid: hit && !hit.partial ? hit.p.id : null,
      en: t.type === 'lora' ? t.raw : (hit && !hit.partial ? hit.p.en : t.tag),
      ja: hit ? hit.p.ja : (t.type === 'lora' ? 'LoRA: ' + t.tag : t.tag),
      cat: catId || (hit ? hit.p.cat : 'etc'),
      weight: t.type === 'lora' ? 1 : t.weight,
      mods: mods
    });
  });
  renderCategories(); renderSelected(); renderOutput();
}

function copyText(text, label) {
  if (!text) { toast(label + 'が空なのでコピーしなかった'); return; }
  const done = () => toast(label + 'をコピーした');
  const fallback = () => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { toast('コピーできなかった'); }
    ta.remove();
  };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback);
  else fallback();
}

/* 選択中を推奨順（ジャンルの並び順）に並べる。同ジャンル内は元の順を保つ。
   手で入れた BREAK は直後のタグにくっつけて動かす（末尾の「その他」へ飛ばない）。BREAKがあったら true */
function sortSelection() {
  const isBrk = (s) => norm(s.en) === 'break';
  const key = sel.map((s, i) => {
    let j = i;
    while (j < sel.length && isBrk(sel[j])) j++;
    return j < sel.length ? (catById(sel[j].cat).order || 0) : 1e9;
  });
  sel = sel
    .map((s, i) => ({ s: s, i: i, k: key[i] }))
    .sort((a, b) => a.k - b.k || a.i - b.i)
    .map((x) => x.s);
  return sel.some(isBrk);
}

function focusSearch() {
  if (!$('panel-build').classList.contains('is-active')) showTab('build');
  $('promptSearch').focus();
  $('promptSearch').select();
}

function initBuild() {
  activeGroup = GROUPS.some((g) => g.id === S.settings.group) ? S.settings.group : 'base';

  $('buildCheckpoint').addEventListener('change', () => {
    S.settings.checkpoint = $('buildCheckpoint').value;
    $('anaCheckpoint').value = S.settings.checkpoint;
    renderCheckpointInfo(); renderCategories(); renderOutput(); save();
  });

  $('promptSearch').addEventListener('input', () => { renderCategories(); $('categoryList').scrollTop = 0; });
  $('promptSearch').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.target.value = ''; renderCategories(); }
    if (e.key === 'Enter') {
      e.preventDefault();
      const first = $('categoryList').querySelector('.chip');
      if (first) toggleSelect(first.dataset.pid);
    }
  });

  $('rail').addEventListener('click', (e) => {
    const b = e.target.closest('[data-group],[data-cat]');
    if (!b) return;
    const gid = b.dataset.group || groupOf(b.dataset.cat);
    activeCat = b.dataset.cat || null;
    $('promptSearch').value = '';
    activeGroup = gid;
    S.settings.group = gid;
    save();
    renderCategories();
    const pick = $('categoryList');
    const target = activeCat ? $('cat-' + activeCat) : null;
    pick.scrollTop = target ? target.offsetTop : 0;
  });

  $('categoryList').addEventListener('click', (e) => {
    const gc = e.target.closest('[data-gc]');
    if (gc) {
      const pick = $('categoryList');
      const top = pick.scrollTop;
      setGenreColor(gc.closest('.genre-color').dataset.cat, gc.dataset.gc);
      renderCategories(); renderSelected(); renderOutput();
      pick.scrollTop = top;
      return;
    }
    const chip = e.target.closest('.chip');
    if (chip) toggleSelect(chip.dataset.pid);
  });

  $('selectedList').addEventListener('click', (e) => {
    const mb = e.target.closest('button[data-mod]');
    if (mb) {
      const s = sel[+mb.dataset.i];
      s.mods = Object.assign({}, s.mods);
      if (mb.dataset.val) s.mods[mb.dataset.mod] = mb.dataset.val;
      else delete s.mods[mb.dataset.mod];
      if (!modEn(s.mods).length) delete s.mods;
      renderSelected(); renderOutput();
      return;
    }
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const i = +b.dataset.i;
    const act = b.dataset.act;
    if (act === 'mod') { openMod = openMod === i ? null : i; renderSelected(); return; }
    if (act === 'del' || act === 'up' || act === 'down') openMod = null;
    if (act === 'del') sel.splice(i, 1);
    if (act === 'plus') sel[i].weight = Math.round(Math.min(2, sel[i].weight + 0.1) * 100) / 100;
    if (act === 'minus') sel[i].weight = Math.round(Math.max(0.1, sel[i].weight - 0.1) * 100) / 100;
    if (act === 'up' && i > 0) sel.splice(i - 1, 0, sel.splice(i, 1)[0]);
    if (act === 'down' && i < sel.length - 1) sel.splice(i + 1, 0, sel.splice(i, 1)[0]);
    renderCategories(); renderSelected(); renderOutput();
  });

  // 自由入力の修飾：打っている途中でフォーカスが外れないよう、その行の表示だけ書き換える
  $('selectedList').addEventListener('input', (e) => {
    const f = e.target.closest('[data-mod-free]');
    if (!f) return;
    const i = +f.dataset.i;
    const s = sel[i];
    s.mods = Object.assign({}, s.mods, { free: f.value });
    if (!modEn(s.mods).length) delete s.mods;
    const row = $('selectedList').querySelector(`.sel-item[data-i="${i}"]`);
    const text = tagText(s, modSplit());
    row.querySelector('.sel-ja').textContent = labelJa(s);
    row.querySelector('.sel-en').textContent = text;
    row.querySelector('.sel-tk').textContent = itemTokens(text) + ' トークン';
    row.querySelector('.sel-mod').classList.toggle('is-set', modEn(s.mods).length > 0);
    renderOutput();
  });

  // BREAK：提案の「ここに入れる」と、提案だけ／自動の切り替え
  $('breakBox').addEventListener('click', (e) => {
    const b = e.target.closest('[data-break-after]');
    if (!b) return;
    const parts = compose().planParts;
    const k = +b.dataset.breakAfter;
    const next = parts[k + 1], prev = parts[k];
    const brk = { pid: null, en: 'BREAK', ja: 'BREAK（ここでチャンクを区切る）', cat: 'etc', weight: 1 };
    if (next && typeof next.si === 'number' && next.si >= 0) sel.splice(next.si, 0, brk);
    else if (prev && typeof prev.si === 'number' && prev.si >= 0) sel.splice(prev.si + 1, 0, brk);
    else return;
    openMod = null;
    renderCategories(); renderSelected(); renderOutput();
    toast('BREAKを入れた（選択中リストで動かせる）');
  });
  $('breakMode').addEventListener('change', () => {
    S.settings.breakMode = $('breakMode').value;
    renderOutput(); save();
  });

  $('freeAdd').addEventListener('click', () => {
    const v = $('freeInput').value.trim();
    if (!v) return;
    addFree(v);
    $('freeInput').value = '';
  });
  $('freeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('freeAdd').click(); });
  $('sortSel').addEventListener('click', () => {
    const hadBreak = sortSelection();
    openMod = null;
    renderSelected(); renderOutput();
    toast(hadBreak ? '推奨順に並べ替えた（BREAKは直後のタグと一緒に動かした）' : '推奨順に並べ替えた');
  });
  $('clearSel').addEventListener('click', () => {
    if (!sel.length) return;
    sel = []; openMod = null; renderCategories(); renderSelected(); renderOutput(); toast('選択をすべて外した');
  });
  $('saveRecipe').addEventListener('click', saveRecipe);
  $('copyPos').addEventListener('click', () => copyText(compose().pos, 'ポジティブ'));
  // スマホ：下のバーで「タグを選ぶ」と「出力・選択中」を切り替える（幅680px以下だけ表示）
  const mView = (out) => {
    document.body.classList.toggle('m-out', out);
    $('mbarPick').classList.toggle('is-on', !out);
    $('mbarOut').classList.toggle('is-on', out);
    window.scrollTo(0, 0);
  };
  $('mbarPick').addEventListener('click', () => mView(false));
  $('mbarOut').addEventListener('click', () => mView(true));
  $('mbarCopy').addEventListener('click', () => copyText(compose().pos, 'ポジティブ'));
  $('copyNeg').addEventListener('click', () => copyText(compose().neg, 'ネガティブ'));

  const OPT_KEYS = { optQualityFirst: 'qualityFirst', optLowercase: 'lowercase', optSpaceUnderscore: 'spaceUnderscore', optModSplit: 'modSplit', optAutoSort: 'autoSort' };
  Object.keys(OPT_KEYS).forEach((id) => {
    $(id).addEventListener('change', () => {
      S.settings[OPT_KEYS[id]] = $(id).checked;
      renderSelected(); renderOutput(); save();
    });
  });

  // Ctrl+K / "/" でタグ検索へ
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); focusSearch(); return; }
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
    if (e.key === '/' && !typing) { e.preventDefault(); focusSearch(); }
  });
}

/* ---------------- 解析タブ ---------------- */
function analyze() {
  const cp = cpById($('anaCheckpoint').value);
  const posTokens = parsePrompt($('anaPositive').value);
  const negTokens = parsePrompt($('anaNegative').value);
  const idx = getIndex();

  const decorate = (tokens, isNeg) => tokens.map((t) => {
    let hit = t.type === 'tag' ? idx.get(norm(t.tag)) : null;
    let mods = null;
    if (!hit && t.type === 'tag') {
      // red plaid skirt のように色・柄が前に付いた服は、服本体＋修飾として読む
      const mm = matchWithMods(t.tag);
      if (mm) { hit = { p: mm.p, partial: false }; mods = mm.mods; }
    }
    return {
      token: t,
      p: hit ? hit.p : null,
      partial: hit ? hit.partial : false,
      mods: mods,
      cat: hit ? hit.p.cat : (t.type === 'lora' ? 'etc' : (isNeg ? 'neg' : null))
    };
  });

  const pos = decorate(posTokens, false);
  const neg = decorate(negTokens, true);
  lastAnalysis = { pos: pos, neg: neg, cp: cp, posText: $('anaPositive').value, negText: $('anaNegative').value };
  $('anaToBuild').disabled = false;
  renderAnalysis();
}

/* 書き方の崩れ：括弧の数が合わない、LoRA呼び出しの > が抜けている */
function syntaxWarnings(text, label) {
  const w = [];
  const src = String(text || '').replace(/\\[()\[\]{}]/g, '');   // エスケープした括弧は数えない
  [['(', ')'], ['[', ']'], ['{', '}']].forEach((p) => {
    const diff = src.split(p[0]).length - src.split(p[1]).length;
    if (diff > 0) w.push({ cls: 'ng', text: `${label}：「${p[0]}」の閉じ忘れが${diff}個ある。閉じていない括弧より後ろのタグ全部に強調が掛かっている（「整理する」を押すと、どこに掛かっているかが (tag:1.1) の形で見える）。` });
    if (diff < 0) w.push({ cls: '', text: `${label}：「${p[1]}」が${-diff}個多い。対応する「${p[0]}」が無いので、タグの一部として読んだ。` });
  });
  splitTags(text).forEach((raw) => {
    if (/^<[^>]*$/.test(raw.trim())) w.push({ cls: 'ng', text: `${label}：「${raw.trim()}」の「>」が抜けている。LoRA呼び出しとして読まれない。` });
  });
  return w;
}

function analysisWarnings(rows, cp) {
  const w = [];
  const norms = rows.filter((r) => r.token.type === 'tag').map((r) => norm(r.token.tag));

  // 重複
  const seen = {};
  const dup = [];
  norms.forEach((n) => { seen[n] = (seen[n] || 0) + 1; });
  Object.keys(seen).forEach((n) => { if (seen[n] > 1) dup.push(n); });
  if (dup.length) w.push({ cls: 'ng', text: `同じタグが重複している: ${dup.join(' / ')}` });

  // 排他ジャンルの競合
  cats().filter((c) => c.exclusive).forEach((c) => {
    const hits = rows.filter((r) => r.p && r.p.cat === c.id);
    const uniq = [...new Set(hits.map((r) => r.p.id))];
    if (uniq.length > 1) {
      w.push({
        cls: 'ng',
        text: `「${c.name}」が${uniq.length}個入っている（${hits.map((r) => r.p.ja).join(' / ')}）。1つに絞ると安定する。`
      });
    }
  });

  // 必須プロンプトの過不足
  if (cp && cp.pos) {
    const need = splitTags(cp.pos).map(norm);
    const missing = need.filter((n) => !norms.includes(n));
    if (missing.length) w.push({ cls: 'ng', text: `「${cp.name}」の必須プロンプトが不足: ${missing.join(', ')}` });
    else w.push({ cls: 'ok', text: `「${cp.name}」の必須プロンプトはそろっている。` });
  }

  // 未登録
  const unknown = rows.filter((r) => !r.p && r.token.type === 'tag');
  if (unknown.length) w.push({ cls: '', text: `辞書にないタグが${unknown.length}個ある（下で登録できる）。` });

  // 強すぎる強調
  rows.forEach((r) => {
    if (r.token.type === 'tag' && r.token.weight >= 1.5) {
      w.push({ cls: '', text: `強調が強い: ${r.token.tag} ×${r.token.weight}（1.5以上は絵が崩れやすい）` });
    }
  });

  // 長さ
  const total = rows.length;
  if (total > 60) w.push({ cls: '', text: `タグが${total}個ある。後半ほど効きが弱くなるので、重要なものを前へ。` });

  return w;
}

function rowsTable(rows, title) {
  if (!rows.length) return '';
  let html = `<h3>${esc(title)}（${rows.length}個）</h3><table class="tbl">
    <tr><th style="width:28%">タグ</th><th style="width:25%">日本語</th><th style="width:15%">ジャンル</th><th style="width:7%">強調</th><th style="width:8%" title="CLIPトークン数（区切りのカンマは含まない）">トークン</th><th>メモ</th></tr>`;
  rows.forEach((r) => {
    const t = r.token;
    const ja = r.p ? esc(labelJa({ ja: r.p.ja, mods: r.mods })) : (t.type === 'lora' ? 'LoRA呼び出し' : t.type === 'break' ? 'チャンク区切り' : '<span style="color:var(--warn)">未登録</span>');
    const cat = r.p ? catById(r.p.cat).name : (t.type === 'lora' ? 'その他・技術' : '—');
    html += `<tr>
      <td class="mono">${esc(t.tag)}${r.partial ? '' : ''}</td>
      <td>${ja}</td>
      <td>${esc(cat)}</td>
      <td>${t.weight === 1 ? '' : '×' + t.weight}</td>
      <td class="mono">${t.type === 'tag' ? tokensOf(t.tag) : '—'}</td>
      <td class="note" style="margin:0">${esc(r.p ? (r.p.note || '') : '')}</td>
    </tr>`;
  });
  return html + '</table>';
}

function renderAnalysis() {
  if (!lastAnalysis) return;
  const { pos, neg, cp } = lastAnalysis;
  const syntax = syntaxWarnings(lastAnalysis.posText || '', 'ポジティブ').concat(syntaxWarnings(lastAnalysis.negText || '', 'ネガティブ'));
  const all = pos.concat(neg);
  const warns = syntax.concat(analysisWarnings(pos, cp)).concat(
    neg.length && cp.neg ? (() => {
      const need = splitTags(cp.neg).map(norm);
      const have = neg.map((r) => norm(r.token.tag));
      const miss = need.filter((n) => !have.includes(n));
      return miss.length ? [{ cls: '', text: `ネガティブの推奨が不足: ${miss.join(', ')}` }] : [{ cls: 'ok', text: 'ネガティブの推奨はそろっている。' }];
    })() : []
  );

  // 「1girl, solo」のように1項目が複数タグにヒットした場合、サマリーでは1回だけ数える
  const seenPid = new Set();
  const matched = pos.filter((r) => r.p && !seenPid.has(r.p.id) && seenPid.add(r.p.id))
    .map((r) => ({ pid: r.p.id, en: r.p.en, ja: r.p.ja, cat: r.p.cat, weight: r.token.weight, mods: r.mods || undefined }));

  let html = '<div class="card"><h2>ざっくり内容</h2>' + summaryHTML(matched, cp) + '</div>';

  html += '<div class="card"><h2>チェック結果</h2><ul class="warn-list">';
  html += warns.length ? warns.map((w) => `<li class="${w.cls}">${esc(w.text)}</li>`).join('') : '<li class="ok">気になる点はなかった。</li>';
  html += '</ul></div>';

  html += '<div class="card">' + rowsTable(pos, 'ポジティブ') + rowsTable(neg, 'ネガティブ') + '</div>';

  const unknown = all.filter((r) => !r.p && r.token.type === 'tag');
  if (unknown.length) {
    html += '<div class="card"><h2>未登録タグの登録</h2><p class="note">日本語の意味とジャンルを入れて登録すると、次からは自動で訳される。</p>';
    const catOpts = cats().map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
    unknown.forEach((r, i) => {
      const isNeg = neg.includes(r);
      html += `<div class="unknown-row">
        <span class="tagname">${esc(r.token.tag)}</span>
        <input type="text" id="unk-ja-${i}" placeholder="日本語での意味">
        <select id="unk-cat-${i}">${catOpts}</select>
        <button class="btn" data-unk="${i}" data-tag="${esc(r.token.tag)}" data-neg="${isNeg ? 1 : 0}">登録</button>
      </div>`;
    });
    html += '</div>';
  }

  $('anaResult').innerHTML = html;

  $('anaResult').querySelectorAll('[data-unk]').forEach((btn) => {
    if (btn.dataset.neg === '1') {
      const s = $('unk-cat-' + btn.dataset.unk);
      const negCat = cats().find((c) => c.negative);
      if (negCat) s.value = negCat.id;
    }
    btn.addEventListener('click', () => {
      const i = btn.dataset.unk;
      const ja = $('unk-ja-' + i).value.trim();
      if (!ja) { toast('日本語の意味を入れて'); return; }
      S.prompts.push({ id: uid(), cat: $('unk-cat-' + i).value, en: btn.dataset.tag, ja: ja, note: '' });
      save();
      toast('登録した: ' + btn.dataset.tag);
      renderCategories();
      analyze();
    });
  });
}

/* ---------------- プロンプトの自動整理 ----------------
   貼り付けたプロンプトを ①表記ゆれ（全角のカンマ・空白、空の区切り）を直し ②重なりを消し
   ③推奨順（辞書のジャンルの並び順）に並べ ④強調の書き方を (tag:1.2) にそろえる。
   BREAK の区間をまたいでは動かさない（人物ごとに分けたプロンプトを混ぜないため）。
   opts.lookup(tag) → { order } | null ／ opts.rewriteWeights=false なら強調は元の書き方のまま（NovelAIは括弧の意味が違う）
   opts.required … 足りなければ先頭に補うタグ（カンマ区切り。空なら補わない） */
function organizePrompt(text, opts) {
  opts = opts || {};
  const changes = [];
  let src = String(text || '');
  const fixed = src.replace(/[、，]/g, ',').replace(/　/g, ' ');
  if (fixed !== src) changes.push('全角の読点・カンマ・空白を半角に直した');
  src = fixed;
  const empties = (src.match(/,\s*(?=,|$)/g) || []).length + (/^\s*,/.test(src) ? 1 : 0);

  let toks = splitTags(src).map((r) => ({ raw: r.replace(/\s+/g, ' ').trim(), t: parseToken(r) }));
  if (opts.required) {
    // モデル必須タグはモデルカードの順で先頭に置く。既にあるもの（最初のBREAKより前）はその書き方（重み）のまま先頭へ移し、
    // 足りないものは補う
    const firstBreak = toks.findIndex((x) => x.t.type === 'break');
    const lead = firstBreak < 0 ? toks : toks.slice(0, firstBreak);
    const head = [];
    const missing = [];
    splitTags(opts.required).forEach((r) => {
      const k = tagKey(r);
      if (head.some((x) => tagKey(x.raw) === k)) return;
      const have = lead.find((x) => tagKey(x.raw) === k);
      if (have) head.push(have);
      else { const x = { raw: r.trim(), t: parseToken(r) }; head.push(x); missing.push(x.raw); }
    });
    head.forEach((x) => { x.req = true; });
    toks = head.concat(toks.filter((x) => !head.includes(x)));
    if (missing.length) changes.push('足りないモデル必須タグを補った：' + missing.join(', '));
  }

  const segs = [[]];
  toks.forEach((x) => { if (x.t.type === 'break') segs.push([]); else segs[segs.length - 1].push(x); });

  let dupCount = 0;
  let moved = false;
  let loraMoved = false;
  let rewritten = 0;
  const dupNames = [];
  const fmt = (x) => {
    const t = x.t;
    if (t.type !== 'tag') return x.raw;
    if (t.weight === 1) { if (x.raw !== t.tag) rewritten++; return t.tag; }
    if (opts.rewriteWeights === false) return x.raw;
    const out = '(' + t.tag + ':' + String(Math.round(t.weight * 100) / 100) + ')';
    if (out !== x.raw) rewritten++;
    return out;
  };

  const outSegs = segs.map((seg) => {
    // 重なり：先に出た方の位置に残し、重みは強い方（1から遠い方）を採る
    const keep = [];
    const byKey = new Map();
    seg.forEach((x) => {
      const k = tagKey(x.raw);
      const prev = byKey.get(k);
      if (prev) {
        dupCount++;
        dupNames.push(x.t.tag);
        if (x.t.type === 'tag' && Math.abs(x.t.weight - 1) > Math.abs(prev.t.weight - 1)) { prev.t = x.t; prev.raw = x.raw; }
        return;
      }
      byKey.set(k, x);
      keep.push(x);
    });
    // 並べ替え：辞書にあるタグは所属ジャンルの順。辞書に無いタグ（キャラ名・トリガー語など）は直前のタグにくっつけ、
    // 先頭にあれば先頭のまま。LoRA呼び出しは末尾
    let anchor = -1e9;
    const keyed = keep.map((x, i) => {
      let k;
      if (x.req) k = -2e9; // モデル必須は先頭（並びはモデルカードの順のまま）
      else if (x.t.type === 'lora') k = 1e9;
      else {
        const hit = opts.lookup ? opts.lookup(x.t.tag) : null;
        if (hit) { k = hit.order; anchor = k; } else k = anchor;
      }
      return { x: x, i: i, k: k };
    });
    // opts.sort=false（ネガティブ用）は並べ替えない。重なりと表記だけ直す
    const sorted = opts.sort === false ? keyed : keyed.slice().sort((a, b) => (a.k - b.k) || (a.i - b.i));
    if (sorted.some((y, j) => y.i !== j)) moved = true;
    if (sorted.some((y, j) => y.x.t.type === 'lora' && y.i !== j)) loraMoved = true;
    return sorted.map((y) => fmt(y.x));
  });

  const nonEmpty = outSegs.filter((s) => s.length);
  const textOut = nonEmpty.map((s) => s.join(', ')).join(', BREAK, ');
  if (empties) changes.push(`空の区切り（,, や末尾のカンマ）を${empties}個消した`);
  if (outSegs.length > 1 && nonEmpty.length < outSegs.length) changes.push('中身の無いBREAKを消した');
  if (dupCount) changes.push(`重なっていたタグを${dupCount}個まとめた：${[...new Set(dupNames)].join(', ')}`);
  if (moved) changes.push((nonEmpty.length > 1 ? 'BREAKの区間ごとに、' : '') + '推奨順（品質→画風→人数→容姿→服→ポーズ→構図→背景・雰囲気）に並べ替えた');
  if (loraMoved) changes.push('LoRAの呼び出しを末尾にまとめた（書く位置は効き方に影響しない）');
  if (rewritten) changes.push(`強調の書き方を (tag:1.2) の形にそろえた（${rewritten}個）`);
  return { text: textOut, changes: changes };
}

/* 辞書の並び順を引く（色・柄付きの服も本体のジャンルで引く） */
function orderLookup(tag) {
  let hit = getIndex().get(norm(tag));
  if (!hit) {
    const mm = matchWithMods(tag);
    if (mm) hit = { p: mm.p };
  }
  return hit ? { order: catById(hit.p.cat).order || 0 } : null;
}

let lastOrganized = null;
function organizeFromAnalyze() {
  const cp = cpById($('anaCheckpoint').value);
  const addReq = $('anaAddRequired').checked;
  const base = { lookup: orderLookup, rewriteWeights: cp.id !== 'novelai' };
  const pos = organizePrompt($('anaPositive').value, Object.assign({ required: addReq ? cp.pos : '' }, base));
  // ネガティブはジャンル順に並べても意味が無いので、重なりと表記だけ直す
  const neg = organizePrompt($('anaNegative').value, Object.assign({ required: addReq ? cp.neg : '', sort: false }, base));
  const pk = new Set(splitTags(pos.text).map(tagKey));
  const both = [...new Set(splitTags(neg.text).map(tagKey).filter((k) => k !== 'break' && pk.has(k)))];
  lastOrganized = { pos: pos.text, neg: neg.text };

  const li = (prefix, list) => list.map((c) => `<li>${esc(prefix + c)}</li>`).join('');
  let changes = li('ポジ：', pos.changes) + (neg.text || $('anaNegative').value.trim() ? li('ネガ：', neg.changes) : '');
  if (both.length) changes += `<li class="is-warn">${esc('ポジとネガの両方にある：' + both.join(', ') + '（打ち消し合うので、どちらかを消す）')}</li>`;
  if (!changes) changes = '<li>直すところは無かった</li>';
  $('anaOrganized').innerHTML = `<div class="card">
    <h2>整理した結果</h2>
    <p class="note">${cp.id === 'novelai' ? 'NovelAIは括弧の意味が違うので、強調の書き方はそのままにした。' : '強調は (tag:1.2) の形にそろえた（((tag)) なども同じ強さのまま書き直す）。'}</p>
    <span class="field-label">ポジティブ</span>
    <div class="org-out">${esc(pos.text) || '<span class="note">（空）</span>'}</div>
    ${neg.text ? `<span class="field-label">ネガティブ</span><div class="org-out">${esc(neg.text)}</div>` : ''}
    <ul class="org-changes">${changes}</ul>
    <div class="btn-row">
      <button class="btn btn-primary" data-org="apply">貼り付け欄をこの内容にする</button>
      <button class="btn" data-org="copy-pos">ポジティブをコピー</button>
      ${neg.text ? '<button class="btn" data-org="copy-neg">ネガティブをコピー</button>' : ''}
    </div>
  </div>`;
}

/* 解析結果の1行を、作成タブの選択1つに直す。
   辞書の項目は「同じ向き（ポジ／ネガ）で、そのタグ1つだけの項目」に当たったときだけ使う。
   それ以外（逆向きの項目・複数タグの項目の一部・未登録）は書いたままの自由入力にし、ジャンルは向きに合わせる。 */
function analysisRowToSel(r, isNeg) {
  const t = r.token;
  if (t.type === 'break') return isNeg ? null : { pid: null, en: 'BREAK', ja: 'BREAK（ここでチャンクを区切る）', cat: 'etc', weight: 1 };
  if (t.type === 'lora') return { pid: null, en: t.raw, ja: 'LoRA: ' + t.tag, cat: isNeg ? 'neg' : 'etc', weight: 1 };
  const sameSide = (c) => !!catById(c).negative === isNeg && !EXPAND_CATS.includes(c);
  // 色・柄の修飾つきで当たった服（red plaid skirt）はそのまま使う
  if (r.p && r.mods && sameSide(r.p.cat)) return withGenreColor({ pid: r.p.id, en: r.p.en, ja: r.p.ja, cat: r.p.cat, weight: t.weight, mods: r.mods });
  const exact = S.prompts.find((x) => sameSide(x.cat) && norm(x.en) === norm(t.tag));
  if (exact) return withGenreColor({ pid: exact.id, en: exact.en, ja: exact.ja, cat: exact.cat, weight: t.weight });
  // 自由入力：日本語名は逆向き・複数タグの項目からでも借りる
  const any = r.p || S.prompts.find((x) => norm(x.en) === norm(t.tag));
  const ja = any && !r.partial && splitTags(any.en).length === 1 ? any.ja + (isNeg && !isNegCat(any.cat) ? '（除外）' : '') : t.tag;
  const cat = isNeg ? 'neg' : (r.p && sameSide(r.p.cat) ? r.p.cat : 'etc');
  return { pid: null, en: t.tag, ja: ja, cat: cat, weight: t.weight };
}

function initAnalyze() {
  $('anaRun').addEventListener('click', analyze);
  $('anaOrganize').addEventListener('click', organizeFromAnalyze);
  $('anaOrganized').addEventListener('click', (e) => {
    const b = e.target.closest('[data-org]');
    if (!b || !lastOrganized) return;
    if (b.dataset.org === 'apply') {
      $('anaPositive').value = lastOrganized.pos;
      $('anaNegative').value = lastOrganized.neg;
      $('anaOrganized').innerHTML = '';
      analyze();
      toast('整理した内容に置き換えて解析した');
    }
    if (b.dataset.org === 'copy-pos') copyText(lastOrganized.pos, 'ポジティブ');
    if (b.dataset.org === 'copy-neg') copyText(lastOrganized.neg, 'ネガティブ');
  });
  $('anaClear').addEventListener('click', () => {
    $('anaPositive').value = ''; $('anaNegative').value = '';
    $('anaResult').innerHTML = ''; lastAnalysis = null; $('anaToBuild').disabled = true;
    $('anaOrganized').innerHTML = ''; lastOrganized = null;
  });
  $('anaToBuild').addEventListener('click', () => {
    if (!lastAnalysis) return;
    const cp = cpById($('anaCheckpoint').value);
    const cpTags = splitTags(cp.pos).concat(splitTags(cp.neg)).map(norm);
    const before = sel.length;
    sel = lastAnalysis.pos.map((r) => analysisRowToSel(r, false))
      .concat(lastAnalysis.neg.map((r) => analysisRowToSel(r, true)))
      .filter((s) => s && !(s.en !== 'BREAK' && cpTags.includes(norm(s.en)) && !s.mods)); // 必須分は自動で入るので除く
    $('buildCheckpoint').value = cp.id;
    S.settings.checkpoint = cp.id;
    renderCheckpointInfo(); renderCategories(); renderSelected(); renderOutput(); save();
    showTab('build');
    toast(`作成タブに${sel.length}個読み込んだ` + (before ? `（前に選んでいた${before}個は置き換えた）` : ''));
  });
}

/* ---------------- 登録・編集タブ ---------------- */
function renderCatTable() {
  let html = `<tr><th>ジャンル名</th><th style="width:70px">並び順</th><th style="width:50px">排他</th><th style="width:60px">ネガ</th><th>説明</th><th class="col-act"></th></tr>`;
  cats().forEach((c) => {
    const n = S.prompts.filter((p) => p.cat === c.id).length;
    html += `<tr data-cid="${esc(c.id)}">
      <td><input type="text" value="${esc(c.name)}" data-f="name"><span class="note">${n}件</span></td>
      <td><input type="number" value="${c.order || 0}" data-f="order"></td>
      <td style="text-align:center"><input type="checkbox" ${c.exclusive ? 'checked' : ''} data-f="exclusive"></td>
      <td style="text-align:center"><input type="checkbox" ${c.negative ? 'checked' : ''} data-f="negative"></td>
      <td><input type="text" value="${esc(c.desc || '')}" data-f="desc"></td>
      <td class="col-act"><button class="btn-mini" data-del-cat="${esc(c.id)}">削除</button></td>
    </tr>`;
  });
  $('catTable').innerHTML = html;
}

function renderPmTable() {
  const filterCat = $('pmFilterCat').value;
  const q = $('pmSearch').value.trim().toLowerCase();
  let list = S.prompts.slice();
  if (filterCat && filterCat !== '*') list = list.filter((p) => p.cat === filterCat);
  if (q) list = list.filter((p) => (p.en + p.ja + (p.note || '')).toLowerCase().includes(q));
  list.sort((a, b) => (catById(a.cat).order || 0) - (catById(b.cat).order || 0));
  $('pmCount').textContent = `${list.length} / ${S.prompts.length} 件`;

  const catOpts = (cur) => cats().map((c) => `<option value="${esc(c.id)}"${c.id === cur ? ' selected' : ''}>${esc(c.name)}</option>`).join('');
  let html = `<tr><th style="width:150px">ジャンル</th><th class="col-en">英語プロンプト</th><th class="col-ja">日本語</th><th class="col-note">メモ</th><th class="col-act"></th></tr>`;
  list.forEach((p) => {
    html += `<tr data-pid="${esc(p.id)}">
      <td><select data-f="cat">${catOpts(p.cat)}</select></td>
      <td><input type="text" value="${esc(p.en)}" data-f="en"></td>
      <td><input type="text" value="${esc(p.ja)}" data-f="ja"></td>
      <td><input type="text" value="${esc(p.note || '')}" data-f="note"></td>
      <td class="col-act"><button class="btn-mini" data-del-pm="${esc(p.id)}">削除</button></td>
    </tr>`;
  });
  $('pmTable').innerHTML = html;
}

function renderCpList() {
  $('cpList').innerHTML = S.checkpoints.map((c) => `
    <div class="cp" data-cid="${esc(c.id)}">
      <div class="cp-head">
        <input type="text" value="${esc(c.name)}" data-f="name">
        <button class="btn-mini" data-del-cp="${esc(c.id)}">削除</button>
      </div>
      <label class="field"><span class="field-label">必須プロンプト（ポジティブ）</span>
        <input type="text" value="${esc(c.pos || '')}" data-f="pos"></label>
      <label class="field"><span class="field-label">必須プロンプト（ネガティブ）</span>
        <input type="text" value="${esc(c.neg || '')}" data-f="neg"></label>
      <label class="field"><span class="field-label">メモ</span>
        <input type="text" value="${esc(c.note || '')}" data-f="note"></label>
    </div>`).join('');
}

function fillCatSelects() {
  const opts = cats().map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  $('pmCat').innerHTML = opts;
  $('pmFilterCat').innerHTML = '<option value="*">すべてのジャンル</option>' + opts;
}

function initManage() {
  // ジャンル表の編集
  $('catTable').addEventListener('input', (e) => {
    const tr = e.target.closest('tr'); if (!tr || !tr.dataset.cid) return;
    const c = S.categories.find((x) => x.id === tr.dataset.cid); if (!c) return;
    const f = e.target.dataset.f;
    c[f] = e.target.type === 'checkbox' ? e.target.checked : (f === 'order' ? +e.target.value : e.target.value);
    save(); fillCatSelects(); renderCategories(); renderOutput();
  });
  $('catTable').addEventListener('click', (e) => {
    const id = e.target.dataset.delCat; if (!id) return;
    const n = S.prompts.filter((p) => p.cat === id).length;
    if (!confirm(`ジャンル「${catById(id).name}」を削除する。中のプロンドプト${n}件も一緒に消える。よい？`.replace('プロンドプト', 'プロンプト'))) return;
    S.categories = S.categories.filter((c) => c.id !== id);
    S.prompts = S.prompts.filter((p) => p.cat !== id);
    sel = sel.filter((s) => s.cat !== id);
    save(); renderCatTable(); renderPmTable(); fillCatSelects(); renderCategories(); renderSelected(); renderOutput();
  });
  $('catAdd').addEventListener('click', () => {
    const name = $('catName').value.trim();
    if (!name) { toast('ジャンル名を入れて'); return; }
    S.categories.push({
      id: 'c' + uid(), name: name, order: +$('catOrder').value || 200,
      exclusive: $('catExclusive').checked, negative: $('catNegative').checked, desc: $('catDesc').value.trim()
    });
    $('catName').value = ''; $('catDesc').value = '';
    save(); renderCatTable(); fillCatSelects(); renderCategories(); toast('ジャンルを追加した');
  });

  // プロンプト表
  $('pmFilterCat').addEventListener('change', renderPmTable);
  $('pmSearch').addEventListener('input', renderPmTable);
  $('pmTable').addEventListener('input', (e) => {
    const tr = e.target.closest('tr'); if (!tr || !tr.dataset.pid) return;
    const p = promptById(tr.dataset.pid); if (!p) return;
    p[e.target.dataset.f] = e.target.value;
    sel.filter((s) => s.pid === p.id).forEach((s) => { s.en = p.en; s.ja = p.ja; s.cat = p.cat; });
    save(); renderCategories(); renderSelected(); renderOutput();
  });
  $('pmTable').addEventListener('click', (e) => {
    const id = e.target.dataset.delPm; if (!id) return;
    const p = promptById(id);
    if (!confirm(`「${p.ja}（${p.en}）」を削除する。よい？`)) return;
    S.prompts = S.prompts.filter((x) => x.id !== id);
    sel = sel.filter((s) => s.pid !== id);
    save(); renderPmTable(); renderCategories(); renderSelected(); renderOutput();
  });
  $('pmAdd').addEventListener('click', () => {
    const en = $('pmEn').value.trim(), ja = $('pmJa').value.trim();
    if (!en || !ja) { toast('英語と日本語の両方を入れて'); return; }
    S.prompts.push({ id: uid(), cat: $('pmCat').value, en: en, ja: ja, note: $('pmNote').value.trim() });
    $('pmEn').value = ''; $('pmJa').value = ''; $('pmNote').value = '';
    save(); renderPmTable(); renderCategories(); toast('プロンプトを追加した');
  });

  // チェックポイント
  $('cpList').addEventListener('input', (e) => {
    const box = e.target.closest('.cp'); if (!box) return;
    const c = S.checkpoints.find((x) => x.id === box.dataset.cid); if (!c) return;
    c[e.target.dataset.f] = e.target.value;
    save(); renderCheckpointSelects(); renderOutput();
  });
  $('cpList').addEventListener('click', (e) => {
    const id = e.target.dataset.delCp; if (!id) return;
    if (!confirm(`「${cpById(id).name}」を削除する。よい？`)) return;
    S.checkpoints = S.checkpoints.filter((c) => c.id !== id);
    if (S.settings.checkpoint === id) S.settings.checkpoint = (S.checkpoints[0] || { id: 'none' }).id;
    save(); renderCpList(); renderCheckpointSelects(); renderOutput();
  });
  $('cpAdd').addEventListener('click', () => {
    const name = $('cpName').value.trim();
    if (!name) { toast('モデル名を入れて'); return; }
    S.checkpoints.push({ id: 'cp' + uid(), name: name, pos: '', neg: '', note: '' });
    $('cpName').value = '';
    save(); renderCpList(); renderCheckpointSelects(); toast('チェックポイントを追加した');
  });
}

/* ---------------- 保存したプロンプト ---------------- */
function saveRecipe() {
  if (!sel.length) { toast('選択が空'); return; }
  const name = prompt('名前を付けて保存', new Date().toLocaleString('ja-JP'));
  if (name === null) return;
  const o = compose();
  S.recipes.unshift({
    id: uid(), name: name || '(無題)', at: new Date().toISOString(),
    checkpoint: $('buildCheckpoint').value, sel: JSON.parse(JSON.stringify(sel)),
    pos: o.pos, neg: o.neg
  });
  save(); toast('保存した'); renderRecipes();
}

function renderRecipes() {
  if (!S.recipes.length) { $('recipeList').innerHTML = '<p class="note">まだ保存がない。</p>'; return; }
  $('recipeList').innerHTML = S.recipes.map((r) => `
    <div class="recipe" data-rid="${esc(r.id)}">
      <div class="r-head">
        <span class="r-name">${esc(r.name)}</span>
        <span class="note">${esc(cpById(r.checkpoint).name)} ／ ${esc(new Date(r.at).toLocaleString('ja-JP'))}</span>
        <button class="btn-mini" data-act="load">読み込む</button>
        <button class="btn-mini" data-act="copy">コピー</button>
        <button class="btn-mini" data-act="del">削除</button>
      </div>
      <div class="r-body mono">${esc(r.pos)}</div>
      ${r.neg ? `<div class="r-body mono" style="color:var(--danger)">${esc(r.neg)}</div>` : ''}
    </div>`).join('');
}

function initRecipes() {
  $('recipeList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const box = e.target.closest('.recipe');
    const r = S.recipes.find((x) => x.id === box.dataset.rid); if (!r) return;
    if (b.dataset.act === 'load') {
      sel = JSON.parse(JSON.stringify(r.sel));
      $('buildCheckpoint').value = r.checkpoint;
      S.settings.checkpoint = r.checkpoint;
      renderCheckpointInfo(); renderCategories(); renderSelected(); renderOutput(); save();
      showTab('build'); toast('読み込んだ');
    }
    if (b.dataset.act === 'copy') {
      copyText(r.pos, 'ポジティブ');
    }
    if (b.dataset.act === 'del') {
      if (!confirm(`「${r.name}」を削除する。よい？`)) return;
      S.recipes = S.recipes.filter((x) => x.id !== r.id);
      save(); renderRecipes();
    }
  });
}

/* ---------------- 設定タブ ---------------- */
function renderStat() {
  $('dataStat').textContent =
    `ジャンル ${S.categories.length}件 ／ プロンプト ${S.prompts.length}件 ／ チェックポイント ${S.checkpoints.length}件 ／ 保存 ${S.recipes.length}件`;
}

function initSettings() {
  $('exportJson').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(S, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'prompt-studio-' + new Date().toISOString().slice(0, 10) + '.json';
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $('importJson').addEventListener('change', (e) => {
    const f = e.target.files[0]; if (!f) return;
    const fr = new FileReader();
    fr.onload = () => {
      try {
        const d = JSON.parse(fr.result);
        if (!d.categories || !d.prompts) throw new Error('形式が違う');
        if (!confirm('いまのデータを、読み込んだ内容で置き換える。よい？')) return;
        S = adoptData(d);
        sel = [];
        save(); bootRender(); toast('読み込んだ');
      } catch (err) {
        alert('読み込めなかった: ' + err.message);
      }
    };
    fr.readAsText(f);
    e.target.value = '';
  });
  $('resetData').addEventListener('click', () => {
    if (!confirm('登録した内容をすべて捨てて、初期データに戻す。よい？')) return;
    S = defaultData(); sel = []; collapsed = {};
    save(); bootRender(); toast('初期データに戻した');
  });
}

/* ---------------- 起動 ---------------- */
function bootRender() {
  collapsed = S.settings.collapsed || {};
  $('optQualityFirst').checked = !!S.settings.qualityFirst;
  $('optLowercase').checked = !!S.settings.lowercase;
  $('optSpaceUnderscore').checked = !!S.settings.spaceUnderscore;
  $('optModSplit').checked = !!S.settings.modSplit;
  $('breakMode').value = S.settings.breakMode || 'off';
  $('optAutoSort').checked = !!S.settings.autoSort;
  fillCatSelects();
  renderCheckpointSelects();
  renderCategories();
  renderSelected();
  renderOutput();
  renderCatTable();
  renderPmTable();
  renderCpList();
  renderRecipes();
  renderStat();
}

function boot() {
  S = load();
  initTabs();
  initBuild();
  initAnalyze();
  initManage();
  initRecipes();
  initSettings();
  bootRender();
  $('headerStatus').textContent = 'ローカル保存（このブラウザ）';
  if (Sync.on) Sync.probe().then((found) => {
    if (!found) return;
    Sync.pull();
    // 別の端末で触ってから戻ってきたときに読み直す
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Date.now() - Sync.lastPull > 3000) Sync.pull(); });
  });
  // 公開版（https）では一度開けば電波が無くても動くようにする
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}

if (typeof module !== 'undefined' && module.exports) {
  // Node からの単体テスト用（DOMに触れない関数だけ公開）
  module.exports = {
    norm: norm, splitTags: splitTags, parseToken: parseToken, parsePrompt: parsePrompt,
    promptTokens: promptTokens, tagText: tagText, modJa: modJa, planBreaks: planBreaks, dropSeen: dropSeen, organizePrompt: organizePrompt,
    rivalOf: rivalOf
  };
} else {
  boot();
}
