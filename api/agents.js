const crypto = require('node:crypto');

const MAX_AGENTS = 10;
const ACCESSES = new Set(['read', 'write']);
const agentsKey = (uid) => `users/${uid}/agents.json`;
const hashSecret = (secret) => crypto.createHash('sha256').update(secret).digest('base64url');

function publicAgent(agent) {
    return {
        id: agent.id,
        name: agent.name,
        access: agent.access,
        createdAt: agent.createdAt,
        expiresAt: agent.expiresAt ?? null,
    };
}

async function readAgents(uid, iam, deps, withMeta = false) {
    const saved = await deps.readJson(iam, agentsKey(uid), true);
    const exists = saved.data !== null;
    const data = saved.data && Array.isArray(saved.data.tokens) ? saved.data : {version: 1, tokens: []};
    return withMeta ? {...saved, exists, data} : data.tokens;
}

async function authenticate(token, iam, deps) {
    const match = /^mrv_([\w-]{1,128})\.([\w-]{1,128})\.([A-Za-z0-9_-]{32,64})$/.exec(String(token || ''));
    if (!match) return null;
    const [, uid, id, secret] = match;
    const agents = await readAgents(uid, iam, deps);
    const agent = agents.find((item) => item.id === id);
    if (!agent || !ACCESSES.has(agent.access) || typeof agent.tokenHash !== 'string') return null;
    if (agent.expiresAt && Date.parse(agent.expiresAt) <= Date.now()) return null;
    if (!deps.safeEqual(agent.tokenHash, hashSecret(secret))) return null;
    return {id: uid, email: '', agentId: id, agentName: agent.name, access: agent.access};
}

async function create(req, identity, iam, deps) {
    const name = String(req.name || '').trim();
    const access = String(req.access || '');
    const expiresInDays = Number(req.expiresInDays ?? 90);
    if (!name || name.length > 60) throw deps.fail(400, 'bad_agent_name');
    if (!ACCESSES.has(access)) throw deps.fail(400, 'bad_agent_access');
    if (!Number.isInteger(expiresInDays) || expiresInDays < 0 || expiresInDays > 3650) {
        throw deps.fail(400, 'bad_agent_expiration');
    }

    const id = crypto.randomUUID();
    const secret = crypto.randomBytes(32).toString('base64url');
    const createdAt = new Date().toISOString();
    const agent = {
        id,
        name,
        access,
        tokenHash: hashSecret(secret),
        createdAt,
        expiresAt: expiresInDays ? new Date(Date.now() + expiresInDays * 864e5).toISOString() : null,
    };

    for (let attempt = 0; attempt < 5; attempt++) {
        const saved = await readAgents(identity.id, iam, deps, true);
        if (saved.data.tokens.length >= MAX_AGENTS) throw deps.fail(409, 'too_many_agents');
        const next = {version: 1, tokens: [...saved.data.tokens, agent]};
        try {
            await deps.writeJson(iam, agentsKey(identity.id), next, saved.etag, !saved.exists);
            return {agent: publicAgent(agent), token: `mrv_${identity.id}.${id}.${secret}`};
        } catch (e) {
            if (e?.statusCode !== 409 || attempt === 4) throw e;
        }
    }
    throw deps.fail(409, 'state_conflict');
}

async function revoke(req, identity, iam, deps) {
    const id = String(req.id || '');
    if (!/^[\w-]{1,128}$/.test(id)) throw deps.fail(400, 'bad_agent');
    for (let attempt = 0; attempt < 5; attempt++) {
        const saved = await readAgents(identity.id, iam, deps, true);
        const tokens = saved.data.tokens.filter((item) => item.id !== id);
        if (tokens.length === saved.data.tokens.length) throw deps.fail(404, 'agent_not_found');
        try {
            await deps.writeJson(iam, agentsKey(identity.id), {version: 1, tokens}, saved.etag, false);
            return {ok: true};
        } catch (e) {
            if (e?.statusCode !== 409 || attempt === 4) throw e;
        }
    }
    throw deps.fail(409, 'state_conflict');
}

async function handle(req, identity, iam, deps) {
    if (req.action === 'listAgents') return {agents: (await readAgents(identity.id, iam, deps)).map(publicAgent)};
    if (req.action === 'createAgent') return create(req, identity, iam, deps);
    if (req.action === 'revokeAgent') return revoke(req, identity, iam, deps);
    return null;
}

module.exports = {authenticate, handle};
