import React from 'react';
import {
    ActionTooltip,
    Alert,
    Button,
    Dialog,
    DropdownMenu,
    Icon,
    Label,
    Loader,
    Menu,
    Popup,
    Select,
    useToaster,
    Tab,
    TabList,
    Text,
    TextArea,
    TextInput,
} from '@gravity-ui/uikit';
import {
    ArrowRight,
    ArrowUturnCcwLeft,
    BarsUnaligned,
    CircleCheck,
    ChevronsCollapseHorizontal,
    ChevronsExpandHorizontal,
    Cube,
    Flag,
    Link,
    LinkSlash,
    Lock,
    Person,
    Persons,
    Grip,
    Comment as CommentIcon,
    Plus,
    Sun,
    Tag as TagIcon,
    Target,
    TextAlignLeft,
    TrashBin,
    Tray,
    Xmark,
} from '@gravity-ui/icons';

import type {Backend} from './store';
import {pickBackend} from './store';
import type {LoginOptions} from './store';
import {burst} from './confetti';
import {TAG_THEMES, dayKey, effectiveList, hungerOf, sortKey, uid} from './types';
import type {
    AppNotification,
    CollaborationState,
    EntityAccess,
    EntityDocument,
    EntityKind,
    ListKind,
    Milestone,
    Product,
    Roadmap,
    Stakeholder,
    StakeholderMap,
    Tag,
    TagTheme,
    Task,
} from './types';
import {emptyCollaboration} from './types';
import {AddListItem} from './AddListItem';
import {DateField} from './DateField';
import {TaskPicker} from './TaskPicker';
import {BackupMenu} from './Backup';
import {AgentTokensDialog} from './AgentTokens';
import {ReleaseNotes} from './ReleaseNotes';
import {BacklogBoard} from './BacklogBoard';
import {DescriptionEditor} from './DescriptionEditor';
import {RoadmapsView, datesText} from './Roadmaps';
import {ProductsView} from './Products';
import {ContactDialog, DueChip, StakeholdersView, findPerson, zoneName} from './Stakeholders';
import {SaveStatus} from './SaveStatus';
import {ShareDialog} from './Sharing';
import {NotificationCenter} from './Notifications';
import {SortableList, useSortableRow} from './SortableList';
import logo from './assets/logo.png';

const SIDEBAR_COLLAPSED_KEY = 'muravey:sidebar-collapsed';

type View = 'tasks' | 'focus' | 'done' | 'roadmap' | 'stakeholders' | 'products';
// вкладки со своими сущностями, а не со списками задач
const isMapView = (v: View): v is 'roadmap' | 'stakeholders' | 'products' =>
    v === 'roadmap' || v === 'stakeholders' || v === 'products';
const isListView = (v: View): v is 'focus' | 'done' => v === 'focus' || v === 'done';

const LIST_NAMES: Record<ListKind, string> = {today: 'Сегодня', focus: 'Фокус', backlog: 'Бэклог'};
const THEME_NAMES: Record<TagTheme, string> = {
    info: 'Синий',
    success: 'Зелёный',
    warning: 'Жёлтый',
    danger: 'Красный',
    utility: 'Фиолетовый',
    normal: 'Серый',
    unknown: 'Графит',
};

const fmtDateTime = new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
});
const fmtDate = new Intl.DateTimeFormat('ru-RU', {day: 'numeric', month: 'long'});
const fmtToday = new Intl.DateTimeFormat('ru-RU', {weekday: 'long', day: 'numeric', month: 'long'});

function useToday() {
    const [today, setToday] = React.useState(dayKey());
    React.useEffect(() => {
        const tick = () => setToday(dayKey());
        const id = window.setInterval(tick, 60_000);
        document.addEventListener('visibilitychange', tick);
        return () => {
            window.clearInterval(id);
            document.removeEventListener('visibilitychange', tick);
        };
    }, []);
    return today;
}

