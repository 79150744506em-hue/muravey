const crypto = require('node:crypto');
const {McpServer, createMcpHandler} = require('@modelcontextprotocol/server');
const {z} = require('zod');
const collaboration = require('./collaboration');

const MAX_BODY_BYTES = 256 * 1024;
const idSchema = z.string().regex(/^[\w-]{1,128}$/);
const daySchema = z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine((value) => {
        const date = new Date(`${value}T00:00:00Z`);
        return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
    });
const optionalDaySchema = z.union([daySchema, z.null()]);
const listSchema = z.enum(['backlog', 'today', 'focus']);
const pageSchema = {
    limit: z.number().int().min(1).max(100).default(50),
    cursor: z.string().regex(/^\d+$/).optional(),
};
const todaySchema = daySchema.optional();

const utcToday = () => new Date().toISOString().slice(0, 10);

function effectiveList(task, today) {
    if (task.list !== 'focus' && task.dueDate === today) return 'today';
    if (task.list === 'today' && task.plannedFor !== today) return 'backlog';
    return task.list;
}

function taskSummary(task, today) {
    const {description: _description, comments = [], ...data} = task;
    return {...data, effectiveList: effectiveList(task, today), commentCount: comments.length};
}

function page(items, args, fail) {
    const offset = args.cursor ? Number(args.cursor) : 0;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > items.length) throw fail(400, 'bad_cursor');
    const end = Math.min(items.length, offset + args.limit);
    return {items: items.slice(offset, end), total: items.length, nextCursor: end < items.length ? String(end) : null};
}

function decode(document, deps) {
    return collaboration.entityFromDocument(document, deps.fail);
}

function entities(workspace, kind, field, identity, deps) {
    const documents = (workspace.documents || []).filter((document) => document.kind === kind);
    const owned = new Set(documents.filter((document) => document.ownerId === identity.id).map((document) => document.id));
    const result = (workspace[field] || [])
        .filter((item) => !owned.has(item.id))
        .map((item) => ({item, ownerId: identity.id, access: 'owner'}));
    for (const document of documents) {
        const value = {item: decode(document, deps), ownerId: document.ownerId, access: document.access};
        const index = result.findIndex((entry) => entry.item.id === value.item.id && entry.ownerId === value.ownerId);
        if (index < 0) result.push(value);
        else result[index] = value;
    }
    return result;
}

function findEntity(items, id, ownerId, fail) {
    const matches = items.filter((entry) => entry.item.id === id && (!ownerId || entry.ownerId === ownerId));
    if (!matches.length) throw fail(404, 'not_found');
    if (matches.length > 1) throw fail(409, 'ambiguous_entity');
    return matches[0];
}

function effort(task) {
    return Object.values(task.estimates || {}).reduce(
        (sum, value) => sum + (typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0),
        0,
    );
}

function rice(task) {
    return (
        (Math.max(0, task.reach) * task.impact * (Math.min(100, Math.max(0, task.confidence)) / 100)) /
        Math.max(1, effort(task))
    );
}

function output(data) {
    return {content: [{type: 'text', text: JSON.stringify(data)}], structuredContent: data};
}

async function invoke(identity, tool, deps, callback) {
    try {
        const result = await callback();
        console.log(JSON.stringify({event: 'mcp_tool', tool, uid: identity.id, agentId: identity.agentId, ok: true}));
        return output(result);
    } catch (error) {
        const message = error?.statusCode ? error.message : 'internal_error';
        console.log(JSON.stringify({event: 'mcp_tool', tool, uid: identity.id, agentId: identity.agentId, ok: false, error: message}));
        if (!error?.statusCode) console.error(error);
        return {content: [{type: 'text', text: message}], isError: true};
    }
}

