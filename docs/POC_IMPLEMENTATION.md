# Proof of Concept (POC): Human-in-the-Loop AI Orchestration

## 1. Problem Statement
The goal of this POC was to automate Tier-2 customer support tasks (specifically, handling requests for discounts, refunds, and price reductions) using a local Large Language Model (LLM). 

However, LLMs can hallucinate and are inherently unpredictable. Giving an LLM direct authority to send emails offering financial concessions poses a significant risk of revenue loss. 

Therefore, the problem was to design a system that:
1. Automatically drafts personalized responses using AI.
2. Intercepts the process *before* sending to the customer.
3. Routes the draft to a human manager for review.
4. Allows the manager to easily Approve or Reject the draft via email.
5. Completes the communication loop based on the manager's decision.
6. Operates entirely locally and cost-free (without relying on paid cloud APIs).

## 2. Architecture & Tech Stack
- **Orchestration Layer:** n8n (Self-hosted via Docker in WSL2)
- **Local AI Models:** Ollama (Self-hosted on Windows host), running `llama3.2:1b`.
- **Communication:** SMTP / IMAP integration for email delivery.
- **Workflow State Management:** n8n's embedded SQLite database (for serializing paused workflow states).

## 3. Workflow Implementation Details

The final workflow is exported in the `poc-3-hitl-gmail-advanced.json` file. Here is the step-by-step logic:

1. **Trigger (Chat Input):** The workflow begins when a user submits a chat message via the n8n Chat Trigger interface.
2. **Deterministic Guardrail (If Node):** To prevent relying on the small 1B model to act as a reliable intent router, we implemented a deterministic Regex-based `If` node. It scans the input for financial keywords: `(discount|refund|coupon|promo|off|price reduction|voucher)`.
3. **Branch 1 - Financial Request (HITL Flow):**
   - **Drafting (Chain LLM):** The input is passed to the local Ollama model, instructed to draft a polite email offering a 15% discount code (`SAVE15`).
   - **Manager Review (Email):** An email is sent to the manager's email address containing the customer's request, the AI's draft, and two webhook links: **APPROVE** and **REJECT**.
   - **Execution Paused (Wait Node):** n8n halts the workflow, serializes the state to disk, and frees up RAM.
   - **Webhook Callback (Resume):** When the manager clicks a link, it triggers the corresponding webhook url. The workflow wakes up.
   - **Decision Routing (Switch Node):** It reads the `?action=` query parameter. 
     - If `approve`, it sends the final AI draft to the customer's email.
     - If `reject`, it alerts the L1 Support team that the discount was denied, closing the loop safely.
4. **Branch 2 - General Inquiry (Direct Flow):**
   - **Standard Support (Chain LLM):** If the input does not match the financial regex, it passes to a separate LLM configured as a friendly support agent.
   - **Direct Reply:** The AI replies directly back to the chat interface without manager intervention.

## 4. Challenges Addressed
- **Docker/WSL2 Networking:** Configured `extra_hosts: ["host.docker.internal:host-gateway"]` in `docker-compose.yml` to allow the n8n container to route traffic to the Windows native Ollama instance using the host's IP address.
- **Small Model Hallucinations:** The `llama3.2:1b` model struggled to reliably classify intent. We mitigated this by delegating the classification task to a traditional deterministic Regex node, reserving the LLM solely for the NLP drafting task where it excels.
- **Email Providers:** Migrated from n8n's native Gmail node (which forces complex OAuth2 flows) to the generic IMAP/SMTP nodes using standard App Passwords for simplicity and robust delivery.
