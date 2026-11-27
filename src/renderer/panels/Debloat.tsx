import { useEffect, useMemo, useState } from 'react'
import { Search, RefreshCw, Trash2, Sparkles, ShieldAlert, CheckSquare2, RotateCcw, History } from 'lucide-react'
import type { UwpPackage, RemovedPackage } from '../../../shared/types'
import type { Notify } from '../App'

interface Props { notify: Notify }

export default function Debloat({ notify }: Props) {
  const [packages, setPackages] = useState<UwpPackage[]>([])
  const [removed, setRemoved] = useState<RemovedPackage[]>([])
  const [restoring, setRestoring] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [cleaning, setCleaning] = useState(false)
  const [allUsers, setAllUsers] = useState(false)
  const [protectedList, setProtectedList] = useState<string[]>([])
  const [whitelistDraft, setWhitelistDraft] = useState('')

  const load = async (scope?: boolean) => {
    setLoading(true)
    try {
      const [installed, history, protectedNames] = await Promise.all([
        window.api.debloat.listPackages(scope ?? allUsers),
        window.api.debloat.listRemoved(),
        window.api.debloat.getProtected()
      ])
      setPackages(installed)
      setRemoved(history)
      setProtectedList(protectedNames)
      setWhitelistDraft(protectedNames.join('\n'))
    } catch (error) {
      notify(`Falha ao listar pacotes: ${String(error)}`, 'error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load() }, [])

  const visible = useMemo(() => packages.filter((p) =>
    `${p.name} ${p.displayName}`.toLowerCase().includes(query.toLowerCase())
  ), [packages, query])

  const removeSelected = async () => {
    if (!selected.size) { notify('Selecione pacotes para remover.', 'error'); return }
    if (!window.confirm(`Remover ${selected.size} pacote(s) UWP${allUsers ? ' para TODOS os usuários' : ''}?\n\n${[...selected].join('\n')}\n\nEssa ação pode exigir UAC e afetar contas novas.`)) return
    setLoading(true)
    try {
      const result = await window.api.debloat.removePackages([...selected], allUsers)
      if (result.success) {
        notify('Pacotes removidos.', 'success')
        setSelected(new Set())
      } else notify(result.stderr || 'Falha ao remover pacotes.', 'error')
    } finally {
      setLoading(false)
      await load()
    }
  }

  const restore = async (entry: RemovedPackage) => {
    if (!window.confirm(`Tentar re-registrar "${entry.name}"?\n\nO app usa o AppxManifest.xml original. Se os arquivos do pacote não existirem mais, será necessário reinstalar pela Microsoft Store.`)) return
    setRestoring(entry.name)
    try {
      const result = await window.api.debloat.restorePackages([entry.name])
      notify(result.success ? result.stdout || 'Pacote restaurado.' : (result.stderr || 'Falha ao restaurar.'),
        result.success ? 'success' : 'error')
    } finally {
      setRestoring(null)
      await load()
    }
  }

  const forget = async (entry: RemovedPackage) => {
    setRemoved(await window.api.debloat.forgetRemoved(entry.name))
    notify('Entrada removida do histórico.', 'success')
  }

  const saveWhitelist = async () => {
    const names = whitelistDraft.split(/[\r\n,;]+/).map((n) => n.trim()).filter(Boolean)
    const next = await window.api.debloat.setProtected(names)
    setProtectedList(next)
    setWhitelistDraft(next.join('\n'))
    notify(`Lista de proteção salva com ${next.length} pacote(s).`, 'success')
    await load()
  }

  const clean = async () => {
    if (!window.confirm('Limpar arquivos temporários do Windows e do navegador de sistema?')) return
    setCleaning(true)
    try {
      const result = await window.api.debloat.cleanTemp()
      notify(result.success ? result.stdout || 'Limpeza concluída.' : (result.stderr || 'Falha na limpeza.'),
        result.success ? 'success' : 'error')
    } finally {
      setCleaning(false)
    }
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
          <button className="btn primary" disabled={cleaning} onClick={() => void clean()}>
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
            onChange={(e) => setWhitelistDraft(e.target.value)}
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
          <button className="btn ghost" disabled={loading} onClick={() => void load()}>
            <RefreshCw size={15} className={loading ? 'spin' : ''} /> Recarregar
          </button>
        </div>
        <div className="filter-row compact">
          <div className="search-box">
            <Search size={16} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar aplicativo…" />
          </div>
          <div className="bulk-actions">
            <label className="toggle-label">
              <input type="checkbox" checked={allUsers} onChange={(e) => {
                const next = e.target.checked
                setAllUsers(next)
                void load(next)
              }} />
              <span>Incluir todos os usuários</span>
            </label>
            <span className="muted">{selected.size} selecionado(s)</span>
            <button className="btn danger" disabled={loading || !selected.size} onClick={() => void removeSelected()}>
              <Trash2 size={15} /> Remover selecionados
            </button>
          </div>
        </div>
        <div className="package-grid">
          {visible.length === 0 && <p className="empty">{loading ? 'Carregando…' : 'Nenhum pacote encontrado.'}</p>}
          {visible.map((pkg) => (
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
                {pkg.scope === 'allUsers' && <span className="badge reboot">todos os usuários</span>}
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
        {removed.length === 0 && <p className="empty">Nenhuma remoção registrada.</p>}
        {removed.map((entry) => (
          <div className="setting-row" key={entry.packageFullName}>
            <div className="setting-icon"><RotateCcw size={17} /></div>
            <div className="setting-text">
              <strong>{entry.name}</strong>
              <span>
                {entry.scope === 'allUsers' && <span className="badge reboot">todos os usuários</span>}
                {entry.publisher} • removido em {new Date(entry.removedAt).toLocaleString('pt-BR')}
              </span>
            </div>
            <div className="bulk-actions">
              <button className="btn secondary small" disabled={!!restoring} onClick={() => void restore(entry)}>
                <RotateCcw size={13} /> {restoring === entry.name ? 'Restaurando…' : 'Restaurar'}
              </button>
              <button className="btn ghost small" disabled={!!restoring} onClick={() => void forget(entry)}>Esquecer</button>
            </div>
          </div>
        ))}
      </section>
    </div>
  )
}
