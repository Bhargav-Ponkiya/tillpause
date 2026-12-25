export interface Config {
  port: number;
  databaseUrl: string;
  /** Where people reach this service; approval links start with it. */
  publicUrl: string;
  /** Starts a run in n8n. */
  workflowUrl: string;
  /** Shared by n8n and this service. */
  stepKey: string;
  linkKey: string;
  approvalMinutes: number;
  managerEmail: string;
  model: { provider: 'gemini' | 'stand-in'; baseUrl: string; name: string; apiKey: string; dailyLimit: number };
  /** Country of whoever runs this copy. Nothing in front of a local copy could report a visitor's country reliably. */
  country: string | null;
  pulseboard: { url: string; key: string } | null;
}

export function readConfig(env: NodeJS.ProcessEnv): Config {
  const need = (name: string): string => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`${name} is not set. Run "npm run setup" first.`);
    return value;
  };
  const number = (name: string, fallback: number): number => {
    const value = Number(env[name]?.trim() || fallback);
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a number above 0.`);
    return value;
  };
  const apiKey = env.GEMINI_API_KEY?.trim() ?? '';
  const url = env.PULSEBOARD_URL?.trim().replace(/\/$/, '');
  const key = env.PULSEBOARD_KEY?.trim();
  return {
    port: number('PORT', 4300),
    databaseUrl: need('DATABASE_URL'),
    publicUrl: need('PUBLIC_URL').replace(/\/$/, ''),
    workflowUrl: need('WORKFLOW_URL'),
    stepKey: need('STEP_KEY'),
    linkKey: need('LINK_KEY'),
    approvalMinutes: number('APPROVAL_MINUTES', 60),
    managerEmail: env.MANAGER_EMAIL?.trim() || 'manager@shop.example',
    model: {
      provider: apiKey ? 'gemini' : 'stand-in',
      baseUrl: apiKey ? 'https://generativelanguage.googleapis.com' : need('STAND_IN_URL'),
      name: env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite',
      apiKey,
      dailyLimit: number('MODEL_DAILY_LIMIT', 300),
    },
    country: env.COUNTRY?.trim() || null,
    pulseboard: url && key ? { url, key } : null,
  };
}