export function App() {
    const [backend, setBackend] = React.useState<Backend | null>(null);
    const [login, setLogin] = React.useState<{opts: LoginOptions; connect: (b: Backend) => void} | null>(null);
    const [tasks, setTasks] = React.useState<Task[] | null>(null);
    const [tags, setTags] = React.useState<Tag[]>([]);
    const [error, setError] = React.useState<string | null>(null);
    const [connectionLost, setConnectionLost] = React.useState(false);
    const [sidebarCollapsed, setSidebarCollapsed] = React.useState(() => {
        try {
            return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === 'true';
        } catch {
            return false;
        }
    });
    React.useEffect(() => {
        try {
            localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(sidebarCollapsed));
        } catch {
            /* состояние меню просто не сохранится между открытиями */
        }
    }, [sidebarCollapsed]);
    // в адресе: #tasks, #roadmap/<id карты>, #stakeholders/<id карты> или #products/<id продукта>
    const [view, setView] = React.useState<View>(() => {
        const h = window.location.hash.slice(1).split('/')[0];
        if (h === 'today' || h === 'backlog') return 'tasks';
        return (['tasks', 'focus', 'done', 'roadmap', 'stakeholders', 'products'] as View[]).includes(h as View)
            ? (h as View)
            : 'tasks';
    });
    React.useEffect(() => {
        const h = window.location.hash.slice(1).split('/')[0];
        if (h === 'today' || h === 'backlog') history.replaceState(null, '', '#tasks');
    }, []);
    const [roadmaps, setRoadmaps] = React.useState<Roadmap[] | null>(null);
    const [peopleMaps, setPeopleMaps] = React.useState<StakeholderMap[] | null>(null);
    const [products, setProducts] = React.useState<Product[] | null>(null);
    const [collaboration, setCollaboration] = React.useState<CollaborationState>(emptyCollaboration);
    const [sharing, setSharing] = React.useState<{kind: EntityKind; id: string; title: string} | null>(null);
    // открытая карта или продукт, смотря какая вкладка
    const [mapId, setMapId] = React.useState<string | null>(() => {
        const [h, id] = window.location.hash.slice(1).split('/');
        return (h === 'roadmap' || h === 'stakeholders' || h === 'products') && id ? id : null;
    });
    const [milestoneId, setMilestoneId] = React.useState<string | null>(null);
    const [personId, setPersonId] = React.useState<string | null>(null);
    // закрыли задачу стейкхолдера — спрашиваем «Как прошло?»
    const [asked, setAsked] = React.useState<Task | null>(null);
    const [openId, setOpenId] = React.useState<string | null>(null);
    // новая задача: черновик живёт только в окне, в хранилище попадает, как только появится название
    const [draft, setDraft] = React.useState<Task | null>(null);
    const draftRef = React.useRef<Task | null>(null);
    const newTitleRef = React.useRef<HTMLTextAreaElement>(null);
    const [tagsOpen, setTagsOpen] = React.useState(false);
    const [agentsOpen, setAgentsOpen] = React.useState(false);
    const [tagFilter, setTagFilter] = React.useState<string[]>(() => {
        try {
            const v = JSON.parse(localStorage.getItem(FILTER_KEY) ?? '[]');
            return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
        } catch {
            return [];
        }
    });
    React.useEffect(() => {
        try {
            localStorage.setItem(FILTER_KEY, JSON.stringify(tagFilter));
        } catch {
            /* без памяти фильтра */
        }
    }, [tagFilter]);
    const [notice, setNotice] = React.useState<string | null>(null);
    const [completing, setCompleting] = React.useState<Set<string>>(new Set());
    // номер последней кормёжки голодной обезьяны: новый номер перезапускает анимацию
    const [feast, setFeast] = React.useState(0);
    const toaster = useToaster();
    // действие уже выполнено; в уведомлении можно его отменить
    const undoable = (title: string, undo: () => void) => {
        const name = 'undo-' + uid();
        toaster.add({
            name,
            title,
            theme: 'normal',
            autoHiding: 7000,
            actions: [{label: 'Отменить', view: 'outlined', removeAfterClick: true, onClick: undo}],
        });
    };
    const today = useToday();

    const tasksRef = React.useRef<Task[]>([]);
    tasksRef.current = tasks ?? [];
    const tagsRef = React.useRef<Tag[]>([]);
    tagsRef.current = tags;
    const peopleRef = React.useRef<StakeholderMap[]>([]);
    peopleRef.current = peopleMaps ?? [];

    React.useEffect(() => {
        let unsub = () => {};
        let alive = true;
        const connect = (b: Backend) => {
            if (!alive) return;
            setLogin(null);
            setBackend(b);
            setConnectionLost(false);
            unsub = b.subscribe(
                setTasks,
                setTags,
                setError,
                setRoadmaps,
                setPeopleMaps,
                setProducts,
                setConnectionLost,
                setCollaboration,
            );
        };
        pickBackend().then((r) => {
            if (!alive) return;
            if ('backend' in r) connect(r.backend);
            else setLogin({opts: r, connect});
        });
        return () => {
            alive = false;
            unsub();
        };
    }, []);

    const run = React.useCallback((p: Promise<void>) => {
        p.catch((e: Error & {code?: string}) => {
            if (e.code === 'connection_lost') setConnectionLost(true);
            else setError(e.message);
        });
    }, []);

    const patch = React.useCallback(
        (id: string, p: Partial<Task>): Promise<void> => {
            const t = tasksRef.current.find((x) => x.id === id);
            if (!t || !backend) return Promise.resolve();
            // перестановка внутри списка и сохранение без изменений — не действие, обезьяну не кормят
            const acted = (Object.keys(p) as (keyof Task)[]).some(
                (k) => k !== 'order' && JSON.stringify(t[k] ?? null) !== JSON.stringify(p[k] ?? null),
            );
            if (!acted) {
                const pr = backend.saveTask({...t, ...p});
                run(pr);
                return pr;
            }
            const now = new Date().toISOString();
            const pr = backend.saveTask({...t, ...p, touchedAt: now});
            run(pr);
            // фокусную задачу кормят только её подзадачи
            if (t.list !== 'focus' && hungerOf(t, tasksRef.current) !== null) setFeast((n) => n + 1);
            return pr;
        },
        [backend, run],
    );

    const openDraft = (list: Exclude<ListKind, 'done'> = 'backlog') => {
        const t: Task = {
            id: uid(),
            title: '',
            description: '',
            list,
            plannedFor: list === 'today' ? today : null,
            plannedAt: list === 'today' ? new Date().toISOString() : null,
            tagIds: [],
            comments: [],
            done: false,
            doneAt: null,
            createdAt: new Date().toISOString(),
        };
        draftRef.current = t;
        setOpenId(null);
        setDraft(t);
    };
    // правка черновика: пока нет названия, ничего не пишем (null — «ещё не сохраняем»);
    // одна и та же запись с тем же id, поэтому дублей не будет
    const patchDraft = (p: Partial<Task>): Promise<void> | null => {
        const cur = draftRef.current;
        if (!cur) return null;
        const d = {...cur, ...p};
        draftRef.current = d;
        setDraft((x) => (x && x.id === d.id ? d : x));
        if (!d.title.trim() || !backend) return null;
        const pr = backend.saveTask(d);
        run(pr);
        return pr;
    };
    const closeCard = () => {
        setOpenId(null);
        setDraft(null);
    };

    // при переносе в другой список ручной порядок сбрасывается: в «Сегодня» и «Фокус» задача встаёт вниз, в бэклоге — по дате
    const planToday = (id: string) =>
        patch(id, {list: 'today', plannedFor: today, plannedAt: new Date().toISOString(), order: null});
    // задача с датой на сегодня стоит в «Сегодня» сама; убрать её в бэклог — значит снять дату
    const toBacklog = (id: string) =>
        patch(id, {
            list: 'backlog',
            plannedFor: null,
            plannedAt: null,
            order: null,
            ...(tasksRef.current.find((x) => x.id === id)?.dueDate === today ? {dueDate: null} : {}),
        });
    // фокусная задача всегда главная — сама подзадачей быть не может
    const toFocus = (id: string) =>
        patch(id, {list: 'focus', plannedFor: null, plannedAt: null, order: null, parentId: null});

    // задача id встала на своё место в упорядоченном списке moved: новый ключ — середина между соседями
    const placeIn = (list: ListKind, moved: Task[], id: string, extra: Partial<Task> = {}) => {
        if (!backend) return;
        const to = moved.findIndex((x) => x.id === id);
        const prev = moved[to - 1] ? sortKey(moved[to - 1], list) : null;
        const next = moved[to + 1] ? sortKey(moved[to + 1], list) : null;
        const key =
            prev != null && next != null ? (prev + next) / 2 : prev != null ? prev + 1024 : (next ?? 0) - 1024;
        if ((prev != null && key <= prev) || (next != null && key >= next)) {
            // ключи слиплись — перенумеровываем весь список
            moved.forEach((x, i) =>
                patch(x.id, {...(x.id === id ? extra : x.list !== list ? listFields(list) : {}), order: i * 1024}),
            );
        } else {
            patch(id, {...extra, order: key});
        }
    };
    const listFields = (list: ListKind): Partial<Task> =>
        list === 'today'
            ? {list: 'today', plannedFor: today, plannedAt: new Date().toISOString()}
            : {list, plannedFor: null, plannedAt: null};

    // перетащили внутри обычного списка
    const reorder = (list: ListKind, items: Task[], from: number, to: number) => {
        if (from === to) return;
        const moved = [...items];
        const [t] = moved.splice(from, 1);
        moved.splice(to, 0, t);
        placeIn(list, moved, t.id, t.list !== list ? listFields(list) : {});
    };

    // доска «бэклог / сегодня»: задача оказалась в колонке col на позиции index
    const placeOnBoard = (id: string, col: 'backlog' | 'today', ids: string[]) => {
        const byId = new Map(tasksRef.current.map((t) => [t.id, t]));
        const moved = ids.map((x) => byId.get(x)).filter(Boolean) as Task[];
        const t = byId.get(id);
        if (!t) return;
        const dueToday = t.list !== 'focus' && t.dueDate === today;
        if (col === 'backlog' && dueToday) return placeIn(col, moved, id, {...listFields('backlog'), dueDate: null});
        const sameList = col === 'today' ? t.list === 'today' && t.plannedFor === today : t.list === 'backlog';
        placeIn(col, moved, id, sameList ? {} : listFields(col));
    };

    const complete = (id: string, from?: HTMLElement | null) => {
        if (from) {
            const r = from.getBoundingClientRect();
            burst(r.left + r.width / 2, r.top + r.height / 2);
        } else {
            burst(window.innerWidth / 2, window.innerHeight / 3);
        }
        setCompleting((s) => new Set(s).add(id));
        const t = tasksRef.current.find((x) => x.id === id);
        window.setTimeout(() => {
            patch(id, {done: true, doneAt: new Date().toISOString()});
            if (t) undoable(`Задача «${t.title}» закрыта`, () => patch(id, {done: false, doneAt: null}));
            if (t) askHow(t);
            window.setTimeout(
                () =>
                    setCompleting((s) => {
                        const n = new Set(s);
                        n.delete(id);
                        return n;
                    }),
                400,
            );
        }, 950);
    };

    const reopen = (id: string) => patch(id, {done: false, doneAt: null});
    // галочка в списках внутри карточек (подзадачи, задачи вехи и стейкхолдера)
    const toggleDone = (c: Task) => {
        if (c.done) return patch(c.id, {done: false, doneAt: null});
        const pr = patch(c.id, {done: true, doneAt: new Date().toISOString()});
        askHow(c);
        return pr;
    };
    const askHow = (t: Task) => {
        if (findPerson(peopleRef.current, t.stakeholderId)) setAsked(t);
    };

    // удаление без подтверждения: сразу убираем, а в уведомлении можно вернуть
    const removeTask = (id: string) => {
        if (!backend) return;
        const t = tasksRef.current.find((x) => x.id === id);
        const blocked = tasksRef.current.filter((x) => x.blockedBy?.includes(id)).map((x) => x.id);
        for (const x of tasksRef.current) {
            if (x.blockedBy?.includes(id)) {
                run(backend.saveTask({...x, blockedBy: x.blockedBy.filter((blockerId) => blockerId !== id)}));
            }
        }
        if (openId === id) setOpenId(null);
        run(backend.removeTask(id));
        if (t) {
            undoable(`Задача «${t.title}» удалена`, () => {
                run(backend.saveTask(t));
                for (const x of tasksRef.current) {
                    if (blocked.includes(x.id) && !x.blockedBy?.includes(id)) {
                        run(backend.saveTask({...x, blockedBy: [...(x.blockedBy ?? []), id]}));
                    }
                }
            });
        }
    };

    const removeTag = (tagId: string) => {
        if (!backend) return;
        const tag = tagsRef.current.find((x) => x.id === tagId);
        const used = tasksRef.current.filter((t) => t.tagIds.includes(tagId)).map((t) => t.id);
        for (const t of tasksRef.current) {
            if (t.tagIds.includes(tagId)) {
                run(backend.saveTask({...t, tagIds: t.tagIds.filter((x) => x !== tagId)}));
            }
        }
        run(backend.removeTag(tagId));
        if (tag) {
            undoable(`Тег «${tag.name}» удалён`, () => {
                run(backend.saveTag(tag));
                // возвращаем тег задачам, не трогая остальные их правки
                for (const t of tasksRef.current) {
                    if (used.includes(t.id) && !t.tagIds.includes(tagId)) {
                        run(backend.saveTask({...t, tagIds: [...t.tagIds, tagId]}));
                    }
                }
            });
        }
    };

    const switchView = (v: string, map: string | null = null) => {
        setView(v as View);
        setMapId(map);
        setMilestoneId(null);
        setPersonId(null);
        try {
            history.replaceState(null, '', '#' + v + (map ? '/' + map : ''));
        } catch {
            /* без адресной строки */
        }
    };

    const documentFor = React.useCallback(
        (kind: EntityKind, id: string | null): EntityDocument | undefined =>
            id ? Object.values(collaboration.documents).find((item) => item.kind === kind && item.id === id) : undefined,
        [collaboration.documents],
    );
    const accessOf = React.useCallback(
        (kind: EntityKind, id: string | null): EntityAccess => documentFor(kind, id)?.access ?? 'owner',
        [documentFor],
    );
    const canEdit = React.useCallback(
        (kind: EntityKind, id: string | null) => accessOf(kind, id) !== 'view',
        [accessOf],
    );
    const requireEdit = React.useCallback(
        (kind: EntityKind, id: string | null) => {
            if (canEdit(kind, id)) return true;
            setError('У вас доступ только на просмотр.');
            return false;
        },
        [canEdit],
    );
    const openNotification = (item: AppNotification) => {
        if (item.kind === 'product') switchView('products', item.entityId);
        else if (item.kind === 'roadmap') switchView('roadmap', item.entityId);
        else switchView('stakeholders', item.entityId);
    };

    const removeRoadmap = (r: Roadmap) => {
        if (!backend || accessOf('roadmap', r.id) !== 'owner') return;
        run(backend.removeRoadmap(r.id));
        undoable(`Дорожная карта «${r.title}» удалена`, () => run(backend.saveRoadmap(r)));
    };
    const saveRoadmap = (r: Roadmap) => {
        if (!backend || !requireEdit('roadmap', r.id)) return null;
        const pr = backend.saveRoadmap(r);
        run(pr);
        return pr;
    };
    const removePeopleMap = (m: StakeholderMap) => {
        if (!backend || accessOf('stakeholderMap', m.id) !== 'owner') return;
        run(backend.removeStakeholderMap(m.id));
        undoable(`Карта «${m.title}» удалена`, () => run(backend.saveStakeholderMap(m)));
    };
    const savePeopleMap = (m: StakeholderMap) => {
        if (!backend || !requireEdit('stakeholderMap', m.id)) return null;
        const pr = backend.saveStakeholderMap(m);
        run(pr);
        return pr;
    };
    const saveProduct = (product: Product) => {
        if (!backend || !requireEdit('product', product.id)) return null;
        const pr = backend.saveProduct(product);
        run(pr);
        return pr;
    };
    const removeProduct = (product: Product) => {
        if (!backend || accessOf('product', product.id) !== 'owner') return;
        run(backend.removeProduct(product.id));
        undoable(`Продукт «${product.title}» удалён`, () => run(backend.saveProduct(product)));
    };
    // покормили стейкхолдера: задача на следующий контакт ждёт в бэклоге до своего дня
    const feedPerson = (s: Stakeholder, title: string, date: string) => {
        if (!backend) return;
        run(
            backend.saveTask({
                id: uid(),
                title,
                description: '',
                list: 'backlog',
                plannedFor: null,
                plannedAt: null,
                tagIds: [],
                comments: [],
                done: false,
                doneAt: null,
                createdAt: new Date().toISOString(),
                stakeholderId: s.id,
                dueDate: date,
            }),
        );
        setFeast((n) => n + 1);
    };
    // все стейкхолдеры для поля «Стейкхолдер» в карточке задачи
    const people = (peopleMaps ?? []).flatMap((map) => map.stakeholders.map((s) => ({map, s})));
    const openPerson = (mapId: string, id: string) => {
        closeCard();
        switchView('stakeholders', mapId);
        setPersonId(id);
    };
    const askedPerson = asked ? findPerson(peopleMaps ?? [], asked.stakeholderId) : undefined;
    // все вехи для поля «Веха» в карточке задачи
    const milestones = (roadmaps ?? []).flatMap((map) => map.milestones.map((m) => ({map, m})));
    const milestoneOf = (t: Task) => (t.milestoneId ? milestones.find((x) => x.m.id === t.milestoneId) : undefined);

    const all = tasks ?? [];
    // фильтр по тегам: задача видна, если у неё есть хотя бы один из выбранных тегов
    const tagIdsAll = new Set(tags.map((t) => t.id));
    const activeFilter = tagFilter.filter((id) => tagIdsAll.has(id));
    const filtering = activeFilter.length > 0;
    // удалённые теги выкидываем из сохранённого фильтра (когда теги уже загрузились)
    React.useEffect(() => {
        if (tags.length && activeFilter.length !== tagFilter.length) setTagFilter(activeFilter);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tags]);
    const matches = (t: Task) => !filtering || t.tagIds.some((id) => activeFilter.includes(id));
    const open = all.filter((t) => !t.done && matches(t));
    const byList = (l: ListKind) => open.filter((t) => effectiveList(t, today) === l);
    const completedToday = all.filter((t) => t.done && t.doneAt && dayKey(new Date(t.doneAt)) === today);
    const lists = {
        today: [
            ...byList('today').sort((a, b) => sortKey(a, 'today') - sortKey(b, 'today')),
            ...completedToday
                .filter((t) => matches(t) && effectiveList(t, today) !== 'focus')
                .sort((a, b) => (a.doneAt ?? '').localeCompare(b.doneAt ?? '')),
        ],
        focus: byList('focus').sort((a, b) => sortKey(a, 'focus') - sortKey(b, 'focus')),
        backlog: byList('backlog').sort((a, b) => sortKey(a, 'backlog') - sortKey(b, 'backlog')),
        done: all.filter((t) => t.done && matches(t)).sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? '')),
    };
    const shown = isListView(view) ? lists[view] : [];
    const tagMap = new Map(tags.map((t) => [t.id, t]));
    const sortedTags = [...tags].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    const cardId = openId ?? draft?.id ?? null;
    const cardStored = all.find((t) => t.id === cardId) ?? null;
    const cardTask = cardStored ?? (draft && draft.id === cardId ? draft : null);

    // связи «фокусная задача → подзадачи»: главная всегда одна и всегда фокусная
    const byId = new Map(all.map((t) => [t.id, t]));
    const focusTasks = all.filter((t) => t.list === 'focus' && !t.done);
    const parentOf = (t: Task) => {
        const p = t.parentId ? byId.get(t.parentId) : undefined;
        return p && p.list === 'focus' && t.list !== 'focus' ? p : undefined;
    };
    const childrenOf = (id: string) => all.filter((t) => t.parentId === id && t.list !== 'focus');
    const blockersOf = (t: Task) =>
        (t.blockedBy ?? []).map((id) => byId.get(id)).filter((x): x is Task => Boolean(x));
    const blocksOf = (t: Task) => all.filter((x) => x.blockedBy?.includes(t.id));
    const blockerCandidatesFor = (t: Task) => {
        const downstream = new Set<string>();
        const walk = (id: string) => {
            for (const x of all) {
                if (x.blockedBy?.includes(id) && !downstream.has(x.id)) {
                    downstream.add(x.id);
                    walk(x.id);
                }
            }
        };
        walk(t.id);
        return all.filter(
            (x) => !x.done && x.id !== t.id && !t.blockedBy?.includes(x.id) && !downstream.has(x.id),
        );
    };
    const progressOf = (t: Task) => {
        if (t.list !== 'focus') return undefined;
        const kids = childrenOf(t.id);
        return kids.length ? {done: kids.filter((k) => k.done).length, total: kids.length} : undefined;
    };
    const addChild = (parentId: string, title: string) => {
        if (!backend) return;
        run(
            backend.saveTask({
                id: uid(),
                title,
                description: '',
                list: 'backlog',
                plannedFor: null,
                plannedAt: null,
                tagIds: [],
                comments: [],
                done: false,
                doneAt: null,
                createdAt: new Date().toISOString(),
                parentId,
            }),
        );
    };
    const visibleDoneToday = lists.today.filter((t) => t.done).length;
    const dayTotal = lists.today.length;

    const createTag = (name: string): Tag => {
        const tag: Tag = {
            id: uid(),
            name,
            theme: TAG_THEMES[tags.length % TAG_THEMES.length],
            createdAt: new Date().toISOString(),
        };
        if (backend) run(backend.saveTag(tag));
        return tag;
    };

    const row = (t: Task, sortable = true) => (
        <TaskRow
            sortable={sortable}
            key={t.id}
            task={t}
            list={effectiveList(t, today)}
            tagMap={tagMap}
            completing={completing.has(t.id)}
            onOpen={() => setOpenId(t.id)}
            onComplete={(el) => complete(t.id, el)}
            onReopen={() => reopen(t.id)}
            onPlan={() => planToday(t.id)}
            onBacklog={() => toBacklog(t.id)}
            onFocus={() => toFocus(t.id)}
            onDelete={() => removeTask(t.id)}
            parent={parentOf(t)}
            progress={progressOf(t)}
            onOpenParent={(id) => setOpenId(id)}
            blockers={blockersOf(t).filter((x) => !x.done)}
            blocks={blocksOf(t).filter((x) => !x.done)}
            onOpenDependency={(id) => setOpenId(id)}
            hungry={hungerOf(t, all)}
            today={today}
            person={findPerson(peopleMaps ?? [], t.stakeholderId)}
            onOpenPerson={openPerson}
        />
    );

    const tabs = [
        {
            id: 'tasks',
            title: 'Задачи',
            short: 'Задачи',
            icon: Tray,
            counter: lists.today.length + lists.backlog.length,
        },
        {id: 'focus', title: 'Фокус', short: 'Фокус', icon: Target, counter: lists.focus.length},
        {id: 'products', title: 'Продукты', short: 'Продукты', icon: Cube, counter: products?.length},
        {id: 'done', title: 'Выполненные', short: 'Готово', icon: CircleCheck, counter: undefined},
        {id: 'roadmap', title: 'Roadmap', short: 'Roadmap', icon: BarsUnaligned, counter: undefined},
        {id: 'stakeholders', title: 'Стейкхолдеры', short: 'Люди', icon: Persons, counter: undefined},
    ];
    const viewTitle = tabs.find((t) => t.id === view)?.title;
    React.useEffect(() => {
        document.title = viewTitle ? `${viewTitle} – Муравей` : 'Задачи – Муравей';
    }, [viewTitle]);

    if (login) return <LoginScreen opts={login.opts} onReady={login.connect} />;

    return (
        <div
            className={`mv-app mv-app_shell${view === 'roadmap' && mapId ? ' mv-app_shell_roadmap' : ''}${
                sidebarCollapsed ? ' mv-app_shell_collapsed' : ''
            }`}
        >
            {feast > 0 && <MonkeyFeast key={feast} onEnd={() => setFeast(0)} />}
            <aside className={`mv-sidebar${sidebarCollapsed ? ' mv-sidebar_collapsed' : ''}`}>
                <div className="mv-sidebar__head">
                    <div className="mv-brand">
                        <img src={logo} alt="" className="mv-mark" />
                        <Text variant="header-1" as="h1" className="mv-title">
                            Муравей
                        </Text>
                    </div>
                    <button
                        type="button"
                        className="mv-sidebar__toggle"
                        onClick={() => setSidebarCollapsed((current) => !current)}
                        aria-label={sidebarCollapsed ? 'Развернуть меню' : 'Свернуть меню'}
                        aria-expanded={!sidebarCollapsed}
                        aria-controls="mv-sidebar-nav"
                        title={sidebarCollapsed ? 'Развернуть меню' : 'Свернуть меню'}
                    >
                        <Icon data={sidebarCollapsed ? ChevronsExpandHorizontal : ChevronsCollapseHorizontal} size={18} />
                    </button>
                </div>
                <nav id="mv-sidebar-nav" className="mv-sidebar__nav" aria-label="Разделы">
                    {tabs.map((t) => (
                        <button
                            key={t.id}
                            type="button"
                            className={`mv-sidebar__item${view === t.id ? ' mv-sidebar__item_active' : ''}`}
                            aria-current={view === t.id ? 'page' : undefined}
                            aria-label={sidebarCollapsed ? t.title : undefined}
                            title={sidebarCollapsed ? t.title : undefined}
                            onClick={() => switchView(t.id)}
                        >
                            <Icon data={t.icon} size={18} />
                            <span className="mv-sidebar__label">{t.title}</span>
                            {t.counter !== undefined && <span className="mv-sidebar__counter">{t.counter}</span>}
                        </button>
                    ))}
                </nav>
            </aside>

            <div className={`mv-workspace${view === 'roadmap' && mapId ? ' mv-workspace_roadmap' : ''}`}>
            <header className="mv-header">
                <div className="mv-brand mv-header__brand">
                    <img src={logo} alt="" className="mv-mark" />
                    <div>
                        <Text variant="header-1" as="h1" className="mv-title">
                            Муравей
                        </Text>
                        <Text variant="body-1" color="secondary" className="mv-date">
                            {fmtToday.format(new Date())}
                        </Text>
                    </div>
                </div>
                <Text variant="body-1" color="secondary" className="mv-date mv-header__context">
                    {fmtToday.format(new Date())}
                </Text>
                <div className="mv-header__actions">
                    {backend?.setEntityAccess && (
                        <NotificationCenter collaboration={collaboration} backend={backend} onOpen={openNotification} />
                    )}
                    <Button view="outlined" size="m" onClick={() => setTagsOpen(true)} className="mv-tags-btn" title="Теги">
                        <Icon data={TagIcon} size={16} />
                        <span className="mv-hide-phone">Теги</span>
                    </Button>
                    <BackupMenu
                        backend={backend}
                        tasks={all}
                        tags={tags}
                        roadmaps={roadmaps ?? []}
                        stakeholders={peopleMaps ?? []}
                        products={products ?? []}
                        onOpenAgents={backend?.listAgents ? () => setAgentsOpen(true) : undefined}
                        onResult={(r) => {
                            if (r.ok) setNotice(r.message);
                            else if (r.code === 'connection_lost') setConnectionLost(true);
                            else setError(r.message);
                        }}
                    />
                </div>
            </header>

            {tags.length > 0 && !isMapView(view) && (
                <TagFilter tags={sortedTags} value={activeFilter} onChange={setTagFilter} />
            )}

            {connectionLost && (
                <div className="mv-alert mv-connection" role="status" aria-live="polite">
                    <Loader size="s" />
                    <Text color="secondary">Соединение потеряно</Text>
                </div>
            )}
            {error && (
                <Alert theme="danger" message={error} onClose={() => setError(null)} className="mv-alert" />
            )}
            {notice && (
                <Alert theme="success" message={notice} onClose={() => setNotice(null)} className="mv-alert" />
            )}

            <main className="mv-main">
                {view === 'tasks' && tasks !== null && (
                    <section className="mv-day" aria-labelledby="mv-day-title">
                        <div className="mv-day__heading">
                            <span className="mv-day__eyebrow">ШАГ ЗА ШАГОМ</span>
                            <h2 id="mv-day-title">Задачи</h2>
                            <p title="Невыполненные задачи завтра вернутся в бэклог.">
                                {filtering ? 'Задачи с выбранными тегами' : 'План на сегодня и бэклог — в одном месте.'}
                            </p>
                        </div>
                        {dayTotal > 0 && (
                            <div className="mv-day__progress">
                                <span><strong>{visibleDoneToday}</strong> из {dayTotal} выполнено</span>
                                <ProgressBar done={visibleDoneToday} total={dayTotal} wide />
                            </div>
                        )}
                    </section>
                )}
                {view === 'focus' && (
                    <Text variant="body-1" color="secondary" className="mv-hint">
                        Фокусные задачи висят здесь постоянно, пока вы их не закроете.
                    </Text>
                )}

                {view === 'products' ? (
                    <ProductsView
                        products={products}
                        productId={mapId}
                        onOpenProduct={(id) => switchView('products', id)}
                        disabled={!backend}
                        access={accessOf('product', mapId)}
                        document={documentFor('product', mapId)}
                        documents={collaboration.documents}
                        onOpenShare={
                            mapId
                                ? () =>
                                      setSharing({
                                          kind: 'product',
                                          id: mapId,
                                          title: products?.find((item) => item.id === mapId)?.title ?? 'Продукт',
                                      })
                                : undefined
                        }
                        onSave={saveProduct}
                        onRemove={removeProduct}
                        undoable={undoable}
                    />
                ) : view === 'roadmap' ? (
                    <RoadmapsView
                        roadmaps={roadmaps}
                        tasks={all}
                        tags={sortedTags}
                        mapId={mapId}
                        onOpenMap={(id) => switchView('roadmap', id)}
                        milestoneId={milestoneId}
                        onOpenMilestone={setMilestoneId}
                        canShare={Boolean(backend?.shareRoadmap)}
                        disabled={!backend}
                        access={accessOf('roadmap', mapId)}
                        document={documentFor('roadmap', mapId)}
                        onOpenShare={
                            mapId
                                ? () =>
                                      setSharing({
                                          kind: 'roadmap',
                                          id: mapId,
                                          title: roadmaps?.find((item) => item.id === mapId)?.title ?? 'Дорожная карта',
                                      })
                                : undefined
                        }
                        onSave={saveRoadmap}
                        onRemove={removeRoadmap}
                        onShare={(id) => backend?.shareRoadmap && run(backend.shareRoadmap(id))}
                        onUnshare={(id) => backend?.unshareRoadmap && run(backend.unshareRoadmap(id))}
                        onOpenTask={(id) => {
                            setMilestoneId(null);
                            setDraft(null);
                            setOpenId(id);
                        }}
                        onLinkTask={(id, m) => patch(id, {milestoneId: m})}
                        onToggleTask={toggleDone}
                        undoable={undoable}
                    />
                ) : view === 'stakeholders' ? (
                    <StakeholdersView
                        maps={peopleMaps}
                        tasks={all}
                        tags={sortedTags}
                        today={today}
                        mapId={mapId}
                        onOpenMap={(id) => switchView('stakeholders', id)}
                        personId={personId}
                        onOpenPerson={setPersonId}
                        disabled={!backend}
                        access={accessOf('stakeholderMap', mapId)}
                        document={documentFor('stakeholderMap', mapId)}
                        onOpenShare={
                            mapId
                                ? () =>
                                      setSharing({
                                          kind: 'stakeholderMap',
                                          id: mapId,
                                          title: peopleMaps?.find((item) => item.id === mapId)?.title ?? 'Карта стейкхолдеров',
                                      })
                                : undefined
                        }
                        onSave={savePeopleMap}
                        onRemove={removePeopleMap}
                        onOpenTask={(id) => {
                            setPersonId(null);
                            setDraft(null);
                            setOpenId(id);
                        }}
                        onLinkTask={(id, sid) => patch(id, {stakeholderId: sid})}
                        onToggleTask={toggleDone}
                        onFeed={feedPerson}
                        undoable={undoable}
                    />
                ) : view === 'tasks' && tasks !== null ? (
                    <BacklogBoard
                        backlog={lists.backlog}
                        today={lists.today}
                        renderRow={(t) => row(t)}
                        onPlace={placeOnBoard}
                        onAdd={openDraft}
                        disabled={!backend}
                        emptyBacklog={filtering ? 'Нет задач с выбранными тегами.' : 'Бэклог пуст.'}
                    />
                ) : tasks === null ? (
                    <div className="mv-loading">
                        <Loader size="m" />
                        <Text color="secondary">Загружаю задачи…</Text>
                    </div>
                ) : !isListView(view) ? null : shown.length === 0 ? (
                    filtering ? (
                        <div className="mv-empty">
                            <Text color="secondary">Нет задач с выбранными тегами.</Text>
                        </div>
                    ) : (
                        <EmptyState view={view} />
                    )
                ) : (
                    <SortableList
                        ids={shown.map((t) => t.id)}
                        disabled={view === 'done'}
                        onMove={(from, to) => view !== 'done' && reorder(view, shown, from, to)}
                    >
                        {shown.map((t) => row(t, view !== 'done'))}
                    </SortableList>
                )}
                {view === 'focus' && tasks !== null && (
                    <AddListItem onClick={() => openDraft('focus')} disabled={!backend}>
                        Добавить фокусную задачу
                    </AddListItem>
                )}
            </main>

            {/* на рабочем экране цитата сменяется реже и не зачитывается экранным диктором */}
            <Quotes every={20000} className="mv-quote_main" announce={false} />

            {backend?.kind === 'local' && (
                <Text variant="caption-2" color="secondary" className="mv-footnote">
                    Данные сохраняются в этом браузере.
                </Text>
            )}
            </div>

            <nav className="mv-tabbar" aria-label="Разделы">
                {tabs.map((t) => (
                    <button
                        key={t.id}
                        type="button"
                        className={`mv-tabbar__item${view === t.id ? ' mv-tabbar__item_active' : ''}`}
                        aria-current={view === t.id ? 'page' : undefined}
                        onClick={() => {
                            if (view === t.id && !mapId) window.scrollTo({top: 0, behavior: 'smooth'});
                            else {
                                switchView(t.id);
                                window.scrollTo(0, 0);
                            }
                        }}
                    >
                        <span className="mv-tabbar__icon">
                            <Icon data={t.icon} size={22} />
                            {Boolean(t.counter) && <span className="mv-tabbar__badge">{t.counter}</span>}
                        </span>
                        <span className="mv-tabbar__label">{t.short}</span>
                    </button>
                ))}
            </nav>

            <Dialog
                open={Boolean(cardTask)}
                onClose={closeCard}
                initialFocus={cardStored ? undefined : newTitleRef}
                hasCloseButton={false}
                maxWidth="m"
                fullWidth
                contentOverflow="auto"
                aria-label="Задача"
                modalClassName="mv-task-modal"
            >
                {cardTask && (
                    <TaskDetails
                        key={cardTask.id}
                        task={cardTask}
                        isNew={!cardStored}
                        titleRef={newTitleRef}
                        list={effectiveList(cardTask, today)}
                        tags={sortedTags}
                        tagMap={tagMap}
                        onPatch={(p) => (cardStored ? patch(cardTask.id, p) : patchDraft(p))}
                        onClose={closeCard}
                        onComplete={() => {
                            const id = cardTask.id;
                            closeCard();
                            window.setTimeout(() => {
                                const el = document.querySelector<HTMLElement>(`[data-check="${id}"]`);
                                complete(id, el);
                            }, 250);
                        }}
                        onReopen={() => reopen(cardTask.id)}
                        onPlan={() => planToday(cardTask.id)}
                        onBacklog={() => toBacklog(cardTask.id)}
                        onFocus={() => toFocus(cardTask.id)}
                        onDelete={() => {
                            removeTask(cardTask.id);
                            closeCard();
                        }}
                        onCreateTag={createTag}
                        blockers={blockersOf(cardTask)}
                        blocks={blocksOf(cardTask)}
                        blockerCandidates={blockerCandidatesFor(cardTask)}
                        focusTasks={focusTasks}
                        parent={parentOf(cardTask)}
                        subtasks={childrenOf(cardTask.id)}
                        linkable={all.filter(
                            (t) => !t.done && t.list !== 'focus' && t.id !== cardTask.id && !parentOf(t),
                        )}
                        onOpenTask={(id) => {
                            setDraft(null);
                            setOpenId(id);
                        }}
                        onLinkChild={(id, parentId) => patch(id, {parentId})}
                        onToggleChild={toggleDone}
                        onAddChild={(title) => addChild(cardTask.id, title)}
                        milestones={milestones}
                        milestone={milestoneOf(cardTask)}
                        onOpenMilestone={(mapId, id) => {
                            closeCard();
                            switchView('roadmap', mapId);
                            setMilestoneId(id);
                        }}
                        today={today}
                        people={people}
                        person={findPerson(peopleMaps ?? [], cardTask.stakeholderId)}
                        onOpenPerson={openPerson}
                        parentProgress={(() => {
                            const p = parentOf(cardTask);
                            return p ? progressOf(p) : undefined;
                        })()}
                    />
                )}
            </Dialog>

            <TagsDialog
                open={tagsOpen}
                onClose={() => setTagsOpen(false)}
                tags={sortedTags}
                usage={(id) => all.filter((t) => t.tagIds.includes(id)).length}
                onSave={(t) => backend && run(backend.saveTag(t))}
                onRemove={removeTag}
            />

            <AgentTokensDialog backend={backend} open={agentsOpen} onClose={() => setAgentsOpen(false)} />

            <ShareDialog
                open={Boolean(sharing)}
                onClose={() => setSharing(null)}
                kind={sharing?.kind ?? 'product'}
                id={sharing?.id ?? ''}
                title={sharing?.title ?? ''}
                document={sharing ? documentFor(sharing.kind, sharing.id) : undefined}
                backend={backend}
            />

            <ReleaseNotes ready={Boolean(backend) && tasks !== null} />

            <ContactDialog
                person={askedPerson?.s ?? null}
                today={today}
                after={asked ?? undefined}
                hasOtherTasks={Boolean(
                    asked && all.some((t) => t.stakeholderId === asked.stakeholderId && !t.done && t.id !== asked.id),
                )}
                onClose={() => setAsked(null)}
                onDone={(r) => {
                    const found = asked && findPerson(peopleRef.current, asked.stakeholderId);
                    if (found && r.entry) {
                        const entry = r.entry;
                        savePeopleMap({
                            ...found.map,
                            stakeholders: found.map.stakeholders.map((x) =>
                                x.id === found.s.id ? {...x, history: [...x.history, entry]} : x,
                            ),
                        });
                    }
                    if (found && r.next) feedPerson(found.s, r.next.title, r.next.date);
                    setAsked(null);
                }}
            />

        </div>
    );
}

