// Ленты и MOEX ISS. Внутренние адреса не запрашиваем.

function decode(value) {
  return String(value || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function tagText(block, name) {
  const match = block.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
  return match ? decode(match[1]) : '';
}

function atomLink(block) {
  const match = block.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*>/i);
  return match ? decode(match[1]) : '';
}

function parseFeed(xml) {
  const blocks = String(xml || '').match(/<(item|entry)\b[\s\S]*?<\/\1>/gi) || [];
  return blocks.slice(0, 5).map((block) => ({
    title: tagText(block, 'title'),
    url: atomLink(block) || tagText(block, 'link'),
    summary: (tagText(block, 'description') || tagText(block, 'summary') || tagText(block, 'content')).slice(0, 500),
  })).filter((item) => item.title);
}

function parseMoex(text) {
  const json = JSON.parse(text);
  const table = json && json.securities;
  if (!table || !Array.isArray(table.columns) || !Array.isArray(table.data)) return [];
  const idAt = table.columns.indexOf('SECID');
  const nameAt = table.columns.indexOf('SHORTNAME');
  if (idAt < 0) return [];
  return table.data.slice(0, 8).map((row) => {
    const id = String(row[idAt] || '').trim();
    const name = nameAt >= 0 ? String(row[nameAt] || '').trim() : '';
    return {
      title: [id, name].filter(Boolean).join(' '),
      url: id ? `https://iss.moex.com/iss/securities/${encodeURIComponent(id)}.json` : '',
      summary: 'Бумага с публичного ISS Мосбиржи.',
    };
  }).filter((item) => item.title && item.url);
}

function isPublicHttp(value) {
  let url;
  try {
    url = new URL(value);
  } catch (_) {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false;
  if (host === '0.0.0.0' || host === '::1' || host === '169.254.169.254') return false;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!ipv4) return true;
  const parts = ipv4.slice(1).map(Number);
  if (parts.some((part) => part > 255)) return false;
  const [a, b] = parts;
  if (a === 10 || a === 127 || a === 0) return false;
  if (a === 169 && b === 254) return false;
  if (a === 192 && b === 168) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  return true;
}

function header(res, name) {
  if (!res || !res.headers) return '';
  if (typeof res.headers.get === 'function') return res.headers.get(name) || '';
  return res.headers[name] || res.headers[name.toLowerCase()] || '';
}

async function fetchPublic(url, fetchFn) {
  if (!isPublicHttp(url)) {
    const error = new Error('адрес источника не публичный');
    error.status = 400;
    throw error;
  }
  let current = url;
  const fetchImpl = fetchFn || fetch;
  for (let hop = 0; hop < 3; hop += 1) {
    const response = await fetchImpl(current, {
      redirect: 'manual',
      headers: {
        'User-Agent': 'Gornilo/0.2',
        Accept: 'application/rss+xml, application/atom+xml, application/xml, application/json, text/xml, */*',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (response.status >= 300 && response.status < 400) {
      const location = header(response, 'location');
      if (!location) throw new Error('редирект без адреса');
      current = new URL(location, current).href;
      if (!isPublicHttp(current)) throw new Error('редирект на внутренний адрес');
      continue;
    }
    return response;
  }
  throw new Error('слишком много редиректов');
}

module.exports = {
  decode,
  parseFeed,
  parseMoex,
  isPublicHttp,
  fetchPublic,
};
