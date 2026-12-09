import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider, useTranslation } from 'react-i18next';
import i18n from '../i18n';

/** Open dialogs, newest last: only the top one answers Esc (a dialog can open another, e.g. an icon picker). */
const openModals: object[] = [];

/** A modal dialog. Esc and a click outside close it. */
export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const [me] = useState(() => ({}));
  useEffect(() => {
    openModals.push(me);
    return () => { openModals.splice(openModals.indexOf(me), 1); };
  }, [me]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && openModals.at(-1) === me) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, me]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label={i18n.t('app.close')}>✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Renders a dialog outside the React tree and resolves with its result. */
export function openDialog<T>(render: (done: (value: T | null) => void) => ReactNode): Promise<T | null> {
  return new Promise((resolve) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const done = (value: T | null) => {
      root.unmount();
      host.remove();
      resolve(value);
    };
    root.render(<I18nextProvider i18n={i18n}>{render(done)}</I18nextProvider>);
  });
}

function PromptBody({ title, label, initial, done }: { title: string; label: string; initial: string; done: (v: string | null) => void }) {
  const { t } = useTranslation();
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.select(); }, []);
  return (
    <Modal title={title} onClose={() => done(null)}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (value.trim()) done(value.trim()); }}>
        <label className="field"><span>{label}</span>
          <input ref={ref} autoFocus value={value} maxLength={200} onChange={(e) => setValue(e.target.value)} />
        </label>
        <div className="row end">
          <button type="button" className="btn secondary" onClick={() => done(null)}>{t('app.cancel')}</button>
          <button className="btn" disabled={!value.trim()}>{t('app.ok')}</button>
        </div>
      </form>
    </Modal>
  );
}

export const prompt = (title: string, label: string, initial = '') =>
  openDialog<string>((done) => <PromptBody title={title} label={label} initial={initial} done={done} />);

export function confirmDialog(text: string): Promise<boolean> {
  return openDialog<boolean>((done) => (
    <Modal title={i18n.t('app.name')} onClose={() => done(false)}>
      <p>{text}</p>
      <div className="row end">
        <button className="btn secondary" onClick={() => done(false)}>{i18n.t('app.cancel')}</button>
        <button className="btn danger" autoFocus onClick={() => done(true)}>{i18n.t('app.delete')}</button>
      </div>
    </Modal>
  )).then((v) => !!v);
}

const EMOJIS = (
  '📁 📂 🗂️ 📚 📖 📝 📌 📎 🔖 🏷️ ⭐ 🌟 ❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🔥 ✨ 💡 🎯 ✅ ☑️ ❗ ❓ ' +
  '🏠 🏢 🏫 🏥 🏦 🛒 🛍️ 💼 👔 💰 💳 🧾 📈 📊 📅 🗓️ ⏰ 📞 ✉️ 📧 💬 🗨️ 📣 📰 📺 📻 🎵 🎧 🎬 🎮 🕹️ 🎲 ' +
  '📷 🎨 🖌️ ✏️ 🖊️ 🧠 🔬 🧪 🔭 💻 🖥️ ⌨️ 🖱️ 📱 🔌 🔋 🛠️ 🔧 🔨 ⚙️ 🧰 🔒 🔑 🛡️ 🐛 🤖 👾 ☁️ 🌐 🗺️ 🧭 ' +
  '✈️ 🚗 🚲 🚆 🚀 ⛵ 🏖️ ⛰️ 🏕️ 🌍 🌲 🌸 🌻 🍀 🍎 🍕 🍔 🍰 ☕ 🍷 🍺 🍳 🥗 🏃 ⚽ 🏀 🎾 🏋️ 🧘 🎁 🎉 ' +
  '👶 👨‍👩‍👧 🐶 🐱 🐾 🦊 🐻 🐼 🦄 🐝 🦋 🐟 🌈 ☀️ 🌙 ❄️ ⚡ 💎 👑 🎓 🏆 🥇 📦 🗃️ 🗄️ 🧩 🪴 💊 🩺 ⚖️'
).split(' ');

function IconBody({ title, current, done }: { title: string; current: string | null; done: (v: { icon: string | null } | null) => void }) {
  const { t } = useTranslation();
  const [custom, setCustom] = useState(current ?? '');
  return (
    <Modal title={title} onClose={() => done(null)} wide>
      <div className="emoji-grid">
        {EMOJIS.map((e) => (
          <button key={e} className={`emoji-btn${e === current ? ' on' : ''}`} onClick={() => done({ icon: e })}>{e}</button>
        ))}
      </div>
      <form className="row" onSubmit={(e) => { e.preventDefault(); done({ icon: custom.trim() || null }); }}>
        <input className="grow" placeholder={t('icon.custom')} value={custom} maxLength={16} onChange={(e) => setCustom(e.target.value)} />
        <button className="btn">{t('app.ok')}</button>
        <button type="button" className="btn secondary" onClick={() => done({ icon: null })}>{t('icon.default')}</button>
      </form>
    </Modal>
  );
}

/** Emoji picker. Resolves with { icon } (null = default icon) or null when cancelled. */
export const pickIcon = (current: string | null) =>
  openDialog<{ icon: string | null }>((done) => <IconBody title={i18n.t('icon.title')} current={current} done={done} />);
