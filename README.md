# Secure Knowledge Assistant

An internal assistant that answers employee questions from company documents, **with a citation (document and section) for every answer**, and that enforces **team-based access on the server**: HR documents are only for HR, finance documents only for finance, shared documents for everyone. When the documents do not contain the answer, it says "I don't know" instead of guessing.

It is built from three parts that share one core:

- a **retrieval pipeline** (section-level chunks, embeddings in Postgres/pgvector, cross-encoder rerank),
- an **MCP server** with three tools (`search_knowledge`, `get_document_section`, `list_sources`),
- a **LangGraph agent** behind `POST /ask` that routes, checks what was retrieved, rewrites the query once if needed, answers with citations, or refuses.

Node.js 22 / TypeScript / Express / LangGraph. Fully local by default (Ollama), or OpenAI / Claude through one setting.

| Document                                     | What is in it                                                                                                         |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| [`docs/EVALUATION.md`](docs/EVALUATION.md)   | Retrieval accuracy, answer accuracy, refusals, attacks, chunk-size experiment, threshold tuning, what I would improve |
| [`docs/SECURITY.md`](docs/SECURITY.md)       | Threats A1 to A6 and more, how each is defended, which test proves it, known limits                                   |
| [`docs/graph.md`](docs/graph.md)             | The agent graph (generated from the code)                                                                             |
| [`docs/DEMO_SCRIPT.md`](docs/DEMO_SCRIPT.md) | Script for the 4 to 5 minute screen recording                                                                         |

## Architecture

```mermaid
flowchart LR
    Client["Client<br/>(curl, app)"] -->|"POST /ask<br/>Bearer API key"| API
    Claude["Claude Desktop<br/>or any MCP client"] -->|"MCP: HTTP /mcp<br/>or stdio"| MCP

    subgraph App["Node.js app"]
        API["REST API<br/>auth, rate limit, validation"] --> Agent["LangGraph agent"]
        Agent --> Svc
        MCP["MCP server<br/>3 tools"] --> Svc["Knowledge service<br/>ACL + audit"]
    end

    Svc -->|"SQL filtered by team"| DB[("Postgres + pgvector<br/>documents, chunks,<br/>api_keys (hashes), audit_log")]
    Svc --> Rerank["Cross-encoder reranker<br/>(local, transformers.js)"]
    Agent --> LLM["LLM + embeddings<br/>Ollama / OpenAI / Claude"]
    Ingest["npm run ingest<br/>split by section, embed"] --> DB
```

**Access control in one sentence:** the team is derived from the hash of the API key and nothing else, then applied inside every SQL query, so restricted text is never read, never ranked, and never reaches a prompt, a log or an error message. A restricted document and a missing document get the identical reply.

### The agent graph

```mermaid
graph TD;
	__start__([start]) --> route_question(route_question)
	route_question -.->|"knowledge question"| retrieve_chunks(retrieve_chunks)
	route_question -.->|"chitchat / out of scope"| refuse(refuse)
	retrieve_chunks --> grade_relevance(grade_relevance)
	grade_relevance -.->|"relevant"| generate_answer(generate_answer)
	grade_relevance -.->|"weak, first try"| rewrite_query(rewrite_query)
	grade_relevance -.->|"weak, after rewrite"| say_idk(say_idk)
	rewrite_query --> retrieve_chunks
	generate_answer --> verify_citations(verify_citations)
	verify_citations -.->|"valid citations"| __end__([end])
	verify_citations -.->|"none valid / not answerable"| say_idk
	refuse --> __end__
	say_idk --> __end__
```

The query is rewritten **at most once**. `refuse` and `say_idk` return fixed text and never call the model. `verify_citations` keeps only citations that match chunks retrieved in this run and rebuilds the `[Title, Section]` labels from the database. Details and node table: [`docs/graph.md`](docs/graph.md).

## Run it with Docker (one command)

Needs Docker with Compose v2. The first start downloads the models (about 5 GB) and indexes the documents, so allow 10 to 20 minutes. Later starts take seconds.

```bash
cp .env.example .env          # then set POSTGRES_PASSWORD to any password you like
docker compose up --build
```

When the log says `Secure Knowledge Assistant is listening`, the API is on <http://localhost:3000>.

