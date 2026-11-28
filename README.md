# Nexus Optimizer

Aplicativo Windows de otimização de PC, **reimplementado do zero** em Electron + React.
Não contém código, nomes, assets, backend, autenticação ou telemetria do app original analisado.
Funciona **localmente**: sem login, sem analytics, sem telemetria e sem hardware ID. A única chamada de rede é uma consulta `GET` ao GitHub para verificar se existe versão mais nova.

## Status

`v0.5.11` — **111 tweaks**, presets e histórico com undo, rollback automático, verificação de backup, monitoramento SMART/bateria, watchdog persistente opt-in, overlay de jogo, debloat para todos os usuários, modo portátil, **atualização automática que instala em silêncio e reinicia o app sozinha**, interface reformulada e **inicialização/CPU/RAM otimizados** (checks em lote, caches de hardware/SMART/bateria, watchdog filtrado e overlay inativo quando invisível).

A 0.5.11 usa ETag/304 nas consultas ao GitHub (menos requisições e menos risco de rate limit), passa a verificar o LSO pelo cmdlet do Windows em todas as placas ativas — sem depender de texto localizado — e documenta a limitação do `reg import` no restore. Também adiciona 11 testes unitários e um workflow de CI que roda `typecheck` e `npm test` em cada push/PR; um desses testes reproduz o redirect real dos assets e teria pego o bug da 0.5.9. A 0.5.10 corrigiu esse redirect e o retorno de "Atualizar agora". A 0.5.9 corrigiu os tweaks `net-lso` e `visual-aero-peek`, trocou a checagem de registro por comparação exata, passou a exigir digest SHA256/cabeçalho PE, a não fechar o app se o agendador falhar e a preservar estados/valores originais em rollback. A interface ganhou confirmações para ações destrutivas, toasts acessíveis, cartão de atualização e sincronização de estados após desfazer.

| Módulo | O que faz |
| --- | --- |
| Visão geral | CPU, GPU, RAM, discos, adaptadores de rede, temperaturas, atualização a cada 15 s |
| Tweaks | **111 ajustes** em 11 categorias; estado real, filtros, **simulação (dry-run)**, **pós-verificação**, **diff antes/depois**, detecção de conflitos e **rollback** em falha parcial |
| Presets | 5 perfis nativos (Desempenho, Privacidade, Jogos, Equilibrado, Mínimo), presets personalizados, favoritos, export/import e **histórico com desfazer em um clique** |
| Limpeza | Remove pacotes UWP (usuário atual **ou todos os usuários**) com lista de proteção editável e manifesto local para **tentar restaurar**; limpa temporários e DNS |
| Game Mode | Perfis por executável **ou título da janela**, watchdog aplica/reverte automaticamente, **modo persistente opt-in**, overlay de FPS/temperatura e export/import de perfis |
| Hardware | Inventário, sensores via WMI/Libre/OpenHardwareMonitor/`nvidia-smi`, **gráficos em tempo real**, **saúde SMART dos discos**, **bateria** e alerta de temperatura na bandeja |
| Backup / restore | Snapshot de HKCU/HKLM, serviços, energia, hibernação, USB e TCP; backup automático antes de tweaks sensíveis e **verificação de integridade** |
| Configurações | Tema, inicialização, bandeja, watchdog persistente, overlay, limite de temperatura, logs com filtro e **exportação de diagnóstico** |
| Bandeja | Ícone próprio, menu de contexto, alertas térmicos, atalhos do watchdog e "Atualizar agora" |
| Atualizações | Consulta GitHub Releases (ou `version.json`) ao iniciar e **baixa/instala automaticamente** quando há versão mais nova |

## Como executar

Requer **Node.js 20+** e Windows.

```powershell
cd "D:\sistema\Users\night\Documents\Projeto Padrão\nexus-optimizer"
npm install
npm run dev
```

Para validar o código antes de publicar:

```powershell
npm run typecheck
npm test
```

O ícone é gerado localmente com `node scripts\make-icon.js` (arquivo `build\icon.ico`, sem dependências externas).

Para gerar **portable + instalador NSIS**:

```powershell
npm run build
npm run dist
```

