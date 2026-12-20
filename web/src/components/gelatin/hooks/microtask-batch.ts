const PHASES = ["read", "update", "render"] as const;

type Phase = (typeof PHASES)[number];
type Job = () => void;

const pending: Record<Phase, Set<Job>> = { read: new Set(), update: new Set(), render: new Set() };

let running: Phase | null = null;

function hasPending() {
  return PHASES.some((phase) => {
    return pending[phase].size > 0;
  });
}

function runBatch() {
  for (const phase of PHASES) {
    running = phase;
    const jobs = [...pending[phase]];
    pending[phase].clear();
    for (const job of jobs) {
      try {
        job();
      } catch (cause) {
        reportError(cause);
      }
    }
  }
  running = null;
  if (hasPending()) {
    queueMicrotask(runBatch);
  }
}

function schedule(phase: Phase, job: Job) {
  const idle = running === null && !hasPending();
  pending[phase].add(job);
  if (idle) {
    queueMicrotask(runBatch);
  }
}

export const microtaskBatch: Readonly<Record<Phase, (job: Job) => void>> = {
  read: (job) => {
    schedule("read", job);
  },
  update: (job) => {
    schedule("update", job);
  },
  render: (job) => {
    schedule("render", job);
  },
};

export function cancelMicrotaskBatch(job: Job) {
  for (const phase of PHASES) {
    pending[phase].delete(job);
  }
}
