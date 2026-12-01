// One lock across broker processes [broker review f2, round 2 review f1]. An OS-held flock(2): the
// kernel owns it, it never goes stale while its holder lives (however paused, whatever the clock
// says), and it is released the moment the holder dies.
//
// Node has no flock call, so the lock file is opened here and its descriptor is handed to the
// util-linux `flock` binary as fd 3. flock(2) locks the open file description, which the child
// shares with this process: when the child exits, the lock stays held by our descriptor. Closing it
// releases the lock; so does process death. The lock file is never deleted (deleting a flock file
// would let two holders lock two different files).
import { spawn, spawnSync } from "node:child_process";
import { closeSync, constants, openSync } from "node:fs";
import { join } from "node:path";

const OPEN = constants.O_RDWR | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0);
const FLOCK = "flock";

export class LockTimeoutError extends Error { override name = "LockTimeoutError"; }

export interface TenantLockOptions {
  name?: string;                   // the lock file's name in `dir`; default "lock"
  waitMs?: number;                 // give up waiting after this; default 60 s
}

export class TenantLock {
  readonly path: string;
  readonly waitMs: number;
  private fd: number | null = null;

  constructor(dir: string, options: TenantLockOptions = {}) {
    this.path = join(dir, options.name ?? "lock");
    this.waitMs = options.waitMs ?? 60_000;
  }

  get held(): boolean { return this.fd !== null; }

  // Not re-entrant: the caller already runs one operation at a time on this object.
  async run<T>(operation: () => T | Promise<T>): Promise<T> {
    const fd = openSync(this.path, OPEN, 0o600);
    let code: number | null;
    try {
      code = await new Promise<number | null>((resolve, reject) => {
        const child = spawn(FLOCK, this.args(), { stdio: ["ignore", "ignore", "ignore", fd] });
        child.once("error", reject);
        child.once("exit", (exit) => resolve(exit));
      });
    } catch (error) { closeSync(fd); throw error; }
    return this.holding(fd, code, operation) as Promise<T>;
  }

  // For short synchronous work (startup recovery, credentials, policy). Inside this object's own
  // held section it just runs: JavaScript already keeps it from interleaving.
  runSync<T>(operation: () => T): T {
    if (this.held) return operation();
    const fd = openSync(this.path, OPEN, 0o600);
    const result = spawnSync(FLOCK, this.args(), { stdio: ["ignore", "ignore", "ignore", fd] });
    if (result.error) { closeSync(fd); throw result.error; }
    return this.holding(fd, result.status, operation);
  }

  private args(): string[] {
    return ["--exclusive", "--timeout", String(Math.max(0, this.waitMs) / 1000), "3"];
  }

  private holding<T>(fd: number, code: number | null, operation: () => T): T {
    if (code !== 0) {
      closeSync(fd);
      throw new LockTimeoutError("the tenant is busy in another broker process");
    }
    this.fd = fd;
    let result: T;
    try { result = operation(); }
    catch (error) { this.release(fd); throw error; }
    if (result instanceof Promise) return result.finally(() => this.release(fd)) as T;
    this.release(fd);
    return result;
  }

  private release(fd: number): void {
    if (this.fd === fd) this.fd = null;
    closeSync(fd);
  }
}
