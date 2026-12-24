import React, { useEffect, useRef, useState } from 'react';
import { t, useLanguage, errorText, formatDateTime } from './i18n';
import { HeaderActions, Icon, StatusBadge } from './ui.jsx';

function Modal({ title, busy, close, children }) {
  const ref = useRef(null);
  useEffect(() => { const node = ref.current, opener = document.activeElement; node.showModal();
    return () => { node.close(); if (opener?.isConnected) opener.focus(); }; }, []);
  return <dialog ref={ref} className="role-modal account-modal" aria-label={title} aria-busy={busy}
    onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
    <h2>{title}</h2>{children}
  </dialog>;
}

export default function AccountManagement({ rows, roles, session, api, onSaved }) {
  useLanguage();
  const [page, setPage] = useState(0), [form, setForm] = useState(null), [deleting, setDeleting] = useState(null);
  const [pending, setPending] = useState(null), [password, setPassword] = useState('');
  const [error, setError] = useState(''), [confirmError, setConfirmError] = useState(''), [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false), lock = useRef(false);
  const size = 10, last = Math.max(0, Math.ceil(rows.length / size) - 1), current = Math.min(page, last);
  const admin = session.role === 'Admin';
  useEffect(() => { if (page > last) setPage(last); }, [page, last]);
  const cancelPassword = () => { setPending(null); setPassword(''); setConfirmError(''); };
  const confirm = (method, data) => { setConfirmError(''); setPassword(''); setPending({ method, data }); };
  const edit = row => { setError(''); setNotice(''); setForm(row ? { ...row, role: row.role_names?.[0] || '', password: '' }
    : { username: '', email: '', password: '', role: roles.find(r => r.business_role === 'Storekeeper')?.name || roles[0]?.name || '', is_active: true }); };
  async function save(e) {
    e.preventDefault(); setError('');
    if (!form.username.trim()) return setError('Username is required.');
    if (rows.some(r => r.id !== form.id && r.username.toLowerCase() === form.username.trim().toLowerCase())) return setError('Username already exists.');
    if (form.email && rows.some(r => r.id !== form.id && r.email?.toLowerCase() === form.email.trim().toLowerCase())) return setError('Email already exists.');
    const data = { username: form.username.trim(), email: form.email.trim(), role: form.role, is_active: form.is_active };
    if (form.password) data.password = form.password;
    if (form.id) data.id = form.id;
    if (lock.current) return;
    lock.current = true; setBusy(true);
    try {
      await api('users?validate=1', form.id ? 'PATCH' : 'POST', data);
      confirm(form.id ? 'PATCH' : 'POST', data);
    } catch (e) { setError(e); }
    finally { lock.current = false; setBusy(false); }
  }
  async function execute(e) {
    e.preventDefault(); if (lock.current) return;
    lock.current = true; setBusy(true); setConfirmError('');
    try {
      const result = await api('users', pending.method, { ...pending.data, admin_password: password });
      const saved = pending.method === 'DELETE' ? null : { ...pending.data, id: result.id, role_names: [pending.data.role],
        role: roles.find(r => r.name === pending.data.role)?.business_role };
      if (saved) delete saved.password;
      onSaved(result.id, saved);
      setForm(null); setDeleting(null); cancelPassword(); setNotice('Account changes saved successfully.');
      window.dispatchEvent(new Event('server-permissions-changed'));
    } catch (e) { setConfirmError(e); setPassword(''); }
    finally { lock.current = false; setBusy(false); }
  }
  const action = pending?.method === 'DELETE' ? t('Delete account') : pending?.method === 'POST' ? t('Create account') : t('Update account');
  return <section className="account-management">
    {admin && <HeaderActions><button onClick={() => edit(null)}><Icon name="plus" />{t('Add user')}</button></HeaderActions>}
    {notice && <p className="notice" role="status">{t(notice)}</p>}
    <div className="account-table"><table><thead><tr>{['No.', 'Username', 'Email', 'Roles', 'Status', 'Last login', ...(admin ? ['Actions'] : [])].map(h => <th key={h} scope="col" className={h === 'No.' ? 'numeric-cell' : undefined}>{t(h)}</th>)}</tr></thead>
      <tbody>{rows.slice(current * size, (current + 1) * size).map((row, i) => <tr key={row.id}>
        <td className="numeric-cell">{current * size + i + 1}</td><td>{row.username}</td><td>{row.email || '—'}</td><td>{row.role_names?.join(', ') || '—'}</td>
        <td><StatusBadge className="account-status" value={row.is_active ? 'Active' : 'Inactive'} /></td><td>{formatDateTime(row.last_login)}</td>
        {admin && <td><div className="account-actions"><button className="secondary" onClick={() => edit(row)}><Icon name="edit" />{t('Edit')}</button>
          <button className="secondary delete-action" onClick={() => { setDeleting(row); setNotice(''); }}><Icon name="trash" />{t('Delete')}</button></div></td>}
      </tr>)}</tbody></table></div>
    {last > 0 && <div className="account-pagination"><button className="secondary" disabled={current === 0} onClick={() => setPage(current - 1)}>{t('Previous')}</button>
      <span>{t('Page')} {current + 1} / {last + 1}</span><button className="secondary" disabled={current === last} onClick={() => setPage(current + 1)}>{t('Next')}</button></div>}
    {form && <Modal title={t(form.id ? 'Update account' : 'Create account')} close={() => setForm(null)} busy={busy}>
      <form onSubmit={save}><fieldset disabled={busy || !!pending}>
        {['username', 'email', 'password'].map(name => <label key={name}>{t(name === 'username' ? 'Username' : name === 'email' ? 'Email' : form.id ? 'New password (leave blank to keep)' : 'Password')}
          <input name={name} type={name === 'username' ? 'text' : name} value={form[name] || ''} maxLength={name === 'username' ? 150 : name === 'email' ? 254 : undefined}
            required={name === 'username' || (name === 'password' && !form.id)} autoComplete={name === 'password' ? 'new-password' : 'off'}
            pattern={name === 'username' ? '[\\p{L}\\p{N}_@.+\\-]+' : undefined}
            onChange={e => setForm({ ...form, [name]: e.target.value })} /></label>)}
        <label>{t('Roles')}<select required value={form.role} onChange={e => setForm({ ...form, role: e.target.value })}>
          <option value="">{t('Choose role')}</option>{roles.map(r => <option key={r.id} value={r.name}>{r.name}</option>)}</select></label>
        <label><input type="checkbox" checked={form.is_active} onChange={e => setForm({ ...form, is_active: e.target.checked })} />{t('Active')}</label>
        {error && <p className="error" role="alert">{errorText(error)}</p>}
        <div className="account-actions"><button type="button" className="secondary" onClick={() => setForm(null)}>{t('Cancel')}</button><button type="submit" className="success-action">{t('Save')}</button></div>
      </fieldset></form>
    </Modal>}
    {deleting && !pending && <Modal title={t('Delete account')} close={() => setDeleting(null)}>
      <p>{t('Confirm deletion of account')}: <strong>{deleting.username}</strong>?</p>
      <div className="account-actions"><button className="secondary" onClick={() => setDeleting(null)}>{t('Cancel')}</button>
        <button className="secondary delete-action" onClick={() => confirm('DELETE', { id: deleting.id, username: deleting.username })}>{t('Confirm deletion')}</button></div>
    </Modal>}
    {pending && <Modal title={t('Confirm with Admin password')} busy={busy} close={cancelPassword}>
      <p>{action}: <strong>{pending.data.username}</strong></p><p>{t('Enter the password of the Admin currently signed in.')}</p>
      <form onSubmit={execute}><label>{t('Admin password')}<input autoFocus required type="password" autoComplete="current-password" value={password} disabled={busy} onChange={e => setPassword(e.target.value)} /></label>
        {confirmError && <p className="error" role="alert">{errorText(confirmError)}</p>}
        <div className="account-actions"><button type="button" className="secondary" disabled={busy} onClick={cancelPassword}>{t('Cancel')}</button>
          <button className={pending.method === 'DELETE' ? 'secondary delete-action' : 'success-action'} disabled={busy}>{t(busy ? 'Processing…' : 'Confirm')}</button></div>
      </form>
    </Modal>}
  </section>;
}
