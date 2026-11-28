import { useCallback, useEffect, useState } from 'react'
import {
  Archive, Plus, RotateCcw, Trash2, RefreshCw, Database,
  CalendarDays, HardDrive, ShieldCheck
} from 'lucide-react'
import type { BackupRecord } from '../../../shared/types'
import type { Notify } from '../App'
import ConfirmDialog from '../components/ConfirmDialog'
import type { ConfirmOptions } from '../components/ConfirmDialog'
import { LoadError, LoadingNotice } from '../components/LoadState'
import { errorText, formatBytes, formatClock } from '../format'

interface Props { notify: Notify }

export default function Backups({ notify }: Props) {
  const [backups, setBackups] = useState<BackupRecord[]>([])
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [initialLoading, setInitialLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<ConfirmOptions | null>(null)

  const load = useCallback(async (initial = false) => {
    if (initial) setInitialLoading(true)
    try {
      setBackups(await window.api.backup.list())
      setLoadError(null)
    } catch (error) {
      setLoadError(errorText(error))
      notify(`Falha ao listar backups: ${errorText(error)}`, 'error')
    } finally {
      if (initial) setInitialLoading(false)
    }
  }, [notify])

  useEffect(() => {
    void load(true)
    const off = window.api.onBackupCreated((record) => {
      setBackups((prev) => [record, ...prev.filter((backup) => backup.id !== record.id)].slice(0, 40))
      setLoadError(null)
      if (record.kind === 'auto') {
        notify('Backup automático criado antes de aplicar tweak(s) sensível(is).', 'success')
      }
    })
    return () => off()
  }, [load, notify])

  const create = async () => {
    setBusy(true)
    try {
      const record = await window.api.backup.create(name)
      notify(`Backup criado: ${record.name}`, 'success')
      setName('')
      await load()
    } catch (error) {
      notify(`Falha ao criar backup: ${errorText(error)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  const askRestore = (record: BackupRecord) => {
    setConfirm({
      title: `Restaurar "${record.name}"?`,
      description: 'As configurações salvas no backup serão reaplicadas neste computador, substituindo o estado atual de registry, serviços, energia e rede. O restauração não cria outro backup automático.',
      details: [
        `Criado em: ${new Date(record.createdAt).toLocaleString('pt-BR')}`,
        `${record.files.length} arquivo(s) • ${formatBytes(record.size)}`
      ],
      confirmLabel: 'Restaurar backup',
      onConfirm: async () => {
        setBusy(true)
        try {
          const results = await window.api.backup.restore(record.id)
          const failures = results.filter((result) => !result.success)
          const message = failures.map((result) => result.stderr?.trim()).find(Boolean)
          notify(message || (failures.length
            ? `${failures.length} falha(s) na restauração.`
            : 'Backup restaurado com sucesso.'),
          failures.length ? 'error' : 'success')
        } catch (error) {
          notify(`Falha ao restaurar backup: ${errorText(error)}`, 'error')
        } finally {
          setBusy(false)
        }
      }
    })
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
      notify(`Falha ao verificar: ${errorText(error)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  const askRemove = (record: BackupRecord) => {
    setConfirm({
      title: `Excluir o backup "${record.name}"?`,
      description: 'Os arquivos desse backup serão apagados do computador e não poderão ser usados para restaurar o sistema depois. Os tweaks atualmente aplicados não são alterados.',
      details: [
        `Criado em: ${new Date(record.createdAt).toLocaleString('pt-BR')}`,
        `${record.files.length} arquivo(s) • ${formatBytes(record.size)}`
      ],
      confirmLabel: 'Excluir backup',
      danger: true,
      onConfirm: async () => {
        try {
          setBackups(await window.api.backup.remove(record.id))
          notify('Backup removido.', 'success')
        } catch (error) {
          notify(`Falha ao remover backup: ${errorText(error)}`, 'error')
        }
      }
    })
  }

  const totalSize = backups.reduce((sum, backup) => sum + backup.size, 0)

  return (
    <div className="stack">
      <section className="toolbar">
        <div className="toolbar-text">
          <strong>{loadError ? '—' : backups.length} backup(s) salvo(s)</strong>
          <span>{loadError ? 'tamanho indisponível' : `${formatBytes(totalSize)} de configurações exportadas`}</span>
        </div>
        <button className="btn ghost" disabled={initialLoading} onClick={() => void load()}>
          <RefreshCw size={15} /> Atualizar
        </button>
      </section>

      {initialLoading && <LoadingNotice label="Carregando backups…" />}
      <LoadError error={loadError} label="os backups" onRetry={() => void load(true)} />

      <section className="panel">
        <div className="panel-head"><h2><Plus size={17} /> Criar backup</h2></div>
        <p className="hint">
          Exporta chaves HKCU/HKLM, estado de serviços, plano de energia, hibernação, USB e TCP.
          Backups automáticos são criados antes de aplicar tweaks com impacto alto ou que exigem admin.
        </p>
        <div className="inline-form">
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Nome do backup (opcional)" />
          <button className="btn primary" disabled={busy} onClick={() => void create()}>
            <Archive size={15} /> {busy ? 'Criando…' : 'Criar backup'}
          </button>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><h2><Database size={17} /> Backups existentes</h2></div>
        {initialLoading && <LoadingNotice label="Carregando lista de backups…" />}
        {!loadError && !initialLoading && backups.length === 0 && <p className="empty">Nenhum backup criado ainda.</p>}
        <div className="backup-list">
          {!loadError && backups.map((record) => (
            <div className="backup-row" key={record.id}>
              <div className="backup-icon"><Archive size={19} /></div>
              <div className="backup-main">
                <strong>
                  {record.name}
                  <span className={`badge ${record.kind === 'auto' ? 'reboot' : ''}`}>
                    {record.kind === 'auto' ? 'automático' : 'manual'}
                  </span>
                  {record.integrity === 'ok' && <span className="badge on">íntegro</span>}
                  {record.integrity === 'issues'
                    ? <span className="badge impact-high">integridade comprometida</span>
                    : <span className="badge off">não verificado</span>}
                </strong>
                <span><CalendarDays size={12} /> {new Date(record.createdAt).toLocaleString('pt-BR')} • criado às {formatClock(record.createdAt)}</span>
                <span><HardDrive size={12} /> {record.files.length} arquivo(s) • {formatBytes(record.size)}</span>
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
              <button className="btn secondary small" disabled={busy} onClick={() => askRestore(record)}>
                <RotateCcw size={14} /> Restaurar
              </button>
              <button className="btn ghost small danger-text" onClick={() => askRemove(record)}>
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </div>
      </section>

      <ConfirmDialog options={confirm} onClose={() => setConfirm(null)} />
    </div>
  )
}
