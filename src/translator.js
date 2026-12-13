'use strict';

const CACHE_LIMIT = 120;
const translationCache = new Map();

function getFetch() {
  try {
    const electron = require('electron');
    if (electron && electron.net && typeof electron.net.fetch === 'function') {
      return electron.net.fetch.bind(electron.net);
    }
  } catch {
    // Fallback to Node built-in fetch outside Electron
  }
  return globalThis.fetch;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const doFetch = getFetch();
    return await doFetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Detect translation direction for English <-> Chinese.
 * @param {string} text
 * @param {'auto'|'zh-en'|'en-zh'} mode
 * @returns {{ from: 'zh-CN'|'en', to: 'en'|'zh-CN', detected: 'zh'|'en' }}
 */
function resolveDirection(text, mode = 'auto') {
  if (mode === 'zh-en') {
    return { from: 'zh-CN', to: 'en', detected: 'zh' };
  }
  if (mode === 'en-zh') {
    return { from: 'en', to: 'zh-CN', detected: 'en' };
  }

  const cjkMatches = text.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g) || [];
  const latinWords = text.match(/[A-Za-z]+/g) || [];

  // If there are Chinese characters and they aren't dwarfed by an English passage, treat as Chinese -> English
  if (cjkMatches.length > 0 && (latinWords.length === 0 || cjkMatches.length * 2 >= latinWords.length)) {
    return { from: 'zh-CN', to: 'en', detected: 'zh' };
  }
  return { from: 'en', to: 'zh-CN', detected: 'en' };
}

function getCache(key) {
  if (!translationCache.has(key)) return null;
  const val = translationCache.get(key);
  translationCache.delete(key);
  translationCache.set(key, val);
  return val;
}

function setCache(key, value) {
  if (translationCache.has(key)) {
    translationCache.delete(key);
  } else if (translationCache.size >= CACHE_LIMIT) {
    const oldestKey = translationCache.keys().next().value;
    translationCache.delete(oldestKey);
  }
  translationCache.set(key, value);
}

async function translateWithGoogle(text, from, to) {
  const url =
    'https://translate.googleapis.com/translate_a/single' +
    `?client=gtx&hl=zh-CN&sl=${encodeURIComponent(from)}&tl=${encodeURIComponent(to)}` +
    `&dt=t&dt=bd&dt=rm&q=${encodeURIComponent(text)}`;

  const res = await fetchWithTimeout(
    url,
    {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      }
    },
    6000
  );

  if (!res.ok) {
    throw new Error(`Google HTTP ${res.status}`);
  }

  const data = await res.json();
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new Error('Google malformed response');
  }

  let translated = '';
  let phonetic = '';
  for (const seg of data[0]) {
    if (Array.isArray(seg)) {
      if (typeof seg[0] === 'string') {
        translated += seg[0];
      }
      // seg[2] is the romanization/pinyin of the translated output
      if (!phonetic && seg[0] == null && seg[1] == null && typeof seg[2] === 'string' && seg[2].trim()) {
        phonetic = seg[2].trim();
      }
    }
  }

  translated = translated.trim();
  if (!translated) {
    throw new Error('Google empty translation');
  }

  const dict = [];
  if (Array.isArray(data[1])) {
    for (const entry of data[1].slice(0, 4)) {
      if (Array.isArray(entry) && typeof entry[0] === 'string' && Array.isArray(entry[1])) {
        dict.push({
          pos: entry[0],
          terms: entry[1].slice(0, 5)
        });
      }
    }
  }

  return {
    translated,
    phonetic,
    dict,
    engine: 'Google'
  };
}

async function translateWithMyMemory(text, from, to) {
  const pair = `${from}|${to}`;
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(pair)}`;

  const res = await fetchWithTimeout(url, {}, 6000);

  if (!res.ok) {
    throw new Error(`MyMemory HTTP ${res.status}`);
  }

  const data = await res.json();
  const translated = data?.responseData?.translatedText?.trim();
  if (!translated || data?.quotaFinished) {
    throw new Error('MyMemory unavailable or empty');
  }

  return {
    translated,
    phonetic: '',
    dict: [],
    engine: 'MyMemory'
  };
}

async function translateWithYoudao(text, from, to) {
  const type = from === 'zh-CN' ? 'ZH_CN2EN' : 'EN2ZH_CN';
  const url = `https://fanyi.youdao.com/translate?&doctype=json&type=${type}&i=${encodeURIComponent(text)}`;

  const res = await fetchWithTimeout(url, {}, 6000);

  if (!res.ok) {
    throw new Error(`Youdao HTTP ${res.status}`);
  }

  const data = await res.json();
  if (!Array.isArray(data?.translateResult)) {
    throw new Error('Youdao malformed response');
  }

  const translated = data.translateResult
    .map((para) => (Array.isArray(para) ? para.map((seg) => seg.tgt || '').join('') : ''))
    .join('\n')
    .trim();

  if (!translated) {
    throw new Error('Youdao empty translation');
  }

  return {
    translated,
    phonetic: '',
    dict: [],
    engine: 'Youdao'
  };
}

async function translateText(rawText, mode = 'auto') {
  const text = (rawText || '').trim();
  if (!text) {
    return {
      text: '',
      translated: '',
      phonetic: '',
      dict: [],
      from: 'zh-CN',
      to: 'en',
      detected: 'zh',
      engine: ''
    };
  }

  const { from, to, detected } = resolveDirection(text, mode);
  const cacheKey = `${from}|${to}|${text}`;
  const cached = getCache(cacheKey);
  if (cached) {
    return { ...cached, cached: true };
  }

  const providers = [
    () => translateWithGoogle(text, from, to),
    () => translateWithMyMemory(text, from, to),
    () => translateWithYoudao(text, from, to)
  ];

  const errors = [];
  for (const run of providers) {
    try {
      const out = await run();
      const result = {
        text,
        translated: out.translated,
        phonetic: out.phonetic || '',
        dict: out.dict || [],
        from,
        to,
        detected,
        engine: out.engine
      };
      setCache(cacheKey, result);
      return result;
    } catch (err) {
      errors.push(err.message || String(err));
    }
  }

  throw new Error(`翻译服务暂不可用（${errors.join(' / ')}）`);
}

module.exports = {
  resolveDirection,
  translateText
};