function buildServer(identity, deps) {
    const server = new McpServer(
        {name: 'muravey', version: '1.0.0'},
        {
            instructions:
                'Муравей: личные задачи, дорожные карты и продуктовые бэклоги. Даты имеют формат YYYY-MM-DD. ' +
                'Если дата не указана, список на сегодня вычисляется по UTC. Изменяй только личные задачи через create_task и update_task; ' +
                'roadmaps и products в этой версии доступны только для чтения.',
        },
    );
    const load = () => deps.run({action: 'state'}, identity);

    server.registerTool(
        'list_tasks',
        {
            title: 'Список личных задач',
            description: 'Возвращает задачи без длинных описаний и комментариев. Поддерживает фильтры и пагинацию.',
            inputSchema: z.object({
                list: listSchema.optional(),
                done: z.boolean().optional(),
                query: z.string().max(100).optional(),
                today: todaySchema,
                ...pageSchema,
            }),
            annotations: {readOnlyHint: true},
        },
        async (args) =>
            invoke(identity, 'list_tasks', deps, async () => {
                const workspace = await load();
                const today = args.today || utcToday();
                const query = args.query?.trim().toLocaleLowerCase();
                let tasks = workspace.tasks.filter((task) => {
                    if (args.list && effectiveList(task, today) !== args.list) return false;
                    if (args.done !== undefined && Boolean(task.done) !== args.done) return false;
                    if (query && !`${task.title}\n${task.description || ''}`.toLocaleLowerCase().includes(query)) return false;
                    return true;
                });
                tasks = [...tasks].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || a.id.localeCompare(b.id));
                const result = page(tasks, args, deps.fail);
                return {
                    tasks: result.items.map((task) => taskSummary(task, today)),
                    total: result.total,
                    nextCursor: result.nextCursor,
                    stateRevision: workspace.stateRevision,
                    today,
                };
            }),
    );

    server.registerTool(
        'get_task',
        {
            title: 'Личная задача',
            description: 'Возвращает полную задачу, включая Markdown-описание и комментарии.',
            inputSchema: z.object({id: idSchema, today: todaySchema}),
            annotations: {readOnlyHint: true},
        },
        async (args) =>
            invoke(identity, 'get_task', deps, async () => {
                const workspace = await load();
                const task = workspace.tasks.find((item) => item.id === args.id);
                if (!task) throw deps.fail(404, 'task_not_found');
                const today = args.today || utcToday();
                return {task: {...task, effectiveList: effectiveList(task, today)}, stateRevision: workspace.stateRevision, today};
            }),
    );

    server.registerTool(
        'list_roadmaps',
        {
            title: 'Список дорожных карт',
            description: 'Возвращает собственные и доступные пользователю дорожные карты без полного списка вех.',
            inputSchema: z.object(pageSchema),
            annotations: {readOnlyHint: true},
        },
        async (args) =>
            invoke(identity, 'list_roadmaps', deps, async () => {
                const workspace = await load();
                const maps = entities(workspace, 'roadmap', 'roadmaps', identity, deps).sort((a, b) =>
                    a.item.title.localeCompare(b.item.title),
                );
                const result = page(maps, args, deps.fail);
                return {
                    roadmaps: result.items.map(({item, ownerId, access}) => ({
                        id: item.id,
                        title: item.title,
                        scale: item.scale,
                        from: item.from,
                        to: item.to,
                        createdAt: item.createdAt,
                        ownerId,
                        access,
                        milestoneCount: item.milestones.length,
                        epicCount: item.epics?.length || 0,
                        deadlineCount: item.deadlines?.length || 0,
                    })),
                    total: result.total,
                    nextCursor: result.nextCursor,
                };
            }),
    );

    server.registerTool(
        'get_roadmap',
        {
            title: 'Дорожная карта',
            description: 'Возвращает карту с вехами, эпиками, дедлайнами и зависимостями. ownerId нужен при совпадающих id.',
            inputSchema: z.object({id: idSchema, ownerId: idSchema.optional()}),
            annotations: {readOnlyHint: true},
        },
        async (args) =>
            invoke(identity, 'get_roadmap', deps, async () => {
                const workspace = await load();
                const {item, ownerId, access} = findEntity(
                    entities(workspace, 'roadmap', 'roadmaps', identity, deps),
                    args.id,
                    args.ownerId,
                    deps.fail,
                );
                return {roadmap: {...item, ownerId, access}};
            }),
    );

    server.registerTool(
        'list_products',
        {
            title: 'Список продуктов',
            description: 'Возвращает собственные и доступные пользователю продукты с размером бэклога.',
            inputSchema: z.object(pageSchema),
            annotations: {readOnlyHint: true},
        },
        async (args) =>
            invoke(identity, 'list_products', deps, async () => {
                const workspace = await load();
                const products = entities(workspace, 'product', 'products', identity, deps).sort((a, b) =>
                    a.item.title.localeCompare(b.item.title),
                );
                const result = page(products, args, deps.fail);
                return {
                    products: result.items.map(({item, ownerId, access}) => ({
                        id: item.id,
                        title: item.title,
                        createdAt: item.createdAt,
                        ownerId,
                        access,
                        taskCount: item.tasks.length,
                    })),
                    total: result.total,
                    nextCursor: result.nextCursor,
                };
            }),
    );

    server.registerTool(
        'get_product',
        {
            title: 'Продуктовый бэклог',
            description: 'Возвращает фичи продукта, оценки команды, суммарный effort и вычисленный RICE.',
            inputSchema: z.object({id: idSchema, ownerId: idSchema.optional()}),
            annotations: {readOnlyHint: true},
        },
        async (args) =>
            invoke(identity, 'get_product', deps, async () => {
                const workspace = await load();
                const {item, ownerId, access} = findEntity(
                    entities(workspace, 'product', 'products', identity, deps),
                    args.id,
                    args.ownerId,
                    deps.fail,
                );
                return {
                    product: {
                        ...item,
                        ownerId,
                        access,
                        tasks: item.tasks.map((task) => ({...task, effort: effort(task), rice: rice(task)})),
                    },
                };
            }),
    );

    if (identity.access === 'write') {
        server.registerTool(
            'create_task',
            {
                title: 'Создать личную задачу',
                description:
                    'Создаёт задачу. Для безопасного повтора запроса можно передать стабильный id. ' +
                    'plannedFor допустим только для списка today; без него используется today или текущая дата UTC.',
                inputSchema: z.object({
                    id: idSchema.optional(),
                    title: z.string().min(1).max(1000),
                    description: z.string().max(100000).default(''),
                    list: listSchema.default('backlog'),
                    plannedFor: optionalDaySchema.optional(),
                    dueDate: optionalDaySchema.default(null),
                    tagIds: z.array(idSchema).max(50).default([]),
                    today: todaySchema,
                }),
                annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false},
            },
            async (args) =>
                invoke(identity, 'create_task', deps, async () => {
                    const {today = utcToday(), ...input} = args;
                    input.id = input.id || crypto.randomUUID();
                    const workspace = await deps.run({action: 'agentCreateTask', input, today}, identity);
                    const task = workspace.tasks.find((item) => item.id === input.id);
                    if (!task) throw deps.fail(500, 'task_create_failed');
                    return {
                        task: {...task, effectiveList: effectiveList(task, today)},
                        stateRevision: workspace.stateRevision,
                    };
                }),
        );

        server.registerTool(
            'update_task',
            {
                title: 'Изменить личную задачу',
                description:
                    'Частично обновляет последнюю версию задачи. Не указанные поля сохраняются. ' +
                    'done управляет doneAt автоматически; перенос из today очищает plannedFor/plannedAt.',
                inputSchema: z
                    .object({
                        id: idSchema,
                        title: z.string().min(1).max(1000).optional(),
                        description: z.string().max(100000).optional(),
                        list: listSchema.optional(),
                        plannedFor: optionalDaySchema.optional(),
                        dueDate: optionalDaySchema.optional(),
                        done: z.boolean().optional(),
                        tagIds: z.array(idSchema).max(50).optional(),
                        today: todaySchema,
                    })
                    .refine((args) => Object.keys(args).some((key) => !['id', 'today'].includes(key)), {
                        message: 'Нужно указать хотя бы одно изменяемое поле',
                    }),
                annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: true},
            },
            async (args) =>
                invoke(identity, 'update_task', deps, async () => {
                    const {id, today = utcToday(), ...patch} = args;
                    const workspace = await deps.run({action: 'agentPatchTask', id, patch, today}, identity);
                    const task = workspace.tasks.find((item) => item.id === id);
                    if (!task) throw deps.fail(404, 'task_not_found');
                    return {
                        task: {...task, effectiveList: effectiveList(task, today)},
                        stateRevision: workspace.stateRevision,
                    };
                }),
        );
    }
    server.server.registerCapabilities({tools: {listChanged: false}});
    return server;
}

