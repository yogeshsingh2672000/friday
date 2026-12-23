import os from 'node:os';

export interface SystemStats {
  /** Share of CPU time in use since the previous sample, 0..1. */
  cpu: number;
  memUsed: number;
  memTotal: number;
  uptimeSec: number;
}

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const { times } of os.cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.irq + times.idle;
  }
  return { idle, total };
}

/** Returns a sampler; each call reports CPU use since the call before it. */
export function createStatsSampler(): () => SystemStats {
  let last = cpuTimes();
  return () => {
    const now = cpuTimes();
    const total = now.total - last.total;
    const cpu = total > 0 ? 1 - (now.idle - last.idle) / total : 0;
    last = now;
    return {
      cpu: Math.min(1, Math.max(0, cpu)),
      memUsed: os.totalmem() - os.freemem(),
      memTotal: os.totalmem(),
      uptimeSec: Math.round(os.uptime()),
    };
  };
}