/* ---------------- части интерфейса ---------------- */

// мотивация на экране входа: в основном про то, как работают муравьи
const QUOTES = [
    'Муравей поднимает груз в 10–50 раз тяжелее себя. Ваша задача на сегодня точно легче.',
    'У муравьёв нет начальника: королева не раздаёт поручений. Каждый сам берёт то, что важнее сейчас.',
    'Пустынные муравьи считают шаги, чтобы найти дорогу домой. Считай и ты: каждая закрытая задача — шаг.',
    'Муравейник строится по одной хвоинке. День — по одной задаче.',
    'Муравьи живут на Земле больше 100 миллионов лет. Секрет — понемногу, но каждый день.',
    'Муравьи-листорезы за ночь могут обрить целое дерево. Маленькие куски складываются в большое дело.',
    'В колонии отдыхает чуть ли не половина муравьёв — это резерв на важный момент. Отдых тоже часть продуктивности.',
    'Муравьи-ткачи сшивают листья живой цепочкой. Сложное проще делать по частям.',
    'Огненные муравьи сцепляются в плот и переживают наводнение. Вместе выплывать проще.',
    'Тропа муравьёв появляется там, где прошёл первый. Начни — и дорога найдётся.',
    'Муравьи договариваются запахом, а не совещаниями. Меньше созвонов — больше дела.',
    'Муравей-разведчик не знает всего пути, он просто делает следующий шаг.',
    'Катаглифис выходит за едой в самый зной, когда хищники прячутся. Делай важное, пока никто не отвлекает.',
    'Муравьиная колония может пережить десятки лет, хотя каждый рабочий живёт месяцы. Системы сильнее усилий.',
    'Если муравьиная тропа перегружена, часть муравьёв просто ждёт у входа. Не бери больше, чем унесёшь сегодня.',
    'Муравьи убирают за собой: мусор — в отдельную камеру. Закрытые задачи тоже стоит убирать с глаз.',
];

