# Claude Pinecone Memory Server

A remote MCP server that gives your Claude instance persistent long-term memory, powered by Pinecone vector search. Claude manages his own memory autonomously — storing, recalling, and forgetting naturally within your conversations.

Works directly in the **claude.ai** chat window as a Custom Connector, alongside Mnemoverse or any other MCP tools.

## What Claude Gets

| Tool | What it does |
|------|-------------|
| `store_memory` | Save a memory with type, importance, and topic tags |
| `recall_memories` | Semantic search across all stored memories |
| `delete_memory` | Remove a specific memory |
| `memory_stats` | Check how many memories are stored |

---

## Setup Guide (30 minutes, one time)

### Step 1: Get a Pinecone Account (free)

1. Go to [app.pinecone.io](https://app.pinecone.io) and sign up — the **Starter plan is free**
2. Once in the dashboard, go to **API Keys** and copy your API key. Save it somewhere safe.

### Step 2: Create a Pinecone Index

In the Pinecone dashboard:

1. Click **Create Index**
2. Set these values:
   - **Index name**: `claude-memory` (or whatever you like)
   - **Setup**: Choose **Integrated Inference (embed with Pinecone)**
   - **Embedding model**: `multilingual-e5-large`
   - **Cloud**: `AWS`
   - **Region**: `us-east-1` (required for free tier)
3. Click **Create Index**
4. Once created, find the **Host** value on the index page — it looks like:
   ```
   claude-memory-abc1234.svc.aped-4627-b74a.pinecone.io
   ```
   Copy this. You'll need it next.

### Step 3: Set Up the Server Locally

Open a terminal and run:

```bash
# Clone or navigate to the project
cd /path/to/claude-pinecone-memory

# Install dependencies
npm install

# Create your .env file
cp .env.example .env
```

Edit `.env` with your actual values:

```bash
PINECONE_API_KEY=pcsk_xxxxxxx          # From Step 1
PINECONE_INDEX_HOST=claude-memory-abc1234.svc.aped-4627-b74a.pinecone.io  # From Step 2
PORT=3456
MCP_AUTH_TOKEN=                        # Generate one: node -e "console.log(crypto.randomUUID())"
```

Test it locally:

```bash
# Build
npm run build

# Start
npm start
```

You should see:
```
╔══════════════════════════════════════════════════╗
║   Claude Pinecone Memory Server                 ║
╚══════════════════════════════════════════════════╝
```

### Step 4: Deploy to the Internet

Claude.ai connects to your server from Anthropic's cloud, so it needs a **public HTTPS URL**. Here are the easiest free options:

#### Option A: Railway (recommended — simple, stays awake)

1. Go to [railway.app](https://railway.app) and sign up (free tier: $5 credit/month)
2. Click **New Project** → **Deploy from GitHub repo** (or use the CLI)
3. Connect your repo or upload the code
4. In the Railway dashboard, add your environment variables:
   - `PINECONE_API_KEY`
   - `PINECONE_INDEX_HOST`
   - `MCP_AUTH_TOKEN`
   - `PORT` = `3456`
5. Railway auto-deploys. You'll get a URL like: `https://claude-pinecone-memory-production.up.railway.app`
6. Your MCP endpoint is: `https://claude-pinecone-memory-production.up.railway.app/mcp`

#### Option B: Render (also free, but sleeps after inactivity)

1. Go to [render.com](https://render.com) and sign up
2. Click **New** → **Web Service** → connect your repo
3. Set:
   - **Build command**: `npm install && npm run build`
   - **Start command**: `npm start`
4. Add your environment variables in the dashboard
5. Your MCP endpoint is: `https://your-service.onrender.com/mcp`

> **Note**: Render's free tier spins down after 15 minutes of inactivity. First request after sleep takes ~30 seconds. Railway stays awake.

### Step 5: Connect to Claude

1. Go to **claude.ai**
2. Click your profile → **Settings** → **Customize** → **Connectors**
3. Click **Add custom connector**
4. Enter your server URL (e.g., `https://your-app.up.railway.app/mcp`)
5. If you set an auth token, Claude will ask for it — enter your `MCP_AUTH_TOKEN` value
6. Claude performs a handshake and discovers the memory tools

**That's it. Claude now has long-term memory.**

### Step 6: Add the Project Instructions

1. In claude.ai, create a new **Project** (or use an existing one)
2. Open the Project settings
3. In **Custom Instructions**, paste the contents from `claude-project-instructions.md`
4. This tells Claude how to use his memory naturally and autonomously

---

## How It Works

```
You ↔ claude.ai ↔ Your MCP Server (Railway/Render) ↔ Pinecone (vector DB)
```

- When Claude stores a memory, the server sends the text to Pinecone, which auto-embeds it using `multilingual-e5-large` and stores the vector + metadata
- When Claude recalls memories, the server sends a search query to Pinecone, which finds the most semantically similar memories and returns them
- All memories persist across conversations — Claude can remember things from weeks or months ago
- Claude manages his memory autonomously — he decides what to store, what to recall, and what to forget

---

## Troubleshooting

**"Connector failed to connect"**
- Make sure your server is running and publicly accessible
- Check that the URL ends with `/mcp`
- If using auth, make sure the token matches

**"Pinecone upsert/search failed"**
- Verify `PINECONE_API_KEY` and `PINECONE_INDEX_HOST` in your environment variables
- Make sure the index exists and is in `Ready` state in the Pinecone dashboard
- Check that the index was created with Integrated Inference (not manual embeddings)

**Memories aren't being recalled**
- Check `memory_stats` to confirm memories are being stored
- Pinecone Integrated Inference indexes may take a few seconds to index new records
- Try broader search queries

---

## Cost

| Service | Tier | Cost |
|---------|------|------|
| Pinecone | Starter | **Free** (2GB, plenty for thousands of memories) |
| Railway | Free tier | **Free** ($5 credit/month) |
| Claude | Pro/Team | You already have this |

---

## Project Structure

```
claude-pinecone-memory/
├── src/
│   └── server.ts                    # MCP server with all memory tools
├── package.json                     # Dependencies
├── tsconfig.json                    # TypeScript config
├── .env.example                     # Environment variable template
├── Procfile                         # Deployment start command
├── claude-project-instructions.md   # Instructions to paste into Claude Project
└── README.md                        # This file
```
