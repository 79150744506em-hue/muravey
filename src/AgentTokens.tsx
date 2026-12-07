import React from 'react';
import {Alert, Button, ClipboardButton, Dialog, Icon, Label, Loader, Select, Text, TextInput} from '@gravity-ui/uikit';
import {Plus, TrashBin} from '@gravity-ui/icons';

import type {Backend} from './store';
import type {AgentAccess, AgentToken, IssuedAgentToken} from './types';

const fmt = new Intl.DateTimeFormat('ru-RU', {day: 'numeric', month: 'long', year: 'numeric'});
const ACCESS_NAMES: Record<AgentAccess, string> = {read: 'Только чтение', write: 'Чтение и задачи'};

function errorText(error: unknown) {
    const code = error instanceof Error ? error.message : '';
    if (code === 'too_many_agents') return 'Можно создать не больше 10 ключей. Отзовите ненужный и попробуйте снова.';
    if (code === 'bad_agent_name') return 'Введите название ключа длиной до 60 символов.';
    return code && !/^[a-z_]+$/.test(code) ? code : 'Не получилось выполнить операцию. Попробуйте ещё раз.';
}

export function AgentTokensDialog({backend, open, onClose}: {backend: Backend | null; open: boolean; onClose: () => void}) {
    const [agents, setAgents] = React.useState<AgentToken[]>([]);
    const [loading, setLoading] = React.useState(false);
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    const [name, setName] = React.useState('');
    const [access, setAccess] = React.useState<AgentAccess>('read');
    const [expiresInDays, setExpiresInDays] = React.useState('90');
    const [issued, setIssued] = React.useState<IssuedAgentToken | null>(null);
    const [revoking, setRevoking] = React.useState<AgentToken | null>(null);
    const [revokeBusy, setRevokeBusy] = React.useState(false);
    const endpoint = `${window.location.origin}/mcp`;

    const refresh = React.useCallback(async () => {
        if (!backend?.listAgents) return;
        setLoading(true);
        setError(null);
        try {
            setAgents(await backend.listAgents());
        } catch (e) {
            setError(errorText(e));
        } finally {
            setLoading(false);
        }
    }, [backend]);

    React.useEffect(() => {
        if (open) void refresh();
    }, [open, refresh]);

    if (!backend?.listAgents || !backend.createAgent || !backend.revokeAgent) return null;

    const close = () => {
        if (busy || revokeBusy) return;
        setIssued(null);
        setRevoking(null);
        setError(null);
        onClose();
    };

    const create = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!name.trim() || busy) return;
        setBusy(true);
        setError(null);
        try {
            const result = await backend.createAgent!(name.trim(), access, Number(expiresInDays));
            setIssued(result);
            setAgents((current) => [result.agent, ...current]);
            setName('');
        } catch (e) {
            setError(errorText(e));
        } finally {
            setBusy(false);
        }
    };

    const revoke = async () => {
        if (!revoking || revokeBusy) return;
        setRevokeBusy(true);
        setError(null);
        try {
            await backend.revokeAgent!(revoking.id);
            setAgents((current) => current.filter((agent) => agent.id !== revoking.id));
            if (issued?.agent.id === revoking.id) setIssued(null);
            setRevoking(null);
        } catch (e) {
            setError(errorText(e));
            setRevoking(null);
        } finally {
            setRevokeBusy(false);
        }
    };

    return (
        <>
            <Dialog open={open} onClose={close} maxWidth="m" fullWidth contentOverflow="auto">
                <Dialog.Header caption="ИИ-агенты" />
                <Dialog.Body>
                    <div className="mv-agents">
                        <Text color="secondary">
                            Подключите MCP-совместимого агента к задачам, дорожным картам и продуктовым бэклогам. Ключ с
                            записью также может создавать и менять личные задачи.
                        </Text>
                        <div className="mv-agent-field">
                            <Text variant="caption-2" color="secondary">
                                Адрес MCP-сервера
                            </Text>
                            <TextInput
                                readOnly
                                value={endpoint}
                                onFocus={(event) => event.target.select()}
                                endContent={<ClipboardButton text={endpoint} size="s" view="flat" />}
                            />
                        </div>

                        {issued && (
                            <section className="mv-agent-key">
                                <Alert theme="success" message="Ключ создан. Секрет показывается только сейчас — сохраните его." />
                                <TextInput
                                    readOnly
                                    aria-label="Секретный ключ агента"
                                    value={issued.token}
                                    onFocus={(event) => event.target.select()}
                                    endContent={<ClipboardButton text={issued.token} size="s" view="flat" />}
                                />
                                <Text variant="caption-2" color="secondary">
                                    В настройках MCP-клиента укажите адрес выше и HTTP-заголовок Authorization: Bearer
                                    {' '}<code>{issued.token}</code>
                                </Text>
                            </section>
                        )}

                        <form className="mv-agent-create" onSubmit={create}>
                            <div className="mv-agent-field">
                                <Text variant="caption-2" color="secondary" as="label" htmlFor="mv-agent-name">
                                    Название
                                </Text>
                                <TextInput
                                    id="mv-agent-name"
                                    value={name}
                                    onUpdate={setName}
                                    placeholder="Например, мой ассистент"
                                    controlProps={{maxLength: 60}}
                                />
                            </div>
                            <div className="mv-agent-field">
                                <Text variant="caption-2" color="secondary">
                                    Доступ
                                </Text>
                                <Select
                                    value={[access]}
                                    onUpdate={([value]) => setAccess(value as AgentAccess)}
                                    options={[
                                        {value: 'read', content: ACCESS_NAMES.read},
                                        {value: 'write', content: ACCESS_NAMES.write},
                                    ]}
                                />
                            </div>
                            <div className="mv-agent-field">
                                <Text variant="caption-2" color="secondary">
                                    Срок
                                </Text>
                                <Select
                                    value={[expiresInDays]}
                                    onUpdate={([value]) => setExpiresInDays(value)}
                                    options={[
                                        {value: '30', content: '30 дней'},
                                        {value: '90', content: '90 дней'},
                                        {value: '365', content: '1 год'},
                                        {value: '0', content: 'Без срока'},
                                    ]}
                                />
                            </div>
                            <Button type="submit" view="action" loading={busy} disabled={!name.trim()}>
                                <Icon data={Plus} size={16} />
                                Создать
                            </Button>
                        </form>

                        {error && <Alert theme="danger" message={error} onClose={() => setError(null)} />}

                        <section className="mv-agent-connections">
                            <Text variant="subheader-1">Ключи агентов</Text>
                            {loading ? (
                                <div className="mv-backup-history__loading">
                                    <Loader size="m" />
                                </div>
                            ) : agents.length === 0 ? (
                                <Text color="secondary">Ключей пока нет. Создайте отдельный ключ для каждого агента.</Text>
                            ) : (
                                <ul className="mv-agent-list">
                                    {[...agents]
                                        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
                                        .map((agent) => {
                                            const expired = Boolean(agent.expiresAt && Date.parse(agent.expiresAt) <= Date.now());
                                            return (
                                                <li className="mv-agent-row" key={agent.id}>
                                                    <div>
                                                        <Text variant="body-2" className="mv-agent-row__name">
                                                            {agent.name}
                                                        </Text>
                                                        <div className="mv-agent-row__meta">
                                                            <Label size="xs" theme={agent.access === 'write' ? 'info' : 'normal'}>
                                                                {ACCESS_NAMES[agent.access]}
                                                            </Label>
                                                            <Text variant="caption-2" color={expired ? 'danger' : 'secondary'}>
                                                                {expired
                                                                    ? 'Срок истёк'
                                                                    : agent.expiresAt
                                                                      ? `До ${fmt.format(new Date(agent.expiresAt))}`
                                                                      : 'Без срока'}
                                                            </Text>
                                                        </div>
                                                    </div>
                                                    <Button
                                                        view="flat-secondary"
                                                        size="s"
                                                        onClick={() => setRevoking(agent)}
                                                        aria-label={`Отозвать ключ ${agent.name}`}
                                                    >
                                                        <Icon data={TrashBin} size={16} />
                                                    </Button>
                                                </li>
                                            );
                                        })}
                                </ul>
                            )}
                        </section>
                    </div>
                </Dialog.Body>
                <Dialog.Footer textButtonCancel="Закрыть" onClickButtonCancel={close} />
            </Dialog>

            <Dialog open={Boolean(revoking)} onClose={() => !revokeBusy && setRevoking(null)} size="s">
                <Dialog.Header caption="Отозвать ключ?" />
                <Dialog.Body>
                    Агент «{revoking?.name}» сразу потеряет доступ. Сам ключ нельзя будет восстановить, но можно создать новый.
                </Dialog.Body>
                <Dialog.Footer
                    textButtonApply="Отозвать"
                    textButtonCancel="Отмена"
                    loading={revokeBusy}
                    onClickButtonApply={() => void revoke()}
                    onClickButtonCancel={() => setRevoking(null)}
                />
            </Dialog>
        </>
    );
}