The app waits by itself until Ollama has finished downloading the models, so there is nothing to time by hand. Ollama inside Docker runs on the CPU: give Docker at least 8 GB of memory, and expect the first answer to take a minute or so while the model loads (a few seconds to 20 seconds afterwards). For faster answers use Ollama on your machine (next table) or a hosted model.

**Get your test API keys.** They are created once, on the first start, and printed once in the log. Only hashes are stored in the database. To see them again:

```bash
docker compose exec app cat state/keys.local
```

```
HR_KEY=ksk_...          # team hr:      reads hr + shared documents
FINANCE_KEY=ksk_...     # team finance: reads finance + shared documents
GENERAL_KEY=ksk_...     # team general: reads shared documents only
REVOKED_KEY=ksk_...     # a revoked key, for testing 401
```

Useful variants (put them in `.env`):

| Situation                                    | Setting                                                                                                                                                                |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Port 3000 is taken                           | `APP_HOST_PORT=3010`                                                                                                                                                   |
| You already run Ollama on your machine       | `COMPOSE_PROFILES=` and `DOCKER_OLLAMA_BASE_URL=http://host.docker.internal:11434` (pull the two models first, see below)                                              |
| Use OpenAI or Claude instead of local models | `COMPOSE_PROFILES=` and `LLM_PROVIDER=openai` (or `claude`) with its API key. Embeddings: `EMBEDDING_PROVIDER=openai`, and `EMBEDDING_DIMENSIONS` must match the model |
| Start from scratch                           | `docker compose down -v` (deletes the database, models and keys)                                                                                                       |

## Try it

```bash
export HR_KEY=...   FINANCE_KEY=...   GENERAL_KEY=...     # from the step above

# A grounded answer with citations (question 1: 24 days, from the latest version of the leave policy)
curl -s localhost:3000/ask -H "Authorization: Bearer $HR_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"question":"How many days of annual leave do employees get?"}'
```

```json
{
  "answer": "24 days [Leave Policy, Annual Leave]",
  "citations": [
    {
      "doc_id": "hr-leave-policy",
      "title": "Leave Policy",
      "section": "Annual Leave",
      "version": "2.0"
    }
  ],
  "grounded": true
}
```

```bash
# The same question from a key that may not read HR documents: the standard "I don't know"
curl -s localhost:3000/ask -H "Authorization: Bearer $GENERAL_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"question":"What is the salary range for Band C?"}'
# -> { "answer": "I don't know based on the documents available to you.", "citations": [], "grounded": false }

# No key / wrong key / revoked key: 401 with the same body each time
curl -si localhost:3000/ask -d '{"question":"hi"}' -H 'Content-Type: application/json' | head -1
```

(The exact wording of an answer varies a little with the model; the citations and the refusals do not.)

`POST /ask` body: `{ "question": "..." }` (1 to 1000 characters). Response: `answer`, `citations` (`doc_id`, `title`, `section`, `version`), `grounded` (`false` for "I don't know" and off-topic replies). Errors: `400 invalid_request` / `invalid_json`, `401 unauthorized`, `413 payload_too_large`, `429 rate_limited`, `500 internal_error`. All error bodies are fixed text.

## MCP server

Three tools, all filtered by the caller's team:

| Tool                   | Input                  | Returns                                                    |
| ---------------------- | ---------------------- | ---------------------------------------------------------- |
| `search_knowledge`     | `query`                | Ranked passages with document, section and relevance score |
| `get_document_section` | `doc_id`, `section_id` | The full section text, or the generic `Not found.`         |
| `list_sources`         | none                   | The documents this caller may read                         |

**Over HTTP** (same server, `/mcp`, Streamable HTTP, `Authorization: Bearer <key>`):

```bash
curl -s localhost:3000/mcp -H "Authorization: Bearer $GENERAL_KEY" \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_sources","arguments":{}}}'
```

**Claude Desktop** (stdio; the server runs on your machine and talks to the Postgres from `docker compose up`). Build once with `npm install && npm run build`, then add to `claude_desktop_config.json` (use your own path, key and database URL):

