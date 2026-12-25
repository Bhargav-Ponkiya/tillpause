import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

/** Runs `docker compose` in this project. On Windows, Docker is expected inside WSL (WSL_DISTRO picks the distribution). */
export function compose(args: string[], env: Record<string, string> = {}, quiet = false): SpawnSyncReturns<string> {
  const set = Object.entries(env).map(([name, value]) => `${name}=${value}`);
  const command = ['env', ...set, 'docker', 'compose', ...args];
  const [program, ...rest] =
    process.platform === 'win32' ? ['wsl', '-d', process.env.WSL_DISTRO ?? 'Ubuntu', '--cd', root, '--', ...command] : command;
  return spawnSync(program!, rest, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26, stdio: quiet ? 'pipe' : 'inherit' });
}