Saídas em `dist\`:
- `Nexus Optimizer 0.5.11.exe` — portátil, sem instalação.
- `Nexus Optimizer Setup 0.5.11.exe` — instalador NSIS com atalhos e escolha de diretório.

**Modo portátil real:** crie um arquivo vazio `portable-mode.json` na mesma pasta do executável. Configurações, backups e logs passam a ficar em `Nexus Optimizer Data\` ao lado do `.exe`, sem tocar em `%APPDATA%`.

**Assinatura digital:** se você tiver um certificado, defina `CSC_LINK` e `CSC_KEY_PASSWORD` antes de `npm run dist` para assinar os executáveis; sem isso eles permanecem sem assinatura.

**Limitação conhecida do restore:** o backup usa `reg import`, que restaura valores existentes mas **não apaga** chaves/valores criados depois do snapshot. Para uma reversão completa, use um ponto de restauração do Windows antes de modificar configurações sensíveis.

## Publicar uma versão

1. Atualize `version` no `package.json`, os textos de versão e o `version.json`.
2. Rode `npm run build` e `npm run dist`.
3. Faça commit e envie para `main`.
4. Crie e envie a tag correspondente:

```powershell
git tag v0.5.11
git push origin v0.5.11
```

O workflow `.github\workflows\release.yml` cria automaticamente a Release no GitHub e anexa `dist\Nexus Optimizer Setup <versão>.exe`. É essa Release que o app consulta primeiro para avisar/atualizar; o `version.json` continua como fallback.

## Atualizações

Ao iniciar e a cada 10 minutos, o app consulta `https://api.github.com/repos/night02/EXM/releases/latest`. Se não houver Release publicada, ele usa o `version.json` versionado no repositório, que aponta para o instalador em `dist\`.

Se a versão remota for maior que a instalada, o app **baixa o instalador para `%TEMP%`, avisa na bandeja, fecha o app, instala em silêncio no mesmo diretório e relança automaticamente**, sem pedir confirmação. A instalação roda por uma tarefa única do Agendador de Tarefas, que sobrevive ao fechamento do Electron; tudo é registrado em `nexus.log` pelo processo `updater`. No modo portátil ou em desenvolvimento, o comportamento anterior é mantido: o instalador é apenas aberto. A checagem periódica permite detectar uma versão nova mesmo com o app já aberto; cada versão só é anunciada uma vez por sessão. Também há o atalho **Atualizar agora** no menu da bandeja para repetir manualmente. Se o download falhar, uma janela de erro é exibida e a página de releases é aberta como fallback.

