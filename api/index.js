// Серверная часть Муравья: одна функция Yandex Cloud Functions за API-шлюзом.
// Данные лежат в Object Storage:
//   accounts/<sha256 почты>.json — аккаунт {id, email, pass?, google?}
//   users/<id>/state.json        — задачи, теги, дорожные карты, стейкхолдеры и продукты {tasks: [], tags: [], roadmaps: [], stakeholders: [], products: []}
//   users/<id>/backups/<n>.json  — 20 последних состояний до изменений, по кругу
//   shares/<ключ>.json           — публичная ссылка на дорожную карту {u: id пользователя, r: id карты}
//   entities/<владелец>/<тип>/<id>.json — общий CRDT-документ и участники
//   users/<id>/sharing.json     — подписки на документы, уведомления и Web Push
//   users/<id>/agents.json      — названия, права, сроки и хэши ключей ИИ-агентов
const crypto = require('node:crypto');
const collaboration = require('./collaboration');
const agents = require('./agents');
const taskCommands = require('./taskCommands');
const mcp = require('./mcp');

const BUCKET = process.env.BUCKET;
// Секрет для подписи ключей входа (секрет MURAVEY_PASSWORD в GitHub)
const SECRET = Buffer.from(process.env.MURAVEY_PASSWORD_B64 || '', 'base64').toString('utf8');
// Идентификатор клиента Google OAuth; без него вход через Google скрыт
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const STORAGE = 'https://storage.yandexcloud.net';
// Ключ входа живёт месяц и продлевается при каждом открытии сайта
const TOKEN_TTL = 30 * 24 * 3600;

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const sign = (data) => crypto.createHmac('sha256', 'muravey:v2:' + SECRET).update(data).digest('base64url');

function issueToken(uid, email = '') {
    const body = b64url(JSON.stringify({u: uid, e: email || undefined, x: Math.floor(Date.now() / 1000) + TOKEN_TTL}));
    return `${body}.${sign(body)}`;
}

function readToken(token) {
    const [body, sig] = String(token).split('.');
    if (!body || !sig || !safeEqual(sig, sign(body))) return null;
    try {
        const {u, e, x} = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
        return typeof u === 'string' && x > Date.now() / 1000 ? {id: u, email: normEmail(e)} : null;
    } catch {
        return null;
    }
}

