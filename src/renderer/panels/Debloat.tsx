import { useCallback, useEffect, useMemo, useState } from 'react'
import { Search, RefreshCw, Trash2, Sparkles, ShieldAlert, CheckSquare2, RotateCcw, History } from 'lucide-react'
import type { UwpPackage, RemovedPackage } from '../../../shared/types'
import type { Notify } from '../App'
import ConfirmDialog from '../components/ConfirmDialog'
import type { ConfirmOptions } from '../components/ConfirmDialog'
import { LoadError, LoadingNotice } from '../components/LoadState'
import { errorText } from '../format'

interface Props { notify: Notify }

export default function Debloat({ notify }: Props) {
  const [packages, setPackages] = useState<UwpPackage[]>([])
  const [removed, setRemoved] = useState<RemovedPackage[]>([])
  const [restoring, setRestoring] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [initialLoading, setInitialLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [cleaning, setCleaning] = useState(false)
  const [allUsers, setAllUsers] = useState(false)
  const [protectedList, setProtectedList] = useState<string[]>([])
  const [whitelistDraft, setWhitelistDraft] = useState('')
  const [confirm, setConfirm] = useState<ConfirmOptions | null>(null)

  const load = useCallback(async (scope: boolean, initial = false) => {
    if (initial) setInitialLoading(true)
    setLoading(true)
    try {
      const [installed, history, protectedNames] = await Promise.all([
        window.api.debloat.listPackages(scope),
        window.api.debloat.listRemoved(),
        window.api.debloat.getProtected()
      ])
      setPackages(installed)
      setRemoved(history)
      setProtectedList(protectedNames)
      setWhitelistDraft(protectedNames.join('\n'))
      setLoadError(null)
    } catch (error) {
      setLoadError(errorText(error))
      notify(`Falha ao listar pacotes: ${errorText(error)}`, 'error')
    } finally {
      setLoading(false)
      if (initial) setInitialLoading(false)
    }
  }, [notify])

  useEffect(() => { void load(allUsers, true) }, [load, allUsers])

  const visible = useMemo(() => packages.filter((pkg) =>
    `${pkg.name} ${pkg.displayName}`.toLowerCase().includes(query.toLowerCase())
  ), [packages, query])

  const removeSelected = () => {
    if (!selected.size) { notify('Selecione pacotes para remover.', 'error'); return }
    const names = [...selected]
    setConfirm({
      title: `Remover ${names.length} pacote(s)?`,
      description: `Os aplicativos serão desinstalados ${allUsers ? 'para TODAS as contas deste computador' : 'da conta atual'}. A ação pode exigir UAC e, no caso de todas as contas, também afeta usuários criados depois.`,
      details: names.map((name) => `• ${name}`),
      confirmLabel: 'Remover pacotes',
      danger: true,
      onConfirm: async () => {
        setLoading(true)
        try {
          const result = await window.api.debloat.removePackages(names, allUsers)
          if (result.success) {
            notify('Pacotes removidos.', 'success')
            setSelected(new Set())
          } else notify(result.stderr || 'Falha ao remover pacotes.', 'error')
        } catch (error) {
          notify(`Falha ao remover pacotes: ${errorText(error)}`, 'error')
        } finally {
          setLoading(false)
          await load(allUsers)
        }
      }
    })
  }

  const restore = (entry: RemovedPackage) => {
    setConfirm({
      title: `Restaurar "${entry.name}"?`,
      description: 'O app tentará re-registrar o pacote usando o AppxManifest.xml original. Se os arquivos do pacote não existirem mais, será necessário reinstalar pela Microsoft Store.',
      details: [`Pacote: ${entry.packageFullName}`, `Removido em: ${new Date(entry.removedAt).toLocaleString('pt-BR')}`],
      confirmLabel: 'Tentar restaurar',
      onConfirm: async () => {
        setRestoring(entry.name)
        try {
          const result = await window.api.debloat.restorePackages([entry.name])
          notify(result.success
            ? result.stdout || 'Pacote restaurado.'
            : (result.stderr || 'Falha ao restaurar.'),
          result.success ? 'success' : 'error')
        } catch (error) {
          notify(`Falha ao restaurar: ${errorText(error)}`, 'error')
        } finally {
          setRestoring(null)
          await load(allUsers)
        }
      }
    })
  }

  const forget = (entry: RemovedPackage) => {
    setConfirm({
      title: `Esquecer a remoção de "${entry.name}"?`,
      description: 'A entrada sai do histórico de remoções reversíveis. O pacote continua removido do Windows e deixará de aparecer nesta lista para re-registro pelo app.',
      details: [`Pacote: ${entry.packageFullName}`],
      confirmLabel: 'Esquecer remoção',
      danger: true,
      onConfirm: async () => {
        try {
          setRemoved(await window.api.debloat.forgetRemoved(entry.name))
          notify('Entrada removida do histórico.', 'success')
        } catch (error) {
          notify(`Falha ao esquecer remoção: ${errorText(error)}`, 'error')
        }
      }
    })
  }

  const saveWhitelist = async () => {
    const names = whitelistDraft.split(/[\r\n,;]+/).map((name) => name.trim()).filter(Boolean)
    try {
      const next = await window.api.debloat.setProtected(names)
      setProtectedList(next)
      setWhitelistDraft(next.join('\n'))
      notify(`Lista de proteção salva com ${next.length} pacote(s).`, 'success')
      await load(allUsers)
    } catch (error) {
      notify(`Falha ao salvar lista de proteção: ${errorText(error)}`, 'error')
    }
  }

  const clean = () => {
    setConfirm({
      title: 'Limpar arquivos temporários?',
      description: 'Arquivos de %TEMP%, C:\\Windows\\Temp, cache de atualização e o cache DNS serão apagados. Isso não pode ser desfeito; alguns aplicativos podem demorar mais na próxima abertura.',
      confirmLabel: 'Limpar agora',
      danger: true,
      onConfirm: async () => {
        setCleaning(true)
        try {
          const result = await window.api.debloat.cleanTemp()
          notify(result.success
            ? result.stdout || 'Limpeza concluída.'
            : (result.stderr || 'Falha na limpeza.'),
          result.success ? 'success' : 'error')
        } catch (error) {
          notify(`Falha na limpeza: ${errorText(error)}`, 'error')
        } finally {
          setCleaning(false)
        }
      }
    })
  }

  return (
    <div className="stack">
      <div className="two-col">
        <section className="panel action-card">
          <div className="action-icon"><Sparkles size={22} /></div>
          <div>
            <h2>Limpeza de temporários</h2>
            <p>Remove arquivos de %TEMP%, C:\Windows\Temp, cache de atualização e limpa o DNS.</p>
          </div>
          <button className="btn primary" disabled={cleaning} onClick={clean}>
            {cleaning ? 'Limpando…' : 'Limpar agora'}
          </button>
        </section>
        <section className="panel action-card">
          <div className="action-icon warn"><ShieldAlert size={22} /></div>
          <div>
            <h2>Proteção de pacotes</h2>
            <p>{protectedList.length} pacote(s) protegidos. Adicione um nome por linha para impedir a remoção acidental.</p>
          </div>
          <span className="badge on"><CheckSquare2 size={12} /> ativo</span>
        </section>
        <section className="panel wide-panel">
          <div className="panel-head"><h2><ShieldAlert size={16} /> Lista de proteção editável</h2></div>
          <textarea
            className="whitelist-input"
            value={whitelistDraft}
            onChange={(event) => setWhitelistDraft(event.target.value)}
            rows={5}
            placeholder="Microsoft.WindowsStore&#10;Microsoft.WindowsTerminal"
          />
          <div className="bulk-actions">
            <button className="btn secondary" onClick={() => void saveWhitelist()}>Salvar lista de proteção</button>
            <span className="muted">Nomes de pacotes protegidos nunca aparecem para remoção.</span>
          </div>
        </section>
      </div>

      <section className="panel">
        <div className="panel-head">
          <h2><Trash2 size={17} /> Aplicativos UWP</h2>
          <button className="btn ghost" disabled={loading} onClick={() => void load(allUsers)}>
            <RefreshCw size={15} className={loading ? 'spin' : ''} /> Recarregar
          </button>
        </div>
        <div className="filter-row compact">
          <div className="search-box">
            <Search size={16} />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Buscar aplicativo…" />
          </div>
          <div className="bulk-actions">
            <label className="toggle-label">
              <input type="checkbox" checked={allUsers} onChange={(event) => setAllUsers(event.target.checked)} />
              <span>Incluir todos os usuários</span>
            </label>
            <span className="muted">{selected.size} selecionado(s)</span>
            <button className="btn danger" disabled={loading || !selected.size} onClick={removeSelected}>
              <Trash2 size={15} /> Remover selecionados
            </button>
          </div>
        </div>

        {initialLoading && <LoadingNotice label="Carregando aplicativos instalados…" />}
        <LoadError error={loadError} label="os aplicativos" onRetry={() => void load(allUsers, true)} />

        <div className="package-grid">
          {!initialLoading && !loadError && visible.length === 0 && (
            <p className="empty">Nenhum pacote encontrado.</p>
          )}
          {!loadError && visible.map((pkg) => (
            <label key={pkg.name} className={`package-card ${selected.has(pkg.name) ? 'selected' : ''}`}>
              <input
                type="checkbox"
                checked={selected.has(pkg.name)}
                onChange={() => setSelected((prev) => {
                  const next = new Set(prev)
                  if (next.has(pkg.name)) next.delete(pkg.name)
                  else next.add(pkg.name)
                  return next
                })}
              />
              <div>
                <strong>{pkg.displayName}</strong>
                {pkg.scope === 'allUsers' && <span className="badge reboot">todas as contas</span>}
                <small>{pkg.name}</small>
                <span>{pkg.publisher}</span>
              </div>
            </label>
          ))}
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><h2><History size={17} /> Remoções reversíveis</h2><span className="muted">{removed.length} registro(s)</span></div>
        <p className="hint">O re-registro depende dos arquivos originais do pacote em WindowsApps. Se falhar, reinstale o aplicativo pela Microsoft Store.</p>
        {initialLoading && <LoadingNotice label="Carregando remoções registradas…" />}
        {!initialLoading && !loadError && removed.length === 0 && <p className="empty">Nenhuma remoção registrada.</p>}
        {!loadError && removed.map((entry) => (
          <div className="setting-row" key={entry.packageFullName}>
            <div className="setting-icon"><RotateCcw size={17} /></div>
            <div className="setting-text">
              <strong>{entry.name}</strong>
              <span>
                {entry.scope === 'allUsers' && <span className="badge reboot">todas as contas</span>}
                {entry.publisher} • removido em {new Date(entry.removedAt).toLocaleString('pt-BR')}
              </span>
            </div>
            <div className="bulk-actions">
              <button className="btn secondary small" disabled={!!restoring} onClick={() => restore(entry)}>
                <RotateCcw size={13} /> {restoring === entry.name ? 'Restaurando…' : 'Restaurar'}
              </button>
              <button className="btn ghost small" disabled={!!restoring} onClick={() => forget(entry)}>Esquecer</button>
            </div>
          </div>
        ))}
      </section>

      <ConfirmDialog options={confirm} onClose={() => setConfirm(null)} />
    </div>
  )
}
