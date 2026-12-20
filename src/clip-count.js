/* CLIPトークン数の計算（SD1.5 / SDXL 系のテキストエンコーダと同じ数え方）
   OpenAI CLIP の simple_tokenizer.py を移植したもの。数えるだけなので語彙IDは持たない
   （BPEの結合順だけで分割結果が決まる）。結合表は clip-merges.js。
   A1111 の「◯/75」表示もこの分割数を数えている。 */
var ClipCount = (function () {
  'use strict';
  var mergesTxt = (typeof CLIP_MERGES_TXT !== 'undefined') ? CLIP_MERGES_TXT
    : (typeof require === 'function' ? require('./clip-merges.js') : '');

  // 結合表：「a b」→ 順位。CLIPは先頭の 49152-256-2 件だけを使う
  var ranks = new Map();
  mergesTxt.split('\n').slice(0, 49152 - 256 - 2).forEach(function (line, i) {
    if (line) ranks.set(line, i);
  });

  // bytes_to_unicode：各バイトを表示可能な1文字に対応させる
  var byteEncoder = (function () {
    var bs = [];
    var i;
    for (i = 33; i <= 126; i++) bs.push(i);
    for (i = 161; i <= 172; i++) bs.push(i);
    for (i = 174; i <= 255; i++) bs.push(i);
    var cs = bs.slice();
    var n = 0;
    for (i = 0; i < 256; i++) {
      if (bs.indexOf(i) < 0) { bs.push(i); cs.push(256 + n); n++; }
    }
    var m = {};
    bs.forEach(function (b, k) { m[b] = String.fromCharCode(cs[k]); });
    return m;
  })();

  var PAT = /<\|startoftext\|>|<\|endoftext\|>|'s|'t|'re|'ve|'m|'ll|'d|[\p{L}]+|[\p{N}]|[^\s\p{L}\p{N}]+/giu;
  var cache = new Map();

  function utf8Bytes(s) {
    if (typeof TextEncoder !== 'undefined') return Array.from(new TextEncoder().encode(s));
    return Array.from(Buffer.from(s, 'utf8'));
  }

  function bpe(token) {
    if (cache.has(token)) return cache.get(token);
    var word = Array.from(token);
    word[word.length - 1] = word[word.length - 1] + '</w>';
    while (word.length > 1) {
      var best = null, bestRank = Infinity;
      for (var i = 0; i < word.length - 1; i++) {
        var r = ranks.get(word[i] + ' ' + word[i + 1]);
        if (r !== undefined && r < bestRank) { bestRank = r; best = i; }
      }
      if (best === null) break;
      var a = word[best], b = word[best + 1];
      var next = [];
      for (var j = 0; j < word.length; j++) {
        if (j < word.length - 1 && word[j] === a && word[j + 1] === b) { next.push(a + b); j++; }
        else next.push(word[j]);
      }
      word = next;
    }
    cache.set(token, word);
    return word;
  }

  /* テキスト → トークン文字列の配列（</w> は単語末の印） */
  function tokenize(text) {
    var clean = String(text || '').replace(/\s+/g, ' ').trim().toLowerCase();
    var out = [];
    var m;
    PAT.lastIndex = 0;
    while ((m = PAT.exec(clean)) !== null) {
      var enc = utf8Bytes(m[0]).map(function (b) { return byteEncoder[b]; }).join('');
      Array.prototype.push.apply(out, bpe(enc));
    }
    return out;
  }

  function count(text) { return tokenize(text).length; }

  return { tokenize: tokenize, count: count, ready: ranks.size > 0 };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = ClipCount;