Durante o desenvolvimento, `npm run dev` abre a janela com hot reload. `npm run preview` abre a versão compilada em `out\`.

## Permissões

- Tweaks que só escrevem no `HKCU` rodam sem elevação.
- Tweaks de `HKLM`, serviços, `powercfg` e `netsh` pedem **UAC** via `sudo-prompt` quando o app não está elevado.
- Backup automático, restauração, remoção/restauração de pacotes e limpeza agrupam ações elevadas em um único prompt.
- Para usar tudo sem repetir o UAC, inicie o app como administrador (botão direito → "Executar como administrador").
- **Aplicação direta:** clicar em aplicar/reverter executa imediatamente, sem diálogo de confirmação. Conflitos são avisados, mas não bloqueiam. A simulação continua sem alterar nada.

## Dados e privacidade

- Configurações, perfis, presets, histórico, backups, manifesto de remoções e logs ficam em `%APPDATA%\Nexus Optimizer\` (ou em `Nexus Optimizer Data\` no modo portátil).
- Backups são `.reg` legíveis + `system.json`/`tweak-state.json`, criados automaticamente antes de tweaks com impacto `high` ou admin, e podem ser verificados na aba Backups.
- O watchdog do Game Mode roda em memória, dentro do processo do app; **não instala serviço nem tarefa agendada**. O modo persistente apenas mantém o processo na bandeja quando a janela é fechada.
- Perfis e presets exportados são JSON simples, sem hardware ID ou dados de máquina.
- Não há coletas de hardware ID, fingerprint, chave de licença, telemetria ou serviço em segundo plano. A única requisição HTTP é o `GET` de verificação de versão; nada sobre o computador é enviado.
- Para inspecionar: `%APPDATA%\Nexus Optimizer\logs\nexus.log` (filtro disponível em Configurações) ou **Configurações → Exportar diagnóstico**.

> Os executáveis não são assinados digitalmente. O Windows SmartScreen pode exibir um aviso na
> primeira execução; use "Mais informações → Executar assim mesmo" se confiar no arquivo que você compilou.

## Estrutura

```
src/main/            Electron main (IPC, executor PowerShell, tweaks, hardware, backup, debloat, game, updates)
src/preload/         contextBridge que expõe a API tipada ao renderer
src/renderer/        Interface React (App.tsx + panels/*)
shared/              Tipos e constantes compartilhadas
scripts/make-icon.js Gerador do ícone ICO
build/               Ícone gerado localmente
out/                 Código compilado (gerado por electron-vite)
dist/                Instalador versionado no repositório (portable gerado localmente)
version.json         Manifest usado pelo aviso de atualização quando não há Release
```

## Segurança e reversão

- Use **Tweaks → Simular** para ver os comandos exatos antes de aplicar, sem executá-los.
- Com **Pós-verificar** ativo, o app consulta o sistema após cada tweak e avisa se o estado esperado não foi atingido.
- O app lê os valores antes da aplicação e mostra o **diff antes/depois**; conflitos conhecidos são avisados antes de executar.
- Se um comando falhar no meio de um lote, os valores de registry já alterados são **revertidos automaticamente**.
- Backups automáticos são criados antes de aplicar tweaks com impacto `high` ou admin; você também pode criar um manual em **Backup → Criar backup** e validá-lo com **Verificar**.
- Para desfazer, use **Presets → Histórico → Desfazer**, selecione os tweaks e clique em **Reverter**, ou restaure um backup completo (inclui HKLM, serviços e energia).
- Pacotes UWP removidos aparecem em **Limpeza → Remoções reversíveis**; o app tenta re-registrá-los pelo `AppxManifest.xml` original.
- O Game Mode guarda o estado anterior (plano de energia, Game Bar e notificações) e o restaura ao fechar o jogo — desde que o app esteja aberto com a detecção automática ativa.
- Tweaks das categorias **Segurança** e **Atualizações** (Defender, SmartScreen, Core Isolation, firewall, Windows Update) têm impacto `high` e descrição com aviso: use apenas se entender a consequência.
- Tweaks com reboot marcado só terão efeito completo após reiniciar o Windows.

## Limitações conhecidas

- Sensores avançados (carga/ventoinhas) exigem LibreHardwareMonitor ou OpenHardwareMonitor em execução com WMI habilitado; sem isso, o app usa WMI/nvidia-smi.
- A restauração de um pacote UWP depende de seus arquivos originais ainda existirem em `WindowsApps`; caso contrário, reinstale pela Microsoft Store.
- O watchdog do Game Mode depende de o app estar em execução. O modo persistente o mantém na bandeja após fechar a janela, mas **não é um serviço do Windows** e termina ao usar "Sair" no menu da bandeja.
- Alguns tweaks de rede/energia dependem da saída em inglês de `netsh`/`powercfg`; em Windows localizado a pós-verificação pode não reconhecer o valor.
- Recursos como Widgets, Copilot, Chat e Game Mode variam conforme a versão do Windows; o tweak simplesmente escreve a chave correspondente.
- SMART depende dos cmdlets `Storage` e de o disco exponha contadores de confiabilidade; em alguns sistemas o painel fica vazio.
- A bateria usa `powercfg /batteryreport /xml`; em desktops ou sem permissão o relatório pode não ser gerado.
- O FPS do overlay é estimado por `requestAnimationFrame` no processo do overlay, não por contador de GPU.
- A atualização automática instala por usuário, sem UAC, e fecha o app antes de substituir arquivos; o Windows ainda pode exibir **SmartScreen** se o arquivo vier de um download com marcação de internet. O app baixa o instalador diretamente do GitHub, sem essa marcação.
- O app foi escrito para Windows 10/11 x64.
