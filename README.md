# TeachLi

Protótipo de apoio à comunicação em sala de aula, com texto para voz e
reconhecimento experimental de gestos pela webcam. O objetivo é ampliar as formas
de participação de alunos surdos.

**O modelo experimental inclui as 26 letras de A a Z e 178 sinais em movimento; ele não traduz Libras completa.**
H, J, K, X e Z são classificados pela pose, sem validar o movimento completo.
Ç ainda não está incluído. Modelos pessoais mantêm prioridade sobre os modelos base.
Resultados e limites do treino estão na [documentação técnica](docs/DOCUMENTACAO.md#5-reconhecimento-e-treinamento).
O reconhecimento depende dos dados de treino e precisa de avaliação com usuários.

## O que está disponível

| Recurso | Funcionamento atual |
| --- | --- |
| Modo Aluno | Digitar ou sinalizar: os gestos formam a mensagem, que segue ao professor da mesma sala após uma pausa; o aluno escolhe a voz (seis vozes pt-BR humanizadas) em que o professor ouve suas mensagens |
| Salas | Laboratórios A/B/C e salas 01/02; seleção após login, presença e troca de sala |
| Reconhecimento por pose | MediaPipe + TensorFlow.js, A–Z experimental ou modelo pessoal; letras entram sozinhas na mensagem, sem traços sobre as mãos |
| Sinais dinâmicos | Modelo base de 178 sinais (dataset Libras-EQT-UECE, licença a confirmar) junto com treino local com clipes próprios ou importados do V-Librasil; trajetória do pulso preservada nos modelos pessoais |
| Expressões faciais | Pergunta, dúvida, surpresa, negação e certeza (sobrancelhas e movimento da cabeça), opcionais |
| VLibrasBD | Corpus CSV opcional para sugestões experimentais de frases português/glossa |
| VLibras | Widget disponível em todas as telas para traduzir textos selecionados na página |
| Modo Professor | Receber mensagens dos alunos e compartilhar frases finais da transcrição na sala |
| Materiais da aula | Professor compartilha links e arquivos (PDF, Word, PowerPoint, Excel, imagens…) com os alunos da sala durante a aula |

Segurança, privacidade (LGPD) e os pontos que dependem da instituição estão em
[Segurança e LGPD](docs/DOCUMENTACAO.md#7-segurança-e-lgpd).

A comunicação por texto usa o servidor independente e reaproveita o login Microsoft
já existente. Consulte o [guia de salas e autenticação](server/README.md).
O Tenant ID da instituição é obrigatório e restringe o login a esse tenant; não é necessário cadastrar docentes no Entra.

## Executar localmente

Use Node.js 22 ou posterior e npm, um navegador com WebGL e câmera para reconhecimento. A
digitação com voz não exige ligar a câmera.

```bash
git clone https://github.com/KaioAmim/TeachLi.git
cd TeachLi
npm ci --prefix client
npm ci --prefix server
npm run dev:classroom
```

Abra `http://127.0.0.1:5173` (ou `http://localhost:5173` se cadastrado na Microsoft).
A porta 5173 é fixa no desenvolvimento e na prévia de build. Se já estiver ocupada,
use a instância do TeachLi em execução ou encerre-a antes de iniciar outra; o Vite
não mudará automaticamente para 5174. Não altere a porta sem cadastrar também
o novo endereço de retorno na Microsoft.
O comando copia automaticamente o runtime WASM do MediaPipe para `client/public/`.

## Iniciar site e servidor juntos

Após instalar as dependências em `client/` e `server/`, execute na raiz:

```bash
npm run dev:classroom
```

Esse comando inicia os dois serviços e os encerra juntos com Ctrl+C. Encerre
instâncias anteriores antes de usá-lo, pois a porta do site continua fixa em
5173. `npm run dev` dentro de `client/` inicia somente a página. O servidor
reutiliza o Client ID público já configurado no cliente; `server/.env` é opcional.
O login Microsoft funciona independentemente do servidor de salas. Se este estiver
indisponível, a seleção de sala permite tentar novamente sem refazer o login.

## Executar com Docker

Alternativa sem instalar Node: o Compose sobe `client` (Vite, porta 5173), `server` (porta 8787)
e `litellm` (proxy interno, porta 4000, sem publicação no host). Exige Docker Desktop aberto.

```bash
cp .env.docker.example .env.docker   # no PowerShell: Copy-Item .env.docker.example .env.docker
# preencha .env.docker (Client/Tenant ID da Microsoft, LITELLM_MASTER_KEY e chaves dos provedores)
docker compose --env-file .env.docker up --build
```

Abra `http://localhost:5173`. O resumo de aula usa o alias `resumo-aula`, atendido em ordem por
Groq, Cloudflare Workers AI, OpenRouter, Mistral e Gemini (planos gratuitos); as chaves
`GROQ_API_KEY`, `CLOUDFLARE_API_TOKEN` (com `CLOUDFLARE_ACCOUNT_ID`), `OPENROUTER_API_KEY`,
`MINISTRAL_AI_API_KEY` e `GEMINI_API_KEY` ficam só no container `litellm`. A Mistral só atende
com o plano gratuito "Experiment" ativo no console; sem ele a API responde 402 e o LiteLLM segue
para o próximo provedor. O endereço `Network` exibido pelo Vite
(`172.x.x.x`) é interno ao Docker: acesse por `localhost`. Câmera e microfone só funcionam em
`localhost` ou HTTPS, então outros dispositivos exigem HTTPS (ainda não configurado). Detalhes em
[server/README.md](server/README.md#docker-compose-desenvolvimentopoc).

## Configurar login Microsoft

Os botões **Aluno** e **Professor** direcionam para a Microsoft e retornam à
seleção de sala. Antes de testar, registre um aplicativo de página única (SPA) no
Microsoft Entra e defina `VITE_MICROSOFT_CLIENT_ID` em `client/.env.local`:

```bash
VITE_MICROSOFT_CLIENT_ID=application-client-id-da-microsoft
VITE_MICROSOFT_TENANT_ID=guid-do-tenant-da-instituicao
```

`VITE_MICROSOFT_TENANT_ID` é obrigatório e deve ser o GUID do tenant da instituição
(`organizations` não é aceito). O login usa a autoridade desse tenant, o cliente confere
o `tid` do token e o servidor de salas recusa tokens de qualquer outro tenant. O perfil
continua vindo do domínio do e-mail.

Copie `client/.env.example` para `client/.env.local` e preencha os valores. O
`client/.env.local` é ignorado pelo Git: Client ID e Tenant ID reais não devem ser
versionados nem publicados no GitHub; peça-os à coordenação do projeto.

No registro do aplicativo, cadastre como URLs de redirecionamento do tipo **SPA**
`http://127.0.0.1:5173/entrar` e, se for usar esse endereço, também
`http://localhost:5173/entrar`. O GUID do tenant restringe o login à instituição. Se as contas de alunos
pertencerem a outro tenant, a restrição por um único GUID as bloqueará. Não use
Client Secret no frontend.

Se aparecer `AADSTS50011` com `http://127.0.0.1:5174/entrar`, abra o TeachLi em
`http://127.0.0.1:5173` e inicie o login novamente. Não basta trocar a porta
na URL de retorno: a sessão temporária deve ser criada na mesma origem antes
de ir à Microsoft. Em outro ambiente, cadastre a URL exata de `/entrar` como
SPA no Microsoft Entra; desenvolvimento e produção têm endereços distintos.

No retorno, o cliente exige o domínio exato `@alunos.unibarretos.com.br` para
Aluno e `@unibarretos.com.br` para Professor. Uma conta não pode entrar no perfil
do outro domínio; contas externas, sem e-mail e o domínio fictício
`@prof.unibarretos.com.br` são recusados. Sessões salvas são reavaliadas ao abrir
as rotas, incluindo o treino de aluno. Não há exceção Microsoft para professor demo.

O login preserva o fluxo anterior, direto com a Microsoft, e é restrito ao
Tenant ID da instituição (obrigatório), sem cadastro adicional de docentes. Depois do retorno, o servidor
valida a assinatura e a validade do token ao preparar a comunicação por sala,
mantendo os mesmos domínios de perfil já usados pelo protótipo.
O servidor reaproveita o Client ID público do cliente automaticamente. Execute
`npm run test:auth` em `client/` e `npm test` em `server/` para verificar os dois lados.

Depois de autenticar, escolha Laboratório A/B/C, Sala 01 ou Sala 02. A sala aparece
nas telas de comunicação, junto da presença e dos botões de troca/logout.
Mensagens do aluno exigem confirmação; Enter envia e Shift+Enter insere linha.
Frases finalizadas do professor são compartilhadas enquanto a transcrição estiver
ativa. Não há histórico persistente ou envio para participantes de outra sala.

> O `package.json` da raiz só expõe o atalho `npm run dev:classroom`. Instale as
> dependências em `client/` e `server/` separadamente com `npm ci`.

## Verificar e gerar o site

Na pasta `client/`:

```bash
npm run typecheck
npm run build
npm run preview
```

O build independente gera `client/dist/`; o preview serve esse build localmente.
O comando completo verifica os tipos antes de compilar. O TypeScript acompanha
a entrada `src/main.tsx` e todos os seus imports, as declarações locais e a
configuração Vite, mantendo o modo estrito. Veja a [fronteira de compilação](docs/DOCUMENTACAO.md#fronteira-de-compilação-e-legado).
Não use o preview como validação se estiver servindo artefatos antigos.
Para publicar, hospede o frontend com fallback das rotas para `index.html` e
confira os caminhos dos modelos; o Vite atual usa a base `/`.

Na raiz, confira a branch, o título de commit proposto e o diff manualmente
conforme [as convenções](docs/GUIA_IMPLEMENTACAO.md#convenções-de-branch-label-e-commit). Os scripts de verificação de
convenções citados em versões anteriores da documentação não estão presentes
nesta cópia do projeto.

Compilar e verificar tipos não valida câmera, áudio, tradução, conexão entre
redes ou precisão dos modelos. As verificações manuais por recurso devem ser definidas no plano de implementação.

## Documentação

| Documento | Conteúdo |
| --- | --- |
| [Documentação técnica](docs/DOCUMENTACAO.md) | Arquitetura, rotas, reconhecimento e treinamento, segurança/LGPD, identidade visual e verificações |
| [Plano de implementação](docs/GUIA_IMPLEMENTACAO.md) | Estado atual, prioridades, aula híbrida/EAD, critérios de aceite e convenções de branch/commit |
| [Guia do servidor](server/README.md) | Protocolo das salas, limites e testes |

## Organização do trabalho

Novas branches usam `feature/`, `bug/`, `documentation/`, `enhancement/`,
`maintenance/` ou `ui-ux/`, conforme o [padrão completo](docs/GUIA_IMPLEMENTACAO.md#convenções-de-branch-label-e-commit).
Cada alteração volta à `main` por PR com escopo, testes e documentação revisados.
Os templates `.github/` citados em versões antigas não estão presentes nesta cópia.

## Direção do projeto e validação

O objetivo continua sendo uma aula presencial, remota ou híbrida acessível, com
mensagens revisadas, legendas legíveis, voz controlada e apoio em Libras. A etapa
atual entrega salas e texto compartilhado; legendas parciais, controles da fila de voz,
movimentos completos, Ç e histórico continuam no [plano de evolução](docs/GUIA_IMPLEMENTACAO.md).

A verificação com contas reais de aluno e professor em dispositivos diferentes
ainda exige os equipamentos e os logins dos titulares. Testes com identidades
simuladas e sessões separadas no mesmo computador não substituem essa avaliação.
Não é necessário compartilhar senhas para isso. 
