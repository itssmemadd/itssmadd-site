// Cloudflare Pages Function: moodboard upload proxy.
// The GitHub token lives ONLY here as a server-side secret (env.GITHUB_TOKEN).
// The browser never sees it. Requests are authorised with the EDITOR
// password (only Mohamed): SHA-256 must match editorHash in data.json.
// The model viewer password cannot upload or save. Fallback to the viewer
// password only until an editorHash is set.
// Endpoints (same origin, so no CORS needed):
//   GET  /api/moodboard?action=data              -> current data.json
//   POST /api/moodboard?action=upload (multipart: file, path, password)
//   POST /api/moodboard?action=save    (json: { data, password })
const OWNER = 'itssmemadd';
const REPO = 'itssmadd-site';
const BRANCH = 'main';

function b64encodeBytes(bytes) {
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  }
  return btoa(bin);
}

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function gh(env, method, path, body) {
  if (!env.GITHUB_TOKEN) throw new Error('Server is not configured yet (GITHUB_TOKEN missing). Add it in Cloudflare Pages > Settings > Environment variables.');
  const r = await fetch('https://api.github.com' + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + env.GITHUB_TOKEN,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'moodboard-admin',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  let j = null;
  try { j = JSON.parse(t); } catch (e) { /* plain text */ }
  if (!r.ok) throw new Error((j && j.message) || ('GitHub error ' + r.status));
  return j;
}

async function getData(env) {
  const d = await gh(env, 'GET', `/repos/${OWNER}/${REPO}/contents/engagement/data.json?ref=${BRANCH}`);
  const text = atob(d.content.replace(/\n/g, ''));
  return { json: JSON.parse(text), sha: d.sha };
}

function json(body, status) {
  return new Response(JSON.stringify(body), { status: status || 200, headers: { 'Content-Type': 'application/json' } });
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const action = url.searchParams.get('action');
  try {
    if (request.method === 'GET' && action === 'data') {
      const { json: data } = await getData(env);
      return json(data);
    }

    if (request.method === 'POST' && action === 'upload') {
      const fd = await request.formData();
      const password = fd.get('password');
      const file = fd.get('file');
      const path = fd.get('path');
      if (!password || !file || !path) return json({ error: 'Missing fields.' }, 400);
      if (typeof path !== 'string' || !path.startsWith('engagement/images/') || path.includes('..')) {
        return json({ error: 'Bad upload path.' }, 400);
      }
      const { json: cur } = await getData(env);
      const authHash = cur.editorHash || cur.passwordHash;
      if (!authHash || (await sha256Hex(String(password))) !== authHash) {
        return json({ error: 'Wrong password.' }, 403);
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.length > 12 * 1024 * 1024) return json({ error: 'Photo is too large (max 12 MB).' }, 400);
      await gh(env, 'PUT', `/repos/${OWNER}/${REPO}/contents/${path}`, {
        message: 'Engagement: upload ' + path,
        content: b64encodeBytes(bytes),
        branch: BRANCH,
      });
      return json({ ok: true, path });
    }

    if (request.method === 'POST' && action === 'save') {
      const body = await request.json();
      const { data, password } = body || {};
      if (!data || !password) return json({ error: 'Missing fields.' }, 400);
      const cur = await getData(env);
      const authHash = cur.json.editorHash || cur.json.passwordHash;
      if (!authHash || (await sha256Hex(String(password))) !== authHash) {
        return json({ error: 'Wrong password.' }, 403);
      }
      const content = b64encodeBytes(new TextEncoder().encode(JSON.stringify(data, null, 2)));
      await gh(env, 'PUT', `/repos/${OWNER}/${REPO}/contents/engagement/data.json`, {
        message: 'Engagement: update via admin',
        content,
        sha: cur.sha,
        branch: BRANCH,
      });
      return json({ ok: true });
    }

    return json({ error: 'Not found.' }, 404);
  } catch (e) {
    return json({ error: String((e && e.message) || e) }, 500);
  }
}