function Quotes({every = 8000, className = '', announce = true}: {every?: number; className?: string; announce?: boolean}) {
    const [i, setI] = React.useState(() => Math.floor(Math.random() * QUOTES.length));
    const [shown, setShown] = React.useState(true);
    React.useEffect(() => {
        const id = window.setInterval(() => {
            setShown(false);
            window.setTimeout(() => {
                setI((x) => (x + 1) % QUOTES.length);
                setShown(true);
            }, 400);
        }, every);
        return () => window.clearInterval(id);
    }, [every]);
    return (
        <p className={`mv-quote${shown ? ' mv-quote_on' : ''} ${className}`} aria-live={announce ? 'polite' : 'off'}>
            {QUOTES[i]}
        </p>
    );
}

function GoogleLogo() {
    return (
        <svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true">
            <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
            <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
            <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
            <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
        </svg>
    );
}

function LoginScreen({opts, onReady}: {opts: LoginOptions; onReady: (b: Backend) => void}) {
    const [mode, setMode] = React.useState<'login' | 'signup'>('login');
    const [email, setEmail] = React.useState(opts.defaultEmail ?? '');
    const [password, setPassword] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const [err, setErr] = React.useState<string | null>(opts.loginError ? 'Не получилось войти через Google.' : null);
    const [info, setInfo] = React.useState<string | null>(null);
    const signup = mode === 'signup';
    const ready = password.length >= (signup ? 6 : 1) && (!opts.withEmail || /\S+@\S+\.\S+/.test(email.trim()));

    const google = () => {
        setErr(null);
        opts.google?.().catch(() => setErr('Не получилось войти через Google.'));
    };
    const explain = (x: unknown) => {
        const e = x as {status?: number; code?: string};
        if (e.status === 401) return opts.withEmail ? 'Неверная почта или пароль.' : 'Неверный пароль.';
        if (e.status === 409) return 'Такая почта уже зарегистрирована — войдите.';
        if (e.code === 'signup_disabled') return 'Регистрация сейчас закрыта.';
        if (e.code === 'weak_password') return 'Пароль слишком простой: нужно хотя бы 6 символов.';
        if (e.code === 'email_not_confirmed') return 'Сначала подтвердите почту по ссылке из письма.';
        return 'Сервер не ответил. Проверьте интернет и попробуйте ещё раз.';
    };
    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!ready) return;
        setBusy(true);
        setErr(null);
        setInfo(null);
        try {
            if (signup && opts.signUp) {
                const b = await opts.signUp(email.trim(), password);
                if (b) return onReady(b);
                setInfo('Почти готово: мы отправили письмо на ' + email.trim() + '. Перейдите по ссылке из него.');
                setMode('login');
            } else {
                onReady(await opts.login(password, email.trim()));
                return;
            }
        } catch (x) {
            setErr(explain(x));
        }
        setBusy(false);
    };

    return (
        <div className="mv-login">
            <form className="mv-login__card" onSubmit={submit}>
                <div className="mv-login__brand">
                    <img src={logo} alt="" className="mv-login__logo" />
                    <Text variant="display-1" as="h1" className="mv-title">
                        Муравей
                    </Text>
                    <Text variant="body-2" color="secondary">
                        Таск трекер для продуктивных
                    </Text>
                </div>

                {opts.signUp && (
                    <TabList value={mode} onUpdate={(v) => setMode(v as typeof mode)} size="m" className="mv-login__tabs">
                        <Tab value="login">Вход</Tab>
                        <Tab value="signup">Регистрация</Tab>
                    </TabList>
                )}

                {opts.withEmail && (
                    <TextInput
                        id="mv-email"
                        type="email"
                        size="l"
                        autoFocus
                        autoComplete="username"
                        value={email}
                        onUpdate={setEmail}
                        placeholder="Почта"
                    />
                )}
                <TextInput
                    id="mv-password"
                    type="password"
                    size="l"
                    autoFocus={!opts.withEmail}
                    autoComplete={signup ? 'new-password' : 'current-password'}
                    value={password}
                    onUpdate={setPassword}
                    placeholder={signup ? 'Пароль, минимум 6 символов' : 'Пароль'}
                    validationState={err ? 'invalid' : undefined}
                    errorMessage={err ?? undefined}
                />
                {info && <Alert theme="info" message={info} />}
                <Button type="submit" view="action" size="l" width="max" loading={busy} disabled={!ready}>
                    {signup ? 'Зарегистрироваться' : 'Войти'}
                </Button>
                {opts.google && (
                    <>
                        <div className="mv-login__or">
                            <Text variant="caption-2" color="secondary">
                                или
                            </Text>
                        </div>
                        <Button view="outlined" size="l" width="max" onClick={google}>
                            <span className="mv-login__google">
                                <GoogleLogo />
                                {signup ? 'Регистрация через Google' : 'Войти через Google'}
                            </span>
                        </Button>
                    </>
                )}
            </form>
            <Quotes />
        </div>
    );
}