function safeEqual(a, b) {
    const x = Buffer.from(String(a));
    const y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const scrypt = (password, salt) =>
    new Promise((resolve, reject) =>
        crypto.scrypt(password, salt, 32, (e, key) => (e ? reject(e) : resolve(key.toString('base64url')))),
    );

async function hashPassword(password) {
    const salt = crypto.randomBytes(16).toString('base64url');
    return `${salt}:${await scrypt(password, salt)}`;
}

async function checkPassword(password, stored) {
    const [salt, hash] = String(stored || '').split(':');
    return Boolean(salt && hash) && safeEqual(await scrypt(password, salt), hash);
}

function reply(statusCode, body) {
    return {
        statusCode,
        headers: {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'},
        body: JSON.stringify(body),
    };
}

const fail = (statusCode, error) => Object.assign(new Error(error), {statusCode});

async function readJson(iam, key, withMeta = false) {
    const res = await fetch(`${STORAGE}/${BUCKET}/${key}`, {headers: {'X-YaCloud-SubjectToken': iam}});
    if (res.status === 404) return withMeta ? {data: null, etag: null} : null;
    if (!res.ok) throw new Error(`storage read ${res.status}: ${await res.text()}`);
    const data = await res.json();
    return withMeta ? {data, etag: res.headers?.get('etag') || null} : data;
}

async function writeJson(iam, key, value, expectedEtag = null, createOnly = false) {
    const res = await fetch(`${STORAGE}/${BUCKET}/${key}`, {
        method: 'PUT',
        headers: {
            'X-YaCloud-SubjectToken': iam,
            'Content-Type': 'application/json',
            ...(expectedEtag ? {'If-Match': expectedEtag} : {}),
            ...(createOnly ? {'If-None-Match': '*'} : {}),
        },
        body: JSON.stringify(value),
    });
    if (res.status === 412) throw fail(409, 'state_conflict');
    if (!res.ok) throw new Error(`storage write ${res.status}: ${await res.text()}`);
}

async function deleteKey(iam, key) {
    const res = await fetch(`${STORAGE}/${BUCKET}/${key}`, {method: 'DELETE', headers: {'X-YaCloud-SubjectToken': iam}});
    if (!res.ok && res.status !== 404) throw new Error(`storage delete ${res.status}: ${await res.text()}`);
}

const normEmail = (email) => String(email || '').trim().toLowerCase();
const accountKey = (email) => `accounts/${crypto.createHash('sha256').update(email).digest('hex')}.json`;
const stateKey = (uid) => `users/${uid}/state.json`;
const BACKUP_COUNT = 20;
const backupKey = (uid, slot) => `users/${uid}/backups/${slot}.json`;
const shareKey = (id) => `shares/${id}.json`;

const publicState = (state) => {
    const {_backupCursor, _revision, ...data} = state;
    return {tasks: [], tags: [], roadmaps: [], stakeholders: [], products: [], ...data};
};

const stateRevision = (state) => Number(state?._revision) || 0;

async function listBackups(uid, iam) {
    const saved = await Promise.all(
        Array.from({length: BACKUP_COUNT}, async (_, slot) => ({slot, data: await readJson(iam, backupKey(uid, slot))})),
    );
    return saved
        .filter(({data}) => data && typeof data.savedAt === 'string' && data.state && Array.isArray(data.state.tasks))
        .map(({slot, data}) => ({
            slot,
            savedAt: data.savedAt,
            tasks: data.state.tasks.length,
            tags: Array.isArray(data.state.tags) ? data.state.tags.length : 0,
            roadmaps: Array.isArray(data.state.roadmaps) ? data.state.roadmaps.length : 0,
            stakeholders: Array.isArray(data.state.stakeholders) ? data.state.stakeholders.length : 0,
            products: Array.isArray(data.state.products) ? data.state.products.length : 0,
        }))
        .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

/* ---------- вход через Google: проверяем id_token по открытым ключам Google ---------- */

let googleKeys = {at: 0, keys: []};

async function googleKey(kid) {
    if (Date.now() - googleKeys.at > 3600_000 || !googleKeys.keys.some((k) => k.kid === kid)) {
        const res = await fetch('https://www.googleapis.com/oauth2/v3/certs');
        if (!res.ok) throw new Error(`google certs ${res.status}`);
        googleKeys = {at: Date.now(), keys: (await res.json()).keys};
    }
    const jwk = googleKeys.keys.find((k) => k.kid === kid);
    return jwk && crypto.createPublicKey({key: jwk, format: 'jwk'});
}

async function verifyGoogle(idToken, nonce) {
    const [h, p, s] = String(idToken || '').split('.');
    if (!h || !p || !s) throw fail(401, 'bad_google_token');
    const header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'));
    const key = header.alg === 'RS256' && (await googleKey(header.kid));
    if (!key || !crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'))) {
        throw fail(401, 'bad_google_token');
    }
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
    const ok =
        ['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss) &&
        claims.aud === GOOGLE_CLIENT_ID &&
        claims.exp > Date.now() / 1000 &&
        nonce &&
        claims.nonce === nonce &&
        claims.email &&
        claims.email_verified === true;
    if (!ok) throw fail(401, 'bad_google_token');
    return {email: normEmail(claims.email), sub: claims.sub};
}

/* ---------- задачи ---------- */

const upsert = (arr, item) => {
    const i = arr.findIndex((x) => x.id === item.id);
    return i === -1 ? [...arr, item] : arr.map((x) => (x.id === item.id ? item : x));
};

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v) && typeof v.id === 'string';

// ключ публичной ссылки выдаёт только сервер: из присланной карты его не берём
const keepShare = (roadmaps, item) => ({...item, shareId: roadmaps.find((r) => r.id === item.id)?.shareId ?? null});

async function handle(req, headers, iam) {
    if (req.action === 'ping') return {ok: true, google: GOOGLE_CLIENT_ID || undefined};

    if (req.action === 'signup') {
        const email = normEmail(req.email);
        if (!/^\S+@\S+\.\S+$/.test(email)) throw fail(400, 'bad_email');
        if (String(req.password || '').length < 6) throw fail(400, 'weak_password');
        if (await readJson(iam, accountKey(email))) throw fail(409, 'user_already_exists');
        const account = {id: crypto.randomUUID(), email, pass: await hashPassword(req.password), createdAt: Date.now()};
        await writeJson(iam, accountKey(email), account);
        return {token: issueToken(account.id, account.email)};
    }

    if (req.action === 'login') {
        const account = await readJson(iam, accountKey(normEmail(req.email)));
        if (!account || !(await checkPassword(String(req.password || ''), account.pass))) throw fail(401, 'wrong_password');
        return {token: issueToken(account.id, account.email)};
    }

    // просмотр дорожной карты по публичной ссылке — без входа и без задач
    if (req.action === 'sharedRoadmap') {
        const id = String(req.id || '');
        if (!/^[\w-]{16,64}$/.test(id)) throw fail(404, 'not_found');
        const link = await readJson(iam, shareKey(id));
        const owner = link && (await readJson(iam, stateKey(link.u)));
        const map = owner && (owner.roadmaps || []).find((r) => r.id === link.r && r.shareId === id);
        if (!map) throw fail(404, 'not_found');
        return {
            roadmap: {
                title: map.title,
                description: map.description || '',
                scale: map.scale,
                from: map.from,
                to: map.to,
                milestones: (map.milestones || []).map(({id, title, start, end, owner, blockedBy, status, risk, color, epicId}) => ({
                    id,
                    title,
                    start,
                    end,
                    owner: owner || '',
                    blockedBy: blockedBy || [],
                    status: status || undefined,
                    risk: status === 'risk' ? risk || '' : undefined,
                    color: color || undefined,
                    epicId: epicId || null,
                })),
                epics: (map.epics || []).map(({id, title}) => ({id, title})),
                deadlines: (map.deadlines || []).map(({id, title, date}) => ({id, title, date})),
            },
        };
    }

    if (req.action === 'google') {
        if (!GOOGLE_CLIENT_ID) throw fail(400, 'google_disabled');
        const {email, sub} = await verifyGoogle(req.idToken, req.nonce);
        // почта подтверждена Google, поэтому вход через Google открывает и аккаунт, созданный по паролю
        let account = await readJson(iam, accountKey(email));
        if (!account) {
            account = {id: crypto.randomUUID(), email, google: sub, createdAt: Date.now()};
            await writeJson(iam, accountKey(email), account);
        } else if (account.google !== sub) {
            account = {...account, google: sub};
            await writeJson(iam, accountKey(email), account);
        }
        return {token: issueToken(account.id, account.email)};
    }

    const auth = headers.Authorization || headers.authorization || '';
    const identity = readToken(auth.replace(/^Bearer\s+/i, ''));
    if (!identity) throw fail(401, 'unauthorized');
    return authenticated(req, identity, iam);
}

async function authenticated(req, identity, iam) {
    const uid = identity.id;
    const deps = {readJson, writeJson, deleteKey, fail, stateKey, accountKey, normEmail, shareKey, publicState, safeEqual};
    const managedAgents = await agents.handle(req, identity, iam, deps);
    if (managedAgents) return managedAgents;
    const collaborative = await collaboration.handle(req, identity, iam, deps);
    if (collaborative) return collaborative;

    if (req.action === 'listBackups') return {backups: await listBackups(uid, iam)};
    const state = await updateState(req, uid, iam, identity.email);
    if (req.action !== 'state') await collaboration.syncStateRevision(uid, state.stateRevision, iam, deps);
    await collaboration.syncLegacyState(req, identity, iam, deps, state);
    await collaboration.updatePublicShare(req, identity, iam, deps, state);
    return collaboration.workspace(identity, iam, deps, state);
}

async function updateState(req, uid, iam, email = '') {
    for (let attempt = 0; attempt < 4; attempt++) {
        const saved = await readJson(iam, stateKey(uid), true);
        let state = {tasks: [], tags: [], roadmaps: [], stakeholders: [], products: [], ...(saved.data || {})};
        const before = {...state};
        if (req.action === 'state') {
            return {...publicState(state), stateRevision: stateRevision(state), token: issueToken(uid, email)};
        }
        const findMap = (id) => {
            const map = state.roadmaps.find((r) => r.id === id);
            if (!map) throw fail(404, 'not_found');
            return map;
        };
        let createdShare = null;
        let removedShare = null;

        try {
            switch (req.action) {
                case 'agentCreateTask': {
                    const result = taskCommands.create(req.input, state, new Date().toISOString(), req.today, fail);
                    if (!result.changed) return {...publicState(state), stateRevision: stateRevision(state)};
                    state.tasks = upsert(state.tasks, result.task);
                    break;
                }
                case 'agentPatchTask': {
                    const result = taskCommands.patch(req.id, req.patch, state, new Date().toISOString(), req.today, fail);
                    if (!result.changed) return {...publicState(state), stateRevision: stateRevision(state)};
                    state.tasks = upsert(state.tasks, result.task);
                    break;
                }
                case 'saveTask':
                    if (!isObj(req.item)) throw fail(400, 'bad_item');
                    state.tasks = upsert(state.tasks, req.item);
                    break;
                case 'removeTask':
                    state.tasks = state.tasks.filter((t) => t.id !== req.id);
                    break;
                case 'saveTag':
                    if (!isObj(req.item)) throw fail(400, 'bad_item');
                    state.tags = upsert(state.tags, req.item);
                    break;
                case 'removeTag':
                    state.tags = state.tags.filter((t) => t.id !== req.id);
                    break;
                case 'saveRoadmap':
                    if (!isObj(req.item)) throw fail(400, 'bad_item');
                    state.roadmaps = upsert(state.roadmaps, keepShare(state.roadmaps, req.item));
                    break;
                case 'removeRoadmap': {
                    const map = state.roadmaps.find((r) => r.id === req.id);
                    if (map?.shareId) removedShare = map.shareId;
                    state.roadmaps = state.roadmaps.filter((r) => r.id !== req.id);
                    break;
                }
                case 'saveStakeholderMap':
                    if (!isObj(req.item)) throw fail(400, 'bad_item');
                    state.stakeholders = upsert(state.stakeholders, req.item);
                    break;
                case 'removeStakeholderMap':
                    state.stakeholders = state.stakeholders.filter((m) => m.id !== req.id);
                    break;
                case 'saveProduct':
                    if (!isObj(req.item)) throw fail(400, 'bad_item');
                    state.products = upsert(state.products, req.item);
                    break;
                case 'removeProduct':
                    state.products = state.products.filter((p) => p.id !== req.id);
                    break;
                case 'shareRoadmap': {
                    const map = findMap(req.id);
                    if (!map.shareId) {
                        createdShare = crypto.randomBytes(18).toString('base64url');
                        await writeJson(iam, shareKey(createdShare), {u: uid, r: map.id});
                        state.roadmaps = state.roadmaps.map((r) =>
                            r.id === map.id ? {...r, shareId: createdShare} : r,
                        );
                    }
                    break;
                }
                case 'unshareRoadmap': {
                    const map = findMap(req.id);
                    if (map.shareId) {
                        removedShare = map.shareId;
                        state.roadmaps = state.roadmaps.map((r) => (r.id === map.id ? {...r, shareId: null} : r));
                    }
                    break;
                }
                case 'restoreBackup': {
                    const slot = Number(req.slot);
                    if (!Number.isInteger(slot) || slot < 0 || slot >= BACKUP_COUNT) throw fail(400, 'bad_backup');
                    const backup = await readJson(iam, backupKey(uid, slot));
                    if (
                        !backup?.state ||
                        !['tasks', 'tags', 'roadmaps', 'stakeholders', 'products'].every((key) =>
                            Array.isArray(backup.state[key]),
                        )
                    ) {
                        throw fail(404, 'backup_not_found');
                    }
                    state = {tasks: [], tags: [], roadmaps: [], stakeholders: [], products: [], ...backup.state};
                    // публичная ссылка остаётся только у карты, для которой она сейчас активна
                    state.roadmaps = state.roadmaps.map((r) => ({
                        ...r,
                        shareId: before.roadmaps.find((current) => current.id === r.id)?.shareId ?? null,
                    }));
                    break;
                }
                case 'import':
                    if (!Array.isArray(req.tasks) || !Array.isArray(req.tags)) throw fail(400, 'bad_import');
                    for (const t of req.tasks) if (isObj(t)) state.tasks = upsert(state.tasks, t);
                    for (const t of req.tags) if (isObj(t)) state.tags = upsert(state.tags, t);
                    for (const r of req.roadmaps || [])
                        if (isObj(r)) state.roadmaps = upsert(state.roadmaps, keepShare(state.roadmaps, r));
                    for (const m of req.stakeholders || [])
                        if (isObj(m)) state.stakeholders = upsert(state.stakeholders, m);
                    for (const p of req.products || []) if (isObj(p)) state.products = upsert(state.products, p);
                    break;
                default:
                    throw fail(400, 'unknown_action');
            }
            if (saved.data !== null) {
                const previousSlot = saved.data?._backupCursor;
                const slot = Number.isInteger(previousSlot) ? (previousSlot + 1) % BACKUP_COUNT : 0;
                await writeJson(iam, backupKey(uid, slot), {
                    version: 1,
                    savedAt: new Date().toISOString(),
                    state: publicState(before),
                });
                state._backupCursor = slot;
            }
            state._revision = stateRevision(saved.data) + 1;
            await writeJson(iam, stateKey(uid), state, saved.etag, saved.data === null);
        } catch (e) {
            if (createdShare) await deleteKey(iam, shareKey(createdShare)).catch(() => {});
            if (e?.statusCode === 409 && e.message === 'state_conflict' && attempt < 3) continue;
            throw e;
        }
        if (removedShare) await deleteKey(iam, shareKey(removedShare));
        return {...publicState(state), stateRevision: stateRevision(state)};
    }
    throw fail(409, 'state_conflict');
}

module.exports.handler = async function (event, context) {
    let req = {};
    try {
        const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : event.body;
        req = JSON.parse(raw || '{}');
    } catch {
        return reply(400, {error: 'bad_json'});
    }

    if (!SECRET || !BUCKET) return reply(500, {error: 'not_configured'});

    const iam = context && context.token && context.token.access_token;
    if (!iam) return reply(500, {error: 'no_service_account'});

    try {
        const path = String(event.path || '').replace(/\/+$/, '');
        if (path === '/mcp' || req.jsonrpc === '2.0') {
            const deps = {readJson, writeJson, deleteKey, fail, stateKey, accountKey, normEmail, shareKey, publicState, safeEqual};
            return await mcp.handle(event, req, {
                ...deps,
                authenticate: (token) => agents.authenticate(token, iam, deps),
                run: (action, identity) => authenticated(action, identity, iam),
            });
        }
        return reply(200, await handle(req, event.headers || {}, iam));
    } catch (e) {
        if (e.statusCode) return reply(e.statusCode, {error: e.message});
        console.error(e);
        return reply(502, {error: 'storage_error'});
    }
};
