import { useEffect, useState } from 'react'
import {
  Archive, Plus, RotateCcw, Trash2, RefreshCw, Database,
  CalendarDays, HardDrive, ShieldCheck
} from 'lucide-react'
import type { BackupRecord } from '../../../shared/types'
import type { Notify } from '../App'

interface Props { notify: Notify }

export default function Backups({ notify }: Props) {
  const [backups, setBackups] = useState<BackupRecord[]>([])
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)

  const load = async () => {
    try {
      setBackups(await window.api.backup.list())
    } catch (error) {
      notify(`Falha ao listar backups: ${String(error)}`, 'error')
    }
  }

  useEffect(() => {
    void load()
    const off = window.api.onBackupCreated((record) => {
      setBackups((prev) => [record, ...prev.filter((b) => b.id !== record.id)].slice(0, 40))
      notify('Backup automático criado antes de aplicar tweak(s) sensível(is).', 'success')
    })
    return () => off()
  }, [notify])

  const create = async () => {
    setBusy(true)
    try {
      const record = await window.api.backup.create(name)
      notify(`Backup criado: ${record.name}`, 'success')
      setName('')
      await load()
    } catch (error) {
      notify(`Falha ao criar backup: ${String(error)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  const restore = async (record: BackupRecord) => {
    if (!window.confirm(`Restaurar "${record.name}"?\n\nIsso reaplica as configurações salvas no backup.`)) return
    setBusy(true)
    try {
      const results = await window.api.backup.restore(record.id)
      const failed = results.filter((r) => !r.success)
      notify(failed.length ? `${failed.length} falha(s) na restauração.` : 'Backup restaurado com sucesso.',
        failed.length ? 'error' : 'success')
    } finally {
      setBusy(false)
    }
  }

  const verify = async (record: BackupRecord) => {
    setBusy(true)
    try {
      const result = await window.api.backup.verify(record.id)
      await load()
      notify(result.ok
        ? `Backup íntegro: ${record.name}`
        : `Problemas em ${record.name}: ${result.issues.join('; ')}`, result.ok ? 'success' : 'error')
    } catch (error) {
      notify(`Falha ao verificar: ${String(error)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  const remove = async (record: BackupRecord) => {
    if (!window.confirm(`Excluir o backup "${record.name}"?`)) return
    setBackups(await window.api.backup.remove(record.id))
    notify('Backup removido.', 'success')
  }

  const totalSize = backups.reduce((sum, b) => sum + b.size, 0)

  return (
    <div className="stack">
      <section className="toolbar">
        <div className="toolbar-text">
          <strong>{backups.length} backup(s) salvo(s)</strong>
          <span>{(totalSize / 1024).toFixed(1)} KB de configurações exportadas</span>
        </div>
        <button className="btn ghost" onClick={() => void load()}><RefreshCw size={15} /> Atualizar</button>
      </section>

      <section className="panel">
        <div className="panel-head"><h2><Plus size={17} /> Criar backup</h2></div>
        <p className="hint">
          Exporta chaves HKCU/HKLM, estado de serviços, plano de energia, hibernação, USB e TCP.
          Backups automáticos são criados antes de aplicar tweaks com impacto alto ou que exigem admin.
        </p>
        <div className="inline-form">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Nome do backup (opcional)" />
          <button className="btn primary" disabled={busy} onClick={() => void create()}>
            <Archive size={15} /> {busy ? 'Criando…' : 'Criar backup'}
          </button>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><h2><Database size={17} /> Backups existentes</h2></div>
        {backups.length === 0 && <p className="empty">Nenhum backup criado ainda.</p>}
        <div className="backup-list">
          {backups.map((record) => (
            <div className="backup-row" key={record.id}>
              <div className="backup-icon"><Archive size={19} /></div>
              <div className="backup-main">
                <strong>
                  {record.name}
                  <span className={`badge ${record.kind === 'auto' ? 'reboot' : ''}`}>
                    {record.kind === 'auto' ? 'automático' : 'manual'}
                  </span>
                  {record.integrity === 'ok' && <span className="badge on">íntegro</span>}
                  {record.integrity === 'issues' && <span className="badge impact-high">integridade comprometida</span>}
                </strong>
                <span><CalendarDays size={12} /> {new Date(record.createdAt).toLocaleString('pt-BR')}</span>
                <span><HardDrive size={12} /> {record.files.length} arquivo(s) • {(record.size / 1024).toFixed(1)} KB</span>
                {record.system && (
                  <span>
                    <Database size={12} /> {record.system.services.length} serviço(s)
                    {record.system.powerScheme ? ` • plano ${record.system.powerScheme.slice(0, 8)}` : ''}
                    {record.system.tcpAutotuning ? ` • TCP ${record.system.tcpAutotuning}` : ''}
                  </span>
                )}
              </div>
              <button className="btn ghost small" disabled={busy} onClick={() => void verify(record)}>
                <ShieldCheck size={14} /> Verificar
              </button>
              <button className="btn secondary small" disabled={busy} onClick={() => void restore(record)}>
                <RotateCcw size={14} /> Restaurar
              </button>
              <button className="btn ghost small danger-text" onClick={() => void remove(record)}>
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}
