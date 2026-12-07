const crypto = require('node:crypto');

const LISTS = new Set(['backlog', 'today', 'focus']);
const PATCH_FIELDS = new Set(['title', 'description', 'list', 'plannedFor', 'dueDate', 'done', 'tagIds']);
const validId = (value) => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);

function validDay(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function text(value, name, max, fail, allowEmpty = true) {
    if (typeof value !== 'string' || value.length > max || (!allowEmpty && !value.trim())) {
        throw fail(400, `bad_task_${name}`);
    }
    return allowEmpty ? value : value.trim();
}

function tags(value, state, fail) {
    if (!Array.isArray(value) || value.length > 50 || value.some((id) => !validId(id))) throw fail(400, 'bad_task_tags');
    const result = [...new Set(value)];
    const known = new Set(state.tags.map((tag) => tag.id));
    if (result.some((id) => !known.has(id))) throw fail(400, 'task_tag_not_found');
    return result;
}

function optionalDay(value, name, fail) {
    if (value !== null && !validDay(value)) throw fail(400, `bad_task_${name}`);
    return value;
}

function create(input, state, now, today, fail) {
    if (!validDay(today)) throw fail(400, 'bad_task_today');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail(400, 'bad_task');
    const id = input.id === undefined ? crypto.randomUUID() : input.id;
    if (!validId(id)) throw fail(400, 'bad_task_id');
    const list = input.list ?? 'backlog';
    if (!LISTS.has(list)) throw fail(400, 'bad_task_list');
    const plannedFor = input.plannedFor ?? (list === 'today' ? today : null);
    optionalDay(plannedFor, 'planned_for', fail);
    if (list !== 'today' && input.plannedFor != null) throw fail(400, 'bad_task_planned_for');
    const task = {
        id,
        title: text(input.title, 'title', 1000, fail, false),
        description: text(input.description ?? '', 'description', 100000, fail),
        list,
        plannedFor: list === 'today' ? plannedFor : null,
        plannedAt: list === 'today' ? now : null,
        tagIds: tags(input.tagIds ?? [], state, fail),
        comments: [],
        done: false,
        doneAt: null,
        createdAt: now,
        touchedAt: now,
        dueDate: optionalDay(input.dueDate ?? null, 'due_date', fail),
    };
    const existing = state.tasks.find((item) => item.id === id);
    if (existing) {
        if (existing.title !== task.title) throw fail(409, 'task_already_exists');
        return {task: existing, changed: false};
    }
    return {task, changed: true};
}

function patch(id, input, state, now, today, fail) {
    if (!validDay(today)) throw fail(400, 'bad_task_today');
    if (!validId(id) || !input || typeof input !== 'object' || Array.isArray(input)) throw fail(400, 'bad_task_patch');
    const keys = Object.keys(input);
    if (!keys.length || keys.some((key) => !PATCH_FIELDS.has(key))) throw fail(400, 'bad_task_patch');
    const current = state.tasks.find((item) => item.id === id);
    if (!current) throw fail(404, 'task_not_found');

    const next = {...current};
    if (input.title !== undefined) next.title = text(input.title, 'title', 1000, fail, false);
    if (input.description !== undefined) next.description = text(input.description, 'description', 100000, fail);
    if (input.tagIds !== undefined) next.tagIds = tags(input.tagIds, state, fail);
    if (input.dueDate !== undefined) next.dueDate = optionalDay(input.dueDate, 'due_date', fail);

    const nextList = input.list ?? current.list;
    if (!LISTS.has(nextList)) throw fail(400, 'bad_task_list');
    if (input.plannedFor !== undefined) optionalDay(input.plannedFor, 'planned_for', fail);
    if (nextList !== 'today' && input.plannedFor != null) throw fail(400, 'bad_task_planned_for');
    const moving = nextList !== current.list;
    next.list = nextList;
    next.plannedFor =
        nextList === 'today'
            ? input.plannedFor ?? (moving ? today : current.plannedFor || today)
            : null;
    next.plannedAt = nextList === 'today' ? (moving ? now : current.plannedAt || now) : null;
    if (nextList === 'focus' && moving) next.parentId = null;

    if (input.done !== undefined) {
        if (typeof input.done !== 'boolean') throw fail(400, 'bad_task_done');
        next.done = input.done;
        next.doneAt = input.done ? (current.done ? current.doneAt : now) : null;
    }
    if (JSON.stringify(next) === JSON.stringify(current)) return {task: current, changed: false};
    next.touchedAt = now;
    return {task: next, changed: true};
}

module.exports = {create, patch};