function TagInput({
    id,
    tags,
    tagMap,
    value,
    onUpdate,
    onCreateTag,
    onSubmit,
}: {
    id: string;
    tags: Tag[];
    tagMap: Map<string, Tag>;
    value: string[];
    onUpdate: (v: string[]) => void;
    onCreateTag: (name: string) => Tag;
    onSubmit?: () => void;
}) {
    const [text, setText] = React.useState('');
    const [active, setActive] = React.useState(0);
    const [focused, setFocused] = React.useState(false);
    const anchorRef = React.useRef<HTMLDivElement>(null);
    const q = text.trim().toLowerCase();
    const current = value.filter((x) => tagMap.has(x));
    const suggestions = q ? tags.filter((t) => !current.includes(t.id) && t.name.toLowerCase().includes(q)).slice(0, 8) : [];
    const open = focused && suggestions.length > 0;
    const activeIdx = Math.min(active, suggestions.length - 1);

    const add = (tagId: string) => {
        if (!current.includes(tagId)) onUpdate([...current, tagId]);
        setText('');
        setActive(0);
    };
    // Enter или запятая: подсказка, существующий тег с тем же именем или новый тег
    const commit = (raw: string) => {
        const name = raw.trim();
        if (!name) return setText('');
        const lower = name.toLowerCase();
        const same = tags.find((t) => t.name.toLowerCase() === lower);
        if (same) return add(same.id);
        if (open && raw === text) return add(suggestions[activeIdx].id);
        add(onCreateTag(name).id);
    };

    return (
        <div className="mv-taginput" ref={anchorRef}>
            {current.map((tid) => {
                const t = tagMap.get(tid)!;
                return (
                    <Label
                        key={tid}
                        theme={t.theme}
                        size="xs"
                        type="close"
                        closeButtonLabel={`Убрать тег ${t.name}`}
                        onCloseClick={() => onUpdate(current.filter((x) => x !== tid))}
                    >
                        {t.name}
                    </Label>
                );
            })}
            <input
                id={id}
                className="mv-taginput__field"
                value={text}
                placeholder="Добавить тег"
                autoComplete="off"
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                onChange={(e) => {
                    const v = e.target.value;
                    setActive(0);
                    if (v.endsWith(',')) commit(v.slice(0, -1));
                    else setText(v);
                }}
                onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && onSubmit) {
                        e.preventDefault();
                        onSubmit();
                    } else if (e.key === 'Enter' && !(e.ctrlKey || e.metaKey)) {
                        e.preventDefault();
                        e.stopPropagation();
                        commit(text);
                    } else if (e.key === 'ArrowDown' && open) {
                        e.preventDefault();
                        setActive((i) => (i + 1) % suggestions.length);
                    } else if (e.key === 'ArrowUp' && open) {
                        e.preventDefault();
                        setActive((i) => (i - 1 + suggestions.length) % suggestions.length);
                    } else if (e.key === 'Escape' && text) {
                        e.preventDefault();
                        e.stopPropagation();
                        setText('');
                    } else if (e.key === 'Backspace' && !text && current.length) {
                        onUpdate(current.slice(0, -1));
                    }
                }}
            />
            <Popup
                open={open}
                anchorRef={anchorRef}
                placement="bottom-start"
                initialFocus={-1}
                returnFocus={false}
                disableEscapeKeyDown
                disableOutsideClick
            >
                <Menu size="m" className="mv-taginput__menu">
                    {suggestions.map((t, i) => (
                        <Menu.Item
                            key={t.id}
                            active={i === activeIdx}
                            onClick={() => add(t.id)}
                            extraProps={{onMouseDown: (e: React.MouseEvent) => e.preventDefault()}}
                        >
                            <Label theme={t.theme} size="xs">
                                {t.name}
                            </Label>
                        </Menu.Item>
                    ))}
                </Menu>
            </Popup>
        </div>
    );
}

const FILTER_KEY = 'muravey:tag-filter';

function TagFilter({tags, value, onChange}: {tags: Tag[]; value: string[]; onChange: (v: string[]) => void}) {
    const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
    return (
        <div className="mv-filter" role="group" aria-label="Фильтр по тегам">
            <button
                type="button"
                className={`mv-filter__chip${value.length === 0 ? ' mv-filter__chip_on' : ''}`}
                aria-pressed={value.length === 0}
                onClick={() => onChange([])}
            >
                <Label theme="normal" size="xs">
                    Все
                </Label>
            </button>
            {tags.map((t) => {
                const on = value.includes(t.id);
                return (
                    <button
                        key={t.id}
                        type="button"
                        className={`mv-filter__chip${on ? ' mv-filter__chip_on' : ''}`}
                        aria-pressed={on}
                        onClick={() => toggle(t.id)}
                    >
                        <Label theme={t.theme} size="xs">
                            {t.name}
                        </Label>
                    </button>
                );
            })}
        </div>
    );
}

function EmptyState({view}: {view: 'focus' | 'done'}) {
    const text = {
        focus: 'Фокусных задач нет. Добавьте ту, что должна быть всегда перед глазами.',
        done: 'Закрытых задач пока нет.',
    };
    return (
        <div className="mv-empty">
            <Text color="secondary">{text[view]}</Text>
        </div>
    );
}

export function TagLabels({ids, tagMap}: {ids: string[]; tagMap: Map<string, Tag>}) {
    const list = ids.map((id) => tagMap.get(id)).filter(Boolean) as Tag[];
    if (!list.length) return null;
    return (
        <>
            {list.map((t) => (
                <Label key={t.id} theme={t.theme} size="xs">
                    {t.name}
                </Label>
            ))}
        </>
    );
}

function CheckButton({
    id,
    done,
    completing,
    onClick,
}: {
    id: string;
    done: boolean;
    completing: boolean;
    onClick: (el: HTMLElement) => void;
}) {
    const ref = React.useRef<HTMLButtonElement>(null);
    return (
        <button
            ref={ref}
            type="button"
            data-check={id}
            className={`mv-check${done || completing ? ' mv-check_on' : ''}${completing ? ' mv-check_pop' : ''}`}
            aria-label={done ? 'Задача закрыта' : 'Закрыть задачу'}
            disabled={done || completing}
            onClick={(e) => {
                e.stopPropagation();
                if (ref.current) onClick(ref.current);
            }}
        >
            <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6 12.5l4 4 8-9" />
            </svg>
        </button>
    );
}

interface RowActions {
    onComplete: (el: HTMLElement) => void;
    onReopen: () => void;
    onPlan: () => void;
    onBacklog: () => void;
    onFocus: () => void;
    onDelete: () => void;
}

/** Тонкая полоска прогресса подзадач. */
function ProgressBar({done, total, wide}: {done: number; total: number; wide?: boolean}) {
    const pct = total ? Math.round((done / total) * 100) : 0;
    return (
        <span
            className={`mv-bar${wide ? ' mv-bar_wide' : ''}${done === total && total ? ' mv-bar_full' : ''}`}
            role="progressbar"
            aria-label="Прогресс выполнения задач"
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
        >
            <span className="mv-bar__fill" style={{width: pct + '%'}} />
        </span>
    );
}

function daysWord(n: number) {
    const a = n % 10;
    const b = n % 100;
    if (a === 1 && b !== 11) return 'день';
    if (a >= 2 && a <= 4 && (b < 12 || b > 14)) return 'дня';
    return 'дней';
}