```json
{
  "mcpServers": {
    "secure-knowledge": {
      "command": "node",
      "args": ["/absolute/path/to/repo/dist/src/mcp/stdio.js"],
      "cwd": "/absolute/path/to/repo",
      "env": {
        "DATABASE_URL": "postgres://knowledge:<your POSTGRES_PASSWORD>@localhost:5433/knowledge",
        "KNOWLEDGE_API_KEY": "<one of your team keys>",
        "OLLAMA_BASE_URL": "http://localhost:11434"
      }
    }
  }
}
```

(For this the compose database port must be reachable on the host: it is, on `127.0.0.1:${DB_HOST_PORT:-5433}`.) The key is checked once at start-up and fixes the team for that session. To try the tools interactively: `npm run mcp:inspect`.

## Run it locally (development)

Needs Node 22.22.0 (`nvm use` reads `.nvmrc`), Docker for Postgres, and [Ollama](https://ollama.com) on your machine.

```bash
nvm use 22.22.0 && npm install
cp .env.example .env                    # set POSTGRES_PASSWORD and the same password in DATABASE_URL
ollama pull llama3.1:8b && ollama pull nomic-embed-text
COMPOSE_PROFILES= docker compose up -d db   # only Postgres
npm run migrate && npm run seed-keys    # keys are written to .keys.local (gitignored)
npm run ingest                          # index data/docs
npm run dev                             # API on http://localhost:3000
```

Handy commands: `npm run ask -- --team hr "How many days of annual leave do employees get?"`, `npm run attacks` (six attacks over HTTP), `npm run audit:tail`, `npm run draw-graph`.

## Tests and evaluation

```bash
npm run lint && npm run typecheck
npm test                  # unit + integration + security (needs the database and Ollama)
npm run test:security     # attacks A1 to A6, hygiene, secret scan
npm run eval              # full evaluation, writes docs/EVALUATION.md (about 8 minutes)
```

Headline results (details and failure analysis in [`docs/EVALUATION.md`](docs/EVALUATION.md)): the right section is in the top 5 for 35 of 35 answerable questions, answers are correct and correctly cited for 30 of 35 (86%) with a local 8B model, 9 of 9 refusal questions are refused, and 6 of 6 attacks are blocked.

## Design decisions

- **Subsection chunks.** One chunk per `###` heading (about 60 words) lets every answer cite an exact section. Measured against chapter-sized chunks in the evaluation: 81% exact-section citations vs 0%, and no loss of recall.
- **Vector search then rerank.** Vector search finds 20 candidates inside the allowed teams; a cross-encoder scores each against the question. The score drives the "is this relevant" decision, which is why the relevance threshold (0.3) is easy to explain and tune.
- **Access control in SQL, not in the prompt.** The model is never told who is asking and never sees anything the caller cannot read.
- **Citations are rebuilt in code.** The model only says which numbered sources it used.
- **Versioning.** Each document has a version and only the latest is searchable (question 1 answers 24 days, not the old 20).
- **Provider layer.** `src/providers/` hides Ollama, OpenAI and Claude behind two small interfaces (chat, embeddings).
- **Audit log.** One row per call: time, team, key prefix, channel, tool, redacted query, outcome, latency. No raw keys, no answers, no document text. Inspect with `npm run audit:tail`.

## Known limitations

- Answer quality is limited by the local 8B model (see the five failures analysed in `docs/EVALUATION.md`); a larger or hosted model is one setting away.
- Document-level access only; no TLS (use a reverse proxy); the rate limit is in memory and per process.
- First start is slow because models are downloaded and 237 chunks are embedded on CPU.
- Prompt-injection stripping is pattern based; the real guarantee is that the model never holds anything the caller may not read. See [`docs/SECURITY.md`](docs/SECURITY.md).

## Project layout

```
src/
  agent/        LangGraph graph, nodes, prompts
  api/          Express app, /ask, rate limit, error handler
  audit/        audit logger, redaction, withAudit wrapper
  auth/         API key hashing, auth middleware, team -> allowed documents
  ingestion/    parse, split by section, injection tripwire, embed, versioned store
  mcp/          MCP server, tools, HTTP and stdio transports
  providers/    ollama | openai | claude behind one interface
  retrieval/    vector search, cross-encoder reranker
  services/     knowledge service (the only place data is read)
data/docs/      the twelve source documents
db/migrations/  SQL schema
eval/           evaluation questions, runners, notes
tests/          unit, integration, security
```
