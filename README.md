# Enterprise AI Support Agent with Human-in-the-Loop (HITL) Governance

## 📌 Project Overview
This project demonstrates a fully self-hosted, zero-API-cost AI orchestration pipeline. It automates high-risk Tier-2 customer support tickets (e.g., refunds and discounts) using local Large Language Models (LLMs), while strictly enforcing a cryptographic **Human-in-the-Loop (HITL)** safety switch to prevent unauthorized financial decisions or AI hallucinations.

## 📂 Documentation

We have separated our documentation to keep concerns distinct. Please refer to the following files for detailed information:

1. **[POC Implementation Details](./docs/POC_IMPLEMENTATION.md)**
   - Problem statement and objectives of the POC
   - Architecture & Tech Stack used
   - Step-by-step workflow implementation details
   - Challenges faced and how they were overcome

2. **[n8n Research & Overview](./docs/N8N_RESEARCH_OVERVIEW.md)**
   - What n8n is and the problem it solves
   - Cost and scalability benefits (State Serialization)
   - Alternatives compared (Zapier, Make, Custom Code)
   - How it works under the hood
   - *Use this document for executive presentations or technical overviews.*

3. **[Research Insights](./docs/RESEARCH_INSIGHTS.md)**
   - Detailed initial research, workflow examples, and n8n documentation dumps used to build the POC.

## 🚀 Local Setup Guide (Step-by-Step)

Follow these instructions to run this entire AI orchestration pipeline on your local machine for $0.

### Prerequisites
- **Docker Desktop** installed (configured with WSL2 backend on Windows).
- **Ollama** installed on your host machine (Windows/Mac).
- **Gmail Account** (with 2-Step Verification enabled to generate an App Password).

### Step 1: Start the AI Engine (Ollama)
1. Download and install Ollama from [ollama.com](https://ollama.com/).
2. Open your host terminal (Command Prompt/PowerShell) and pull the required model:
   ```bash
   ollama run llama3.2:1b
   ```
   *(We use the 1B model for speed and lower memory footprint, but the architecture supports larger models).*
3. Ensure Ollama is running in the background.

### Step 2: Start n8n via Docker
1. Clone or download this project folder.
2. Open a terminal in the project directory (where `docker-compose.yml` is located).
3. Start the n8n container:
   ```bash
   docker-compose up -d
   ```
   *(Note: The docker-compose file is specially configured with `extra_hosts` to allow the WSL2 container to communicate with your host machine's Ollama instance).*

### Step 3: Configure Email Credentials
Since this workflow sends emails to a manager for approval, you need a dedicated sender email.
1. Go to your Google Account -> Security -> **2-Step Verification**.
2. Scroll to the bottom and click **App Passwords**.
3. Create a new App Password (name it "n8n"). Copy the 16-character password.

### Step 4: Import and Configure the Workflow
1. Open your browser and go to `http://localhost:5678`.
2. Set up your local n8n admin account (this is kept entirely locally).
3. On the n8n canvas, click **Import from File...** (or copy-paste the JSON).
4. Select `poc-3-hitl-gmail-advanced.json` from this project folder.
5. **Configure Email:** Locate the **Send Email to Manager** and **Send Email to Customer** nodes. Click on them, create a new **SMTP Credential**, and enter your Gmail address and the 16-character App Password. Change the `From Email` and `To Email` fields to valid email addresses.
6. **Configure Ollama:** Locate the **Ollama Model** node. Click on it, create a new **Ollama API Credential**, and set the Base URL to `http://host.docker.internal:11434` (this allows the docker container to reach the host machine).

### Step 5: Run the POC
1. Click the orange **Save** button in the top right.
2. Click **Test Workflow**.
3. A **Chat** button will appear on the bottom right of the canvas.
4. Type a test message like: *"Can I get a 15% discount on my order?"*
5. Check your email to receive the manager approval link!