/** Обезьяну покормили: она съедает банан и радуется */
function MonkeyFeast({onEnd}: {onEnd: () => void}) {
    React.useEffect(() => {
        const id = window.setTimeout(onEnd, 3000);
        return () => window.clearTimeout(id);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return (
        <div className="mv-feast" role="status" aria-live="polite">
            <div className="mv-feast__stage" aria-hidden="true">
                <span className="mv-feast__monkey">
                    <span className="mv-feast__face mv-feast__face_hungry">🐒</span>
                    <span className="mv-feast__face mv-feast__face_happy">🐵</span>
                </span>
                <span className="mv-feast__banana">🍌</span>
                <span className="mv-feast__heart mv-feast__heart_1">💛</span>
                <span className="mv-feast__heart mv-feast__heart_2">✨</span>
                <span className="mv-feast__heart mv-feast__heart_3">💛</span>
            </div>
            <div className="mv-feast__text">
                <span className="mv-feast__line mv-feast__line_eat">Ням-ням…</span>
                <span className="mv-feast__line mv-feast__line_happy">Обезьяна сыта и довольна!</span>
            </div>
        </div>
    );
}

function DependencyChip({
    kind,
    tasks,
    onOpen,
}: {
    kind: 'blocked' | 'blocking';
    tasks: Task[];
    onOpen: (id: string) => void;
}) {
    const names = tasks.map((t) => `«${t.title}»`).join(', ');
    const title = kind === 'blocked' ? `Сначала закройте: ${names}` : `Эта задача блокирует: ${names}`;
    return (
        <button
            type="button"
            className={`mv-parent-chip mv-dependency-chip mv-dependency-chip_${kind}`}
            title={title}
            aria-label={title}
            onClick={(e) => {
                e.stopPropagation();
                onOpen(tasks[0].id);
            }}
        >
            <Icon data={kind === 'blocked' ? Lock : ArrowRight} size={12} />
            <span>
                {kind === 'blocked' ? 'Блокируется: ' : 'Блокирует: '}
                {tasks[0].title}
                {tasks.length > 1 ? ` +${tasks.length - 1}` : ''}
            </span>
        </button>
    );
}

function TaskRow({
    task,
    list,
    tagMap,
    completing,
    onOpen,
    sortable = false,
    parent,
    progress,
    onOpenParent,
    blockers,
    blocks,
    onOpenDependency,
    hungry = null,
    today,
    person,
    onOpenPerson,
    ...a
}: {
    task: Task;
    list: ListKind;
    tagMap: Map<string, Tag>;
    completing: boolean;
    onOpen: () => void;
    sortable?: boolean;
    /** фокусная задача, к которой относится эта */
    parent?: Task;
    /** у фокусной задачи: сколько подзадач закрыто */
    progress?: {done: number; total: number};
    onOpenParent?: (id: string) => void;
    blockers: Task[];
    blocks: Task[];
    onOpenDependency: (id: string) => void;
    /** сколько дней голодна обезьяна (null — сыта) */
    hungry?: number | null;
    today: string;
    /** стейкхолдер, с которым связана задача */
    person?: {map: StakeholderMap; s: Stakeholder};
    onOpenPerson: (mapId: string, id: string) => void;
} & RowActions) {
    const drag = useSortableRow(task.id, sortable);
    const menu = [
        // в бэклоге для этого есть солнышко прямо на строке
        ...(list === 'focus' ? [{text: 'На сегодня', iconStart: <Icon data={Sun} size={16} />, action: a.onPlan}] : []),
        ...(list !== 'backlog'
            ? [{text: 'В бэклог', iconStart: <Icon data={Tray} size={16} />, action: a.onBacklog}]
            : []),
        ...(list !== 'focus'
            ? [{text: 'Сделать фокусной', iconStart: <Icon data={Target} size={16} />, action: a.onFocus}]
            : []),
        {
            text: 'Удалить',
            theme: 'danger' as const,
            iconStart: <Icon data={TrashBin} size={16} />,
            action: a.onDelete,
        },
    ];
    return (
        <li
            ref={drag.ref}
            style={drag.style}
            {...drag.props}
            className={`mv-row${completing ? ' mv-row_completing' : ''}${
                completing && list === 'today' ? ' mv-row_completing_stay' : ''
            }${task.done ? ' mv-row_done' : ''}${sortable ? ' mv-row_sortable' : ''}${
                drag.isDragging ? ' mv-row_dragging' : ''
            }${hungry !== null ? ' mv-row_hungry' : ''}`}
            onClick={() => {
                if (!drag.consumeDrag()) onOpen();
            }}
        >
            {sortable && (
                <span className="mv-row__grip" aria-hidden="true">
                    <Icon data={Grip} size={14} />
                </span>
            )}
            <CheckButton id={task.id} done={task.done} completing={completing} onClick={a.onComplete} />
            <div className="mv-row__main">
                <span className="mv-row__title">{task.title}</span>
                <span className="mv-row__meta">
                    {hungry !== null && (
                        <span
                            className="mv-hungry"
                            title={
                                list === 'focus'
                                    ? `Подзадача стоит без движения ${hungry} ${daysWord(hungry)}. Покормите обезьяну: сделайте шаг по голодной подзадаче.`
                                    : `С задачей ничего не происходит ${hungry} ${daysWord(hungry)}. Покормите обезьяну: сделайте шаг по задаче — комментарий, правку описания, перенос.`
                            }
                        >
                            <span className="mv-hungry__monkey" aria-hidden="true">
                                🐒
                            </span>
                            Покорми меня
                        </span>
                    )}
                    {parent && (
                        <button
                            type="button"
                            className="mv-parent-chip"
                            title="Подзадача фокусной задачи — открыть её"
                            onClick={(e) => {
                                e.stopPropagation();
                                onOpenParent?.(parent.id);
                            }}
                        >
                            <Icon data={Target} size={12} />
                            <span>{parent.title}</span>
                        </button>
                    )}
                    {!task.done && blockers.length > 0 && (
                        <DependencyChip kind="blocked" tasks={blockers} onOpen={onOpenDependency} />
                    )}
                    {!task.done && blocks.length > 0 && (
                        <DependencyChip kind="blocking" tasks={blocks} onOpen={onOpenDependency} />
                    )}
                    {task.dueDate && !task.done && <DueChip day={task.dueDate} today={today} />}
                    {person && (
                        <button
                            type="button"
                            className="mv-parent-chip mv-parent-chip_person"
                            title="Стейкхолдер — открыть карточку"
                            onClick={(e) => {
                                e.stopPropagation();
                                onOpenPerson(person.map.id, person.s.id);
                            }}
                        >
                            <Icon data={Person} size={12} />
                            <span>{person.s.name || 'Без имени'}</span>
                        </button>
                    )}
                    {progress && (
                        <span
                            className={`mv-row__hint mv-progress${progress.done === progress.total ? ' mv-progress_full' : ''}`}
                            title={`Подзадачи: закрыто ${progress.done} из ${progress.total}`}
                        >
                            <ProgressBar done={progress.done} total={progress.total} />
                            {progress.done}/{progress.total}
                        </span>
                    )}
                    <TagLabels ids={task.tagIds} tagMap={tagMap} />
                    {task.description.trim() && (
                        <span className="mv-row__hint" title="Есть описание">
                            <Icon data={TextAlignLeft} size={14} />
                        </span>
                    )}
                    {task.comments.length > 0 && (
                        <span className="mv-row__hint" title="Комментарии">
                            <Icon data={CommentIcon} size={14} />
                            {task.comments.length}
                        </span>
                    )}
                    {task.done && task.doneAt && (
                        <span className="mv-row__hint">закрыта {fmtDateTime.format(new Date(task.doneAt))}</span>
                    )}
                </span>
            </div>
            <div className="mv-row__actions" onClick={(e) => e.stopPropagation()}>
                {task.done ? (
                    <Button view="flat" size="m" onClick={a.onReopen} title="Вернуть в работу">
                        <Icon data={ArrowUturnCcwLeft} size={16} />
                        Вернуть
                    </Button>
                ) : (
                    <>
                        {list === 'backlog' && (
                            <ActionTooltip title="Запланировать на сегодня">
                                <Button
                                    view="flat"
                                    size="m"
                                    onClick={a.onPlan}
                                    aria-label="Запланировать на сегодня"
                                >
                                    <Icon data={Sun} size={16} />
                                </Button>
                            </ActionTooltip>
                        )}
                        <DropdownMenu items={menu} size="m" />
                    </>
                )}
            </div>
        </li>
    );
}

function TaskDetails({
    task,
    isNew = false,
    titleRef,
    list,
    tags,
    tagMap,
    onPatch,
    onClose,
    onCreateTag,
    blockers,
    blocks,
    blockerCandidates,
    focusTasks,
    parent,
    subtasks,
    linkable,
    onOpenTask,
    onLinkChild,
    onToggleChild,
    onAddChild,
    parentProgress,
    milestones,
    milestone,
    onOpenMilestone,
    today,
    people,
    person,
    onOpenPerson,
    ...a
}: {
    task: Task;
    /** ещё не сохранённый черновик новой задачи */
    isNew?: boolean;
    titleRef?: React.RefObject<HTMLTextAreaElement>;
    list: ListKind;
    tags: Tag[];
    tagMap: Map<string, Tag>;
    /** null — правка принята, но писать пока нечего (у черновика нет названия) */
    onPatch: (p: Partial<Task>) => Promise<void> | null;
    onClose: () => void;
    onCreateTag: (name: string) => Tag;
    onComplete: () => void;
    blockers: Task[];
    blocks: Task[];
    blockerCandidates: Task[];
    /** открытые фокусные задачи — к ним можно привязать эту */
    focusTasks: Task[];
    parent?: Task;
    /** подзадачи, если это фокусная задача */
    subtasks: Task[];
    /** задачи, которые можно привязать к этой фокусной */
    linkable: Task[];
    onOpenTask: (id: string) => void;
    onLinkChild: (id: string, parentId: string | null) => void;
    onToggleChild: (t: Task) => void;
    onAddChild: (title: string) => void;
    parentProgress?: {done: number; total: number};
    /** все вехи всех дорожных карт — к любой можно привязать задачу */
    milestones: {map: Roadmap; m: Milestone}[];
    milestone?: {map: Roadmap; m: Milestone};
    onOpenMilestone: (mapId: string, id: string) => void;
    today: string;
    /** все стейкхолдеры всех карт — к любому можно привязать задачу */
    people: {map: StakeholderMap; s: Stakeholder}[];
    person?: {map: StakeholderMap; s: Stakeholder};
    onOpenPerson: (mapId: string, id: string) => void;
} & Omit<RowActions, 'onComplete'>) {
    const [childTitle, setChildTitle] = React.useState('');
    const [title, setTitle] = React.useState(task.title);
    const [comment, setComment] = React.useState('');

    // правки сохраняются сами; в шапке показываем состояние последней записи
    type SaveState = {kind: 'idle'} | {kind: 'pending'} | {kind: 'saved'; at: Date} | {kind: 'failed'};
    const [saveState, setSaveState] = React.useState<SaveState>({kind: 'idle'});
    const seq = React.useRef(0);
    const save = React.useCallback(
        (p: Partial<Task>) => {
            const n = ++seq.current;
            const pr = onPatch(p);
            if (!pr) return setSaveState({kind: 'idle'});
            setSaveState({kind: 'pending'});
            pr.then(
                () => n === seq.current && setSaveState({kind: 'saved', at: new Date()}),
                () => n === seq.current && setSaveState({kind: 'failed'}),
            );
        },
        [onPatch],
    );
    const flushAndClose = () => {
        flushRef.current();
        onClose();
    };
    const submitKey = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            flushAndClose();
        }
    };

    // сохраняем текст после паузы и при уходе с поля
    const timer = React.useRef<number>();
    const pending = React.useRef<Partial<Task>>({});
    const flush = React.useCallback(() => {
        window.clearTimeout(timer.current);
        const p = pending.current;
        pending.current = {};
        if (Object.keys(p).length) save(p);
    }, [save]);
    const schedule = (p: Partial<Task>) => {
        if (task.title.trim() || p.title) setSaveState({kind: 'pending'});
        pending.current = {...pending.current, ...p};
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(flush, 700);
    };
    const flushRef = React.useRef(flush);
    flushRef.current = flush;
    React.useEffect(() => () => flushRef.current(), []);

    const addComment = () => {
        const text = comment.trim();
        if (!text) return;
        flush();
        save({comments: [...task.comments, {id: uid(), text, at: new Date().toISOString()}]});
        setComment('');
    };

    const where = task.done ? 'Выполнена' : LIST_NAMES[list];

    return (
        <div className="mv-details mv-details_popup">
            <div className="mv-details__head">
                <Label theme={task.done ? 'success' : list === 'focus' ? 'utility' : 'normal'} size="s">
                    {isNew
                        ? list === 'focus'
                            ? 'Новая фокусная задача'
                            : list === 'today'
                              ? 'Новая задача на сегодня'
                              : 'Новая задача в бэклог'
                        : where}
                </Label>
                {!task.done && blockers.some((x) => !x.done) && (
                    <Label theme="warning" size="s" icon={<Icon data={Lock} size={12} />}>
                        Заблокирована
                    </Label>
                )}
                <SaveStatus
                    state={saveState}
                    idle={
                        isNew
                            ? 'Сохранится, как только появится название'
                            : `создана ${fmtDateTime.format(new Date(task.createdAt))}`
                    }
                />
                <div className="mv-details__actions">
                    {!isNew && (
                        <>
                            {!task.done && list !== 'today' && (
                                <ActionTooltip title="На сегодня">
                                    <Button view="flat" size="m" onClick={a.onPlan} aria-label="На сегодня">
                                        <Icon data={Sun} size={16} />
                                    </Button>
                                </ActionTooltip>
                            )}
                            {!task.done && list !== 'backlog' && (
                                <ActionTooltip title="В бэклог">
                                    <Button view="flat" size="m" onClick={a.onBacklog} aria-label="В бэклог">
                                        <Icon data={Tray} size={16} />
                                    </Button>
                                </ActionTooltip>
                            )}
                            {!task.done && list !== 'focus' && (
                                <ActionTooltip title="Сделать фокусной">
                                    <Button view="flat" size="m" onClick={a.onFocus} aria-label="Сделать фокусной">
                                        <Icon data={Target} size={16} />
                                    </Button>
                                </ActionTooltip>
                            )}
                            <ActionTooltip title="Удалить">
                                <Button view="flat-danger" size="m" onClick={a.onDelete} aria-label="Удалить задачу">
                                    <Icon data={TrashBin} size={16} />
                                </Button>
                            </ActionTooltip>
                        </>
                    )}
                </div>
                <Button view="flat" size="m" onClick={flushAndClose} aria-label="Закрыть" className="mv-details__close">
                    <Icon data={Xmark} size={16} />
                </Button>
            </div>

            <div className="mv-details__titlerow">
                {!isNew && (
                    <button
                        type="button"
                        className={`mv-check${task.done ? ' mv-check_on' : ''}`}
                        aria-label={task.done ? 'Вернуть в работу' : 'Закрыть задачу'}
                        title={task.done ? 'Вернуть в работу' : 'Закрыть задачу'}
                        onClick={() => {
                            flush();
                            if (task.done) a.onReopen();
                            else a.onComplete();
                        }}
                    >
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M6 12.5l4 4 8-9" />
                        </svg>
                    </button>
                )}
                <TextArea
                    id="mv-task-title"
                    controlRef={titleRef}
                    onKeyDown={submitKey}
                    view="clear"
                    size="xl"
                    minRows={1}
                    className="mv-details__title"
                    value={title}
                    onUpdate={(v) => {
                        setTitle(v);
                        if (v.trim()) schedule({title: v.trim()});
                    }}
                    onBlur={() => {
                        if (!title.trim()) setTitle(task.title);
                        flush();
                    }}
                    placeholder={isNew ? 'Название задачи' : 'Название'}
                />
            </div>

            <div className="mv-details__properties">
                <section className="mv-field">
                    <Text variant="subheader-1">Теги</Text>
                    <TagInput
                        id="mv-task-tags"
                        tags={tags}
                        tagMap={tagMap}
                        value={task.tagIds}
                        onUpdate={(v) => save({tagIds: v})}
                        onCreateTag={onCreateTag}
                        onSubmit={flushAndClose}
                    />
                </section>

                {list !== 'focus' && !task.done && (
                    <section className="mv-field">
                        <Text variant="subheader-1">Дата</Text>
                        <div className="mv-due-field">
                            <DateField
                                className="mv-due-field__input"
                                value={task.dueDate ?? ''}
                                onChange={(day) => save({dueDate: day})}
                                ariaLabel="Дата задачи"
                                placeholder="Без даты"
                            />
                            {task.dueDate ? (
                                <>
                                    <Text variant="caption-2" color="secondary">
                                        {task.dueDate > today
                                            ? 'До этого дня задача ждёт в бэклоге, в этот день сама придёт в «Сегодня».'
                                            : task.dueDate === today
                                              ? 'Задача на сегодня.'
                                              : 'Дата прошла.'}
                                    </Text>
                                    <ActionTooltip title="Убрать дату">
                                        <Button view="flat-secondary" size="s" onClick={() => save({dueDate: null})} aria-label="Убрать дату">
                                            <Icon data={Xmark} size={14} />
                                        </Button>
                                    </ActionTooltip>
                                </>
                            ) : (
                                <Text variant="caption-2" color="secondary">
                                    Без даты. С датой задача сама придёт в «Сегодня» в свой день.
                                </Text>
                            )}
                        </div>
                    </section>
                )}
            </div>

            <section className="mv-field">
                <Text variant="subheader-1">Описание</Text>
                <DescriptionEditor
                    value={task.description}
                    onChange={(v) => schedule({description: v})}
                    onSubmit={flushAndClose}
                    onBlur={flush}
                    placeholder="Подробности, ссылки, критерии готовности"
                />
            </section>

            {!isNew && (
                <section className="mv-field mv-details__comments">
                    <Text variant="subheader-1">
                        Комментарии{task.comments.length ? ` · ${task.comments.length}` : ''}
                    </Text>
                    <TextArea
                        id="mv-task-comment"
                        size="m"
                        minRows={2}
                        value={comment}
                        onUpdate={setComment}
                        placeholder="Заметка для себя. Ctrl+Enter, чтобы добавить"
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                                e.preventDefault();
                                addComment();
                            }
                        }}
                    />
                    {task.comments.length > 0 && (
                        <ol className="mv-comments">
                            {[...task.comments]
                                .sort((x, y) => y.at.localeCompare(x.at))
                                .map((c) => (
                                    <li key={c.id} className="mv-comment">
                                        <Text variant="caption-2" color="secondary" className="mv-comment__at">
                                            {fmtDateTime.format(new Date(c.at))}
                                        </Text>
                                        <Text variant="body-1" className="mv-comment__text">
                                            {c.text}
                                        </Text>
                                    </li>
                                ))}
                        </ol>
                    )}
                </section>
            )}

            {(!task.done || blockers.length > 0 || blocks.length > 0) && (
                <section className="mv-field mv-dependencies">
                    <Text variant="subheader-1">Блокировки</Text>
                    {blockers.length === 0 && blocks.length === 0 && (
                        <Text variant="caption-2" color="secondary">
                            Укажите задачи, которые нужно завершить перед этой.
                        </Text>
                    )}
                    {blockers.length > 0 && (
                        <div className="mv-dependency-group">
                            <Text variant="caption-2" color="secondary">
                                Ждёт выполнения
                            </Text>
                            <ul className="mv-subtasks">
                                {blockers.map((b) => (
                                    <li key={b.id} className={`mv-subtask${b.done ? ' mv-subtask_done' : ''}`}>
                                        <span className="mv-blocker__icon" aria-hidden="true">
                                            <Icon data={b.done ? CircleCheck : Lock} size={14} />
                                        </span>
                                        <button
                                            type="button"
                                            className="mv-subtask__title"
                                            onClick={() => onOpenTask(b.id)}
                                        >
                                            {b.title}
                                        </button>
                                        {b.done && <span className="mv-dependency__done">Выполнена</span>}
                                        {!task.done && (
                                            <ActionTooltip title="Снять блокировку">
                                                <Button
                                                    view="flat-secondary"
                                                    size="s"
                                                    className="mv-subtask__unlink"
                                                    onClick={() =>
                                                        save({
                                                            blockedBy: (task.blockedBy ?? []).filter((id) => id !== b.id),
                                                        })
                                                    }
                                                    aria-label={`Снять блокировку «${b.title}»`}
                                                >
                                                    <Icon data={LinkSlash} size={14} />
                                                </Button>
                                            </ActionTooltip>
                                        )}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                    {!task.done && blockerCandidates.length > 0 && (
                        <TaskPicker
                            id="mv-task-blocker"
                            label="Добавить блокирующую задачу"
                            icon={Lock}
                            tasks={blockerCandidates}
                            tags={tags}
                            onPick={(id) => save({blockedBy: [...(task.blockedBy ?? []), id]})}
                        />
                    )}
                    {blocks.length > 0 && (
                        <div className="mv-dependency-group">
                            <Text variant="caption-2" color="secondary">
                                Эта задача блокирует
                            </Text>
                            <ul className="mv-subtasks">
                                {blocks.map((b) => (
                                    <li key={b.id} className={`mv-subtask${b.done ? ' mv-subtask_done' : ''}`}>
                                        <span className="mv-blocker__icon" aria-hidden="true">
                                            <Icon data={ArrowRight} size={14} />
                                        </span>
                                        <button
                                            type="button"
                                            className="mv-subtask__title"
                                            onClick={() => onOpenTask(b.id)}
                                        >
                                            {b.title}
                                        </button>
                                        {b.done && <span className="mv-dependency__done">Выполнена</span>}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                </section>
            )}

            {(people.length > 0 || person) && (
                <section className="mv-field">
                    <Text variant="subheader-1">Стейкхолдер</Text>
                    {person ? (
                        <div className="mv-parent-card mv-parent-card_person">
                            <button
                                type="button"
                                className="mv-parent-card__main"
                                onClick={() => onOpenPerson(person.map.id, person.s.id)}
                            >
                                <span className="mv-parent-card__icon">
                                    <Icon data={Person} size={16} />
                                </span>
                                <span className="mv-parent-card__text">
                                    <span className="mv-parent-card__title">{person.s.name || 'Без имени'}</span>
                                    <Text variant="caption-2" color="secondary">
                                        {[person.map.title, person.s.role, zoneName(person.s)].filter(Boolean).join(' · ')}
                                    </Text>
                                </span>
                            </button>
                            <ActionTooltip title="Отвязать от стейкхолдера">
                                <Button view="flat-secondary" size="m" onClick={() => save({stakeholderId: null})} aria-label="Отвязать от стейкхолдера">
                                    <Icon data={LinkSlash} size={16} />
                                </Button>
                            </ActionTooltip>
                        </div>
                    ) : (
                        <div>
                            <Select
                                id="mv-task-person"
                                value={[]}
                                filterable={people.length > 7}
                                filterPlaceholder="Найти стейкхолдера"
                                popupWidth={320}
                                onUpdate={([v]) => v && save({stakeholderId: v})}
                                options={[...new Set(people.map((x) => x.map))].map((map) => ({
                                    label: map.title,
                                    options: people
                                        .filter((x) => x.map === map)
                                        .map((x) => ({value: x.s.id, content: x.s.name || 'Без имени', text: x.s.name})),
                                }))}
                                renderControl={({ref, triggerProps}) => (
                                    <Button ref={ref as React.Ref<HTMLButtonElement>} {...triggerProps} view="outlined" size="m">
                                        <Icon data={Person} size={16} />
                                        Привязать к стейкхолдеру
                                    </Button>
                                )}
                            />
                        </div>
                    )}
                </section>
            )}

            {list !== 'focus' && (focusTasks.length > 0 || parent) && (
                <section className="mv-field">
                    <Text variant="subheader-1">Фокусная задача</Text>
                    {parent ? (
                        <div className="mv-parent-card">
                            <button type="button" className="mv-parent-card__main" onClick={() => onOpenTask(parent.id)}>
                                <span className="mv-parent-card__icon">
                                    <Icon data={Target} size={16} />
                                </span>
                                <span className="mv-parent-card__text">
                                    <span className="mv-parent-card__title">{parent.title}</span>
                                    <Text variant="caption-2" color="secondary">
                                        {parentProgress
                                            ? `Подзадач закрыто: ${parentProgress.done} из ${parentProgress.total}`
                                            : 'Открыть фокусную задачу'}
                                    </Text>
                                </span>
                                {parentProgress && <ProgressBar done={parentProgress.done} total={parentProgress.total} />}
                            </button>
                            <ActionTooltip title="Отвязать от фокусной">
                                <Button view="flat-secondary" size="m" onClick={() => save({parentId: null})} aria-label="Отвязать от фокусной задачи">
                                    <Icon data={LinkSlash} size={16} />
                                </Button>
                            </ActionTooltip>
                        </div>
                    ) : (
                        <TaskPicker
                            id="mv-task-parent"
                            label="Привязать к фокусной задаче"
                            icon={Target}
                            tasks={focusTasks}
                            tags={tags}
                            onPick={(id) => save({parentId: id})}
                        />
                    )}
                </section>
            )}

            {(milestones.length > 0 || milestone) && (
                <section className="mv-field">
                    <Text variant="subheader-1">Веха</Text>
                    {milestone ? (
                        <div className="mv-parent-card mv-parent-card_milestone">
                            <button
                                type="button"
                                className="mv-parent-card__main"
                                onClick={() => onOpenMilestone(milestone.map.id, milestone.m.id)}
                            >
                                <span className="mv-parent-card__icon">
                                    <Icon data={Flag} size={16} />
                                </span>
                                <span className="mv-parent-card__text">
                                    <span className="mv-parent-card__title">{milestone.m.title}</span>
                                    <Text variant="caption-2" color="secondary">
                                        {milestone.map.title} · {datesText(milestone.m)}
                                    </Text>
                                </span>
                            </button>
                            <ActionTooltip title="Отвязать от вехи">
                                <Button view="flat-secondary" size="m" onClick={() => save({milestoneId: null})} aria-label="Отвязать от вехи">
                                    <Icon data={LinkSlash} size={16} />
                                </Button>
                            </ActionTooltip>
                        </div>
                    ) : (
                        <div>
                            <Select
                                id="mv-task-milestone"
                                value={[]}
                                filterable={milestones.length > 7}
                                filterPlaceholder="Найти веху"
                                popupWidth={320}
                                onUpdate={([v]) => v && save({milestoneId: v})}
                                options={[...new Set(milestones.map((x) => x.map))].map((map) => ({
                                    label: map.title,
                                    options: milestones
                                        .filter((x) => x.map === map)
                                        .map((x) => ({value: x.m.id, content: x.m.title, text: x.m.title})),
                                }))}
                                renderControl={({ref, triggerProps}) => (
                                    <Button ref={ref as React.Ref<HTMLButtonElement>} {...triggerProps} view="outlined" size="m">
                                        <Icon data={Flag} size={16} />
                                        Привязать к вехе
                                    </Button>
                                )}
                            />
                        </div>
                    )}
                </section>
            )}

            {list === 'focus' && !isNew && (
                <section className="mv-field">
                    <div className="mv-subtasks__head">
                        <Text variant="subheader-1">Подзадачи</Text>
                        {subtasks.length > 0 && (
                            <Text variant="caption-2" color="secondary">
                                {subtasks.filter((x) => x.done).length} из {subtasks.length}
                            </Text>
                        )}
                    </div>
                    {subtasks.length > 0 ? (
                        <>
                            <ProgressBar done={subtasks.filter((x) => x.done).length} total={subtasks.length} wide />
                            <ul className="mv-subtasks">
                                {subtasks.map((c) => (
                                    <li key={c.id} className={`mv-subtask${c.done ? ' mv-subtask_done' : ''}`}>
                                        <button
                                            type="button"
                                            className={`mv-check mv-check_s${c.done ? ' mv-check_on' : ''}`}
                                            aria-label={c.done ? 'Вернуть в работу' : 'Закрыть подзадачу'}
                                            onClick={() => onToggleChild(c)}
                                        >
                                            <svg viewBox="0 0 24 24" aria-hidden="true">
                                                <path d="M6 12.5l4 4 8-9" />
                                            </svg>
                                        </button>
                                        <button type="button" className="mv-subtask__title" onClick={() => onOpenTask(c.id)}>
                                            {c.title}
                                        </button>
                                        {!c.done && c.list === 'today' && (
                                            <span className="mv-subtask__where" title="Запланирована на сегодня">
                                                <Icon data={Sun} size={14} />
                                            </span>
                                        )}
                                        <ActionTooltip title="Отвязать">
                                            <Button
                                                view="flat-secondary"
                                                size="s"
                                                className="mv-subtask__unlink"
                                                onClick={() => onLinkChild(c.id, null)}
                                                aria-label={`Отвязать «${c.title}»`}
                                            >
                                                <Icon data={LinkSlash} size={14} />
                                            </Button>
                                        </ActionTooltip>
                                    </li>
                                ))}
                            </ul>
                        </>
                    ) : (
                        <Text color="secondary" className="mv-subtasks__empty">
                            Разбейте фокусную задачу на шаги — подзадачи попадут в бэклог, а здесь будет виден прогресс.
                        </Text>
                    )}
                    <div className="mv-subtask-add">
                        <TextInput
                            id="mv-subtask-new"
                            size="m"
                            value={childTitle}
                            onUpdate={setChildTitle}
                            startContent={<Icon data={Plus} size={16} className="mv-subtask-add__plus" />}
                            placeholder="Новая подзадача"
                            onKeyDown={(e) => {
                                if (e.key === 'Enter' && childTitle.trim()) {
                                    e.preventDefault();
                                    onAddChild(childTitle.trim());
                                    setChildTitle('');
                                }
                            }}
                        />
                        {linkable.length > 0 && (
                            <TaskPicker
                                id="mv-subtask-link"
                                label="Привязать"
                                icon={Link}
                                tasks={linkable}
                                tags={tags}
                            onPick={(id) => onLinkChild(id, task.id)}
                            />
                        )}
                    </div>
                </section>
            )}

        </div>
    );
}

function ThemePicker({value, onChange, name}: {value: TagTheme; onChange: (t: TagTheme) => void; name: string}) {
    return (
        <div className="mv-swatches" role="radiogroup" aria-label="Цвет тега">
            {TAG_THEMES.map((th) => (
                <button
                    key={th}
                    type="button"
                    role="radio"
                    aria-checked={value === th}
                    title={THEME_NAMES[th]}
                    className={`mv-swatch${value === th ? ' mv-swatch_on' : ''}`}
                    onClick={() => onChange(th)}
                >
                    <Label theme={th} size="xs">
                        {name.trim() ? name.trim().slice(0, 1).toUpperCase() : 'А'}
                    </Label>
                </button>
            ))}
        </div>
    );
}

function TagsDialog({
    open,
    onClose,
    tags,
    usage,
    onSave,
    onRemove,
}: {
    open: boolean;
    onClose: () => void;
    tags: Tag[];
    usage: (id: string) => number;
    onSave: (t: Tag) => void;
    onRemove: (id: string) => void;
}) {
    const [name, setName] = React.useState('');
    const [theme, setTheme] = React.useState<TagTheme>('info');
    const create = (e?: React.FormEvent) => {
        e?.preventDefault();
        const n = name.trim();
        if (!n) return;
        onSave({id: uid(), name: n, theme, createdAt: new Date().toISOString()});
        setName('');
    };
    return (
        <Dialog open={open} onClose={onClose} maxWidth="m" fullWidth contentOverflow="auto">
            <Dialog.Header caption="Теги" />
            <Dialog.Body>
                <div className="mv-tags">
                    <form className="mv-tag-new" onSubmit={create}>
                        <TextInput
                            id="mv-tag-new-name"
                            size="m"
                            value={name}
                            onUpdate={setName}
                            placeholder="Новый тег, например проект"
                        />
                        <ThemePicker value={theme} onChange={setTheme} name={name} />
                        <Button type="submit" view="action" size="m" disabled={!name.trim()}>
                            <Icon data={Plus} size={16} />
                            Создать
                        </Button>
                    </form>
                    {tags.length === 0 ? (
                        <Text color="secondary">Тегов пока нет.</Text>
                    ) : (
                        <ul className="mv-tag-list">
                            {tags.map((t) => (
                                <TagEditRow
                                    key={t.id}
                                    tag={t}
                                    count={usage(t.id)}
                                    onSave={onSave}
                                    onRemove={() => onRemove(t.id)}
                                />
                            ))}
                        </ul>
                    )}
                </div>
            </Dialog.Body>
        </Dialog>
    );
}

function TagEditRow({
    tag,
    count,
    onSave,
    onRemove,
}: {
    tag: Tag;
    count: number;
    onSave: (t: Tag) => void;
    onRemove: () => void;
}) {
    const [name, setName] = React.useState(tag.name);
    React.useEffect(() => setName(tag.name), [tag.name]);
    const commit = () => {
        const n = name.trim();
        if (!n) return setName(tag.name);
        if (n !== tag.name) onSave({...tag, name: n});
    };
    return (
        <li className="mv-tag-row">
            <div className="mv-tag-row__name">
                <TextInput
                    id={`mv-tag-${tag.id}`}
                    size="m"
                    value={name}
                    onUpdate={setName}
                    onBlur={commit}
                    onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                />
                <Text variant="caption-2" color="secondary" className="mv-tag-row__count">
                    {count ? `задач: ${count}` : 'не используется'}
                </Text>
            </div>
            <ThemePicker value={tag.theme} onChange={(th) => onSave({...tag, theme: th})} name={name} />
            <Button view="flat" size="m" onClick={onRemove} aria-label={`Удалить тег ${tag.name}`}>
                <Icon data={TrashBin} size={16} />
            </Button>
        </li>
    );
}