function httpReply(statusCode, body, headers = {}) {
    return {
        statusCode,
        headers: {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers},
        body: JSON.stringify(body),
    };
}

async function handle(event, body, deps) {
    const headers = event.headers || {};
    const host = headers.Host || headers.host || 'localhost';
    const origin = headers.Origin || headers.origin;
    if (origin) {
        try {
            if (new URL(origin).host !== host) return httpReply(403, {error: 'forbidden_origin'});
        } catch {
            return httpReply(403, {error: 'forbidden_origin'});
        }
    }
    const authorization = headers.Authorization || headers.authorization || '';
    const identity = await deps.authenticate(authorization.replace(/^Bearer\s+/i, ''));
    if (!identity) {
        return httpReply(401, {error: 'unauthorized'}, {'WWW-Authenticate': 'Bearer realm="muravey"'});
    }
    const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : event.body || '';
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES) return httpReply(413, {error: 'request_too_large'});
    const method = event.httpMethod || 'POST';
    const request = new Request(`http://${host}/mcp`, {
        method,
        headers,
        ...(method === 'GET' || method === 'HEAD' ? {} : {body: raw}),
    });
    const handler = createMcpHandler(() => buildServer(identity, deps), {
        legacy: 'stateless',
        onerror: (error) => console.error('MCP request', error),
    });
    try {
        const response = await handler.fetch(request, {parsedBody: body});
        return {
            statusCode: response.status,
            headers: {...Object.fromEntries(response.headers), 'Cache-Control': 'no-store'},
            body: await response.text(),
            isBase64Encoded: false,
        };
    } finally {
        await handler.close();
    }
}

module.exports = {handle};
