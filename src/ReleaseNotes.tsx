import React from 'react';
import {Dialog, Icon} from '@gravity-ui/uikit';
import {Plus} from '@gravity-ui/icons';
import logo from './assets/logo.png';

const SEEN_KEY = 'muravey:release-notes-seen';

export function ReleaseNotes({ready}: {ready: boolean}) {
    const [open, setOpen] = React.useState(false);

    React.useEffect(() => {
        if (!ready) return;
        let seen = false;
        try {
            seen = localStorage.getItem(SEEN_KEY) === __APP_VERSION__;
        } catch {
            /* без сохранения показа между запусками */
        }
        if (!seen) setOpen(true);
    }, [ready]);

    const close = () => {
        try {
            localStorage.setItem(SEEN_KEY, __APP_VERSION__);
        } catch {
            /* без сохранения показа между запусками */
        }
        setOpen(false);
    };

    if (!ready) return null;
    return (
        <Dialog
            open={open}
            onClose={close}
            size="s"
            modalClassName="mv-release-modal"
            contentOverflow="auto"
            aria-label={`Что нового в Муравье, версия ${__APP_VERSION__}`}
        >
            <Dialog.Body>
                <div className="mv-release">
                    <div className="mv-release__top">
                        <img src={logo} alt="" className="mv-release__logo" />
                        <span className="mv-release__version">Версия {__APP_VERSION__}</span>
                    </div>
                    <span className="mv-release__eyebrow">ЧТО НОВОГО</span>
                    <h2 className="mv-release__title">Задачи всегда синхронизированы</h2>
                    <p className="mv-release__lead">
                        Открывайте Муравей на телефоне и компьютере: изменения на одном устройстве сразу появятся на другом.
                    </p>

                    <section className="mv-release__section">
                        <h3>
                            <span className="mv-release__section-icon mv-release__section-icon_added">
                                <Icon data={Plus} size={15} />
                            </span>
                            Добавлено
                        </h3>
                        <ul>
                            <li>
                                Создание, редактирование, выполнение и удаление задач автоматически синхронизируются между
                                устройствами.
                            </li>
                            <li>Теги тоже обновляются без перезагрузки страницы.</li>
                        </ul>
                    </section>

                    <p className="mv-release__signature">
                        Спасибо, что пользуетесь Муравьём, друзья.
                        <span className="mv-release__signature-name">С уважением, Егор</span>
                    </p>
                </div>
            </Dialog.Body>
            <Dialog.Footer textButtonApply="Понятно, спасибо" onClickButtonApply={close} />
        </Dialog>
    );
}
