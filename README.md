# Caderno de Estudos

App pessoal para organizar e revisar conteúdo de concursos públicos e da faculdade: anotações (com código, diagramas UML/Mermaid e imagens), flashcards com repetição espaçada, questões no estilo da banca ou do professor, caderno de erros, cronograma pelas datas de prova e progresso por matéria.

Roda na **Vercel**, guarda os dados no **Neon** (Postgres) e o login é **só com passkey**, que pode ficar no 1Password.

## Estrutura

```
public/index.html      o app inteiro (HTML + CSS + JS, sem build)
public/vendor/         @simplewebauthn/browser 14.0.0 (passkeys no navegador)
api/auth.js            cadastro e login com passkey, sessão, sair
api/state.js           salva e carrega o caderno (JSON com controle de versão)
api/img.js             imagens das anotações
api/ai.js              geração com o Claude (opcional)
lib/core.js            banco, cookies assinados, checagens de origem
```

As tabelas são criadas sozinhas na primeira chamada.

## Colocar no ar

1. **Neon**: crie um projeto e copie a connection string *pooled*.
2. **Vercel**: *Add New > Project* e importe este repositório. Deixe o **Root Directory** vazio (o projeto fica na raiz). Framework: *Other*. Sem build command.
3. Em **Settings > Environment Variables**, cadastre:

   | Variável | Valor |
   |---|---|
   | `DATABASE_URL` | connection string do Neon |
   | `SESSION_SECRET` | `openssl rand -base64 48` |
   | `SETUP_TOKEN` | `openssl rand -hex 16` (guarde no 1Password) |
   | `RP_ID` | o domínio final, ex.: `caderno-estudos.vercel.app` |
   | `ANTHROPIC_API_KEY` | opcional, liga a IA |

4. Faça o deploy e abra o site. Na tela **Primeiro acesso**, cole o `SETUP_TOKEN` e clique em *Criar passkey*. Quando o navegador perguntar onde salvar, escolha o **1Password**.
5. Pronto. Dali em diante é só *Entrar com passkey*. Depois que a primeira passkey existe, ninguém consegue cadastrar outra sem estar logado, então o `SETUP_TOKEN` pode até ser apagado.

> A passkey fica presa ao domínio do `RP_ID`. Se trocar de domínio, cadastre uma passkey nova (*Progresso > Conta e segurança > Adicionar passkey*) **antes** de mudar o `RP_ID`.

## Trazer os dados da versão do claude.ai

Na versão antiga, vá em **Progresso > Backup > Copiar backup**. Na nova, cole na mesma caixa e clique em *Restaurar backup colado*. Texto, código e diagramas vêm junto; as imagens não, porque ficavam no armazenamento do claude.ai (anexe de novo as que importarem).

## Rodar localmente

```bash
npm install
npx vercel dev
```

Crie um `.env.local` a partir do `.env.example`. Em `localhost` a passkey funciona sem HTTPS.

## Segurança, em resumo

- Sem senha: passkey (WebAuthn) com verificação do usuário obrigatória.
- Sessão em cookie `HttpOnly`, `Secure`, `SameSite=Strict`, assinado com HMAC, válido por 30 dias.
- Pedidos que alteram dados vindos de outro site são recusados (checagem de `Origin`).
- Limite de 10 tentativas de login com erro por IP a cada 15 minutos.
- A string do banco e a chave da IA só existem nas funções; o navegador nunca vê.
- Content Security Policy e outros cabeçalhos em `vercel.json`.
